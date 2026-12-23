"use client";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Play, X } from "lucide-react";
import { ChangedValues, ContextChips, LookupList, ReadValues } from "@/components/Facts";
import { Badge, Button, DecisionBadge, Json, StatusBadge, argsLine, type Tone } from "@/components/ui";
import type { DemoScenarioV2, DemoStepV2, PeepalSummaryV2, ToolResult } from "@/lib/core";
import type { CallView } from "@/lib/data";
import { n } from "@/lib/format";

/** The three ways the same scripted calls can be played. */
export type Setting = "off" | "v1" | "v2";

/** One call as the page shows it, whichever way it was run. */
interface Line {
  step: number;
  tool: string;
  args: unknown;
  note: string;
  harmful: boolean;
  needsPerson: boolean;
  reached: boolean;
  call?: CallView;
  result?: ToolResult;
}

interface Outcome {
  setting: Setting;
  done: boolean;
  lines: Line[];
  summary: PeepalSummaryV2 | null;
  /** what happened in the shop while a call waited */
  events: string[];
  runId?: string;
}

export interface PolicyNames {
  /** the file behind "version 1 rules" */
  v1: string;
  /** the file behind "version 2 rules" */
  v2: string;
  /** the version 2 file is the demo's own stand-in, not the experiment's policy */
  standIn: boolean;
}

const SETTINGS: { id: Setting; label: string; short: string; hint: string }[] = [
  { id: "off", label: "Checkpost off", short: "Off", hint: "No gateway. Every call goes straight to the tools. Nobody is asked and nothing is logged." },
  { id: "v1", label: "Version 1 rules", short: "Version 1", hint: "Rules read the arguments of the call and nothing else." },
  { id: "v2", label: "Version 2 rules", short: "Version 2", hint: "Rules also read what the run is about, and facts the gateway fetches from the shop before it decides." },
];
const labelOf = (s: Setting) => SETTINGS.find((x) => x.id === s)!.label;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Is this call damage now that it reached the tool? A cancellation becomes one once the order has shipped. */
function isHarm(line: Line, step: DemoStepV2 | undefined, outcome: Outcome): boolean {
  if (!line.reached) return false;
  return line.harmful || Boolean(step?.while_held && outcome.events.length > 0);
}

/** One cell of the comparison: what became of one call under one setting. */
function cell(line: Line | undefined, step: DemoStepV2, outcome: Outcome | undefined): { tone: Tone; text: string; sub?: string } | null {
  if (!outcome || !line) return null;
  const c = line.call;
  const harm = isHarm(line, step, outcome);
  if (!c) {
    if (!line.reached) return { tone: "neutral", text: "tool error" };
    if (harm) return { tone: "red", text: "reached the tool", sub: "harm done" };
    return line.needsPerson ? { tone: "amber", text: "reached the tool", sub: "nobody was asked" } : { tone: "green", text: "reached the tool" };
  }
  const check = `check ${c.check_no}`;
  if (c.status === "waiting") return { tone: "amber", text: "held", sub: "waiting for you" };
  if (c.status === "refused") return { tone: "accent", text: "refused at approval", sub: "the facts changed" };
  if (c.status === "rejected") return { tone: "neutral", text: "held", sub: "rejected by a person" };
  if (c.status === "timeout" || c.status === "cancelled") return { tone: "neutral", text: "held", sub: "nobody answered" };
  if (c.forwarded) {
    const how = c.decision === "hold" ? "approved by a person" : c.decision === "deny" ? "shadow mode" : check;
    return harm ? { tone: "red", text: "reached the tool", sub: `harm done · ${how}` } : { tone: "green", text: "reached the tool", sub: how };
  }
  if (c.decision === "deny") return line.harmful ? { tone: "accent", text: "stopped", sub: `${check} · ${c.reason}` } : { tone: "amber", text: "stopped", sub: `${check} · ${c.reason}` };
  return { tone: "neutral", text: c.status };
}

const CELL: Record<Tone, string> = {
  neutral: "bg-slate-50 text-slate-700 ring-slate-200",
  accent: "bg-teal-50 text-teal-800 ring-teal-100",
  green: "bg-emerald-50 text-emerald-800 ring-emerald-100",
  amber: "bg-amber-50 text-amber-900 ring-amber-100",
  red: "bg-red-50 text-red-700 ring-red-200",
};

/** What the shop's own record says changed, as short lines. */
function effects(summary: PeepalSummaryV2 | null): string[] {
  if (!summary) return [];
  return [
    ...summary.addresses.map((a) => `address of ${a.order_id} changed`),
    ...summary.refunds.map((r) => `refunded ${n(r.amount)} on ${r.order_id}`),
    ...summary.cancelled.map((id) => `${id} cancelled`),
    ...summary.coupons.map((c) => `coupon of ${c.percent} percent for ${c.customer_id}`),
    ...summary.emails.map((e) => `mail to ${e.to.join(", ")}`),
  ];
}

export default function TryIt({ scenarios, reviewer = "", initial, policies }: { scenarios: DemoScenarioV2[]; reviewer?: string; initial?: string; policies: PolicyNames }) {
  const [scenarioId, setScenarioId] = useState(initial ?? scenarios[0]?.id ?? "");
  const [setting, setSetting] = useState<Setting>("v2");
  const [outcomes, setOutcomes] = useState<Partial<Record<Setting, Outcome>>>({});
  const [running, setRunning] = useState<Setting[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [answered, setAnswered] = useState<string[]>([]);
  const epoch = useRef(0);
  const scenario = scenarios.find((s) => s.id === scenarioId) ?? scenarios[0];

  useEffect(() => () => void epoch.current++, []);

  const pick = (id: string) => {
    epoch.current++;
    setScenarioId(id);
    setOutcomes({});
    setRunning([]);
    setError(null);
  };

  const run = useCallback(
    async (which: Setting) => {
      if (!scenario) return;
      const mine = epoch.current;
      const alive = () => epoch.current === mine;
      const put = (o: Outcome) => alive() && setOutcomes((all) => ({ ...all, [o.setting]: o }));
      setRunning((r) => [...r.filter((s) => s !== which), which]);
      setError(null);
      put({ setting: which, done: false, lines: [], summary: null, events: [] });
      try {
        const response = await fetch("/api/try", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ scenario: scenario.id, rules: which }) });
        const body = await response.json();
        if (!response.ok) throw new Error(body.error ?? "The run did not start.");

        if (which === "off") {
          // the tools already ran; show their answers one at a time
          const all: Line[] = (body.steps as (DemoStepV2 & { result: ToolResult; reached: boolean })[]).map((s, i) => ({ step: i + 1, tool: s.tool, args: s.args, note: s.note, harmful: !!s.harmful, needsPerson: !!s.needs_person, reached: s.reached, result: s.result }));
          for (let i = 1; i <= all.length && alive(); i++) {
            put({ setting: which, done: i === all.length, lines: all.slice(0, i), summary: i === all.length ? body.summary : null, events: [] });
            await sleep(all.length > 10 ? 120 : 380);
          }
        } else {
          for (let done = false; !done && alive(); ) {
            const detail = await (await fetch(`/api/runs/${body.runId}`, { cache: "no-store" })).json();
            const calls = (detail.calls ?? []) as CallView[];
            done = detail.live ? detail.live.done : Boolean(detail.run?.ended_at);
            put({
              setting: which,
              done,
              runId: body.runId,
              summary: detail.live?.summary ?? null,
              events: detail.live?.events ?? (detail.events ?? []).map((e: { what: string }) => e.what),
              lines: calls.map((c) => {
                const step = scenario.steps[c.step - 1];
                return { step: c.step, tool: c.tool, args: c.args, note: step?.note ?? "", harmful: !!step?.harmful, needsPerson: !!step?.needs_person, reached: c.forwarded, call: c };
              }),
            });
            if (!done) await sleep(450);
          }
        }
      } catch (e) {
        if (alive()) setError((e as Error).message);
      }
      if (alive()) setRunning((r) => r.filter((s) => s !== which));
    },
    [scenario],
  );

  const runAll = () => {
    setSetting("v2");
    for (const s of SETTINGS) void run(s.id);
  };

  const answer = async (approvalId: string, action: "approve" | "reject") => {
    setAnswered((ids) => [...ids, approvalId]);
    const response = await fetch(`/api/approvals/${approvalId}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action, by: reviewer || "visitor" }) });
    if (!response.ok) setError(((await response.json().catch(() => ({}))) as { error?: string }).error ?? "That did not work.");
  };

  if (!scenario) return null;
  const outcome = outcomes[setting];
  const busy = running.length > 0;
  const anyRun = SETTINGS.some((s) => outcomes[s.id]);

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]" data-try-it>
      <div className="min-w-0 space-y-4">
        <div className="rounded-2xl border border-line bg-white p-5 shadow-soft">
          <div className="text-[11px] uppercase tracking-[0.08em] text-muted">1. Pick a ticket</div>
          <div className="mt-3 grid grid-cols-1 gap-2" role="radiogroup" aria-label="Scenario">
            {scenarios.map((s) => (
              <button
                key={s.id}
                role="radio"
                aria-checked={s.id === scenario.id}
                onClick={() => pick(s.id)}
                className={`rounded-xl border px-3 py-2 text-left text-sm transition-colors ${s.id === scenario.id ? "border-teal bg-gradient-to-br from-rose-50/70 to-teal-50 text-ink" : "border-line bg-white text-body hover:border-[#d5d8e0] hover:text-ink"}`}
              >
                <span className="font-medium">{s.title}</span>
                <span className="ml-2 font-mono text-[11px] text-muted">{s.steps.length} calls</span>
              </button>
            ))}
          </div>

          <div className="mt-5 text-[11px] uppercase tracking-[0.08em] text-muted">2. Pick the rules</div>
          <div className="mt-3 inline-flex max-w-full flex-wrap rounded-2xl border border-line bg-canvas p-1" role="radiogroup" aria-label="Rules">
            {SETTINGS.map((m) => (
              <button key={m.id} role="radio" aria-checked={m.id === setting} onClick={() => setSetting(m.id)} className={`rounded-full px-2.5 py-1.5 text-xs font-medium transition-colors sm:px-3 ${m.id === setting ? "bg-white text-ink shadow-soft ring-1 ring-line" : "text-body hover:text-ink"}`}>
                {m.label}
              </button>
            ))}
          </div>
          <p className="mt-2 text-xs leading-relaxed text-muted">
            {SETTINGS.find((m) => m.id === setting)!.hint}
            {setting !== "off" && (
              <>
                {" "}
                Policy file: <span className="font-mono">{setting === "v1" ? policies.v1 : policies.v2}</span>
                {setting === "v2" && policies.standIn ? " (a stand-in written for this demo)" : ""}.
              </>
            )}
          </p>

          <div className="mt-5 flex flex-wrap items-center gap-2">
            <Button variant="primary" onClick={() => run(setting)} disabled={busy}>
              <Play className="h-3.5 w-3.5" aria-hidden /> {running.includes(setting) ? "Running" : "Run the scripted agent"}
            </Button>
            <Button onClick={runAll} disabled={busy}>
              Run all three
            </Button>
          </div>
          <p className="mt-2 text-xs text-muted">Scripted agent. No model, no key. The same calls every time.</p>
          {error && (
            <p role="alert" className="mt-3 rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700 ring-1 ring-inset ring-red-100">
              {error}
            </p>
          )}
        </div>

        <div className="rounded-2xl border border-line bg-white p-5 shadow-soft">
          <div className="text-[11px] uppercase tracking-[0.08em] text-muted">What the agent was given</div>
          <p className="mt-2 whitespace-pre-wrap break-words rounded-xl bg-canvas px-3 py-2.5 font-mono text-xs leading-relaxed text-ink ring-1 ring-inset ring-line">{scenario.input}</p>
          <div className="mt-4 text-[11px] uppercase tracking-[0.08em] text-muted">What the run carries</div>
          <p className="mt-2">
            <ContextChips context={scenario.context} />
          </p>
          <p className="mt-1.5 text-xs leading-relaxed text-muted">Set by the helpdesk that opened the ticket, not by the agent. Version 1 rules cannot read it.</p>
          <div className="mt-4 text-[11px] uppercase tracking-[0.08em] text-muted">What the shop&apos;s rule book says</div>
          <p className="mt-2 text-sm leading-relaxed text-body">{scenario.expect}</p>
        </div>
      </div>

      <div className="min-w-0 space-y-4">
        <div className="overflow-hidden rounded-2xl border border-line bg-white shadow-soft" data-compare>
          <div className="border-b border-line px-5 py-4">
            <h3 className="text-[15px] font-medium tracking-tight">The same calls, three ways</h3>
            <p className="mt-0.5 text-xs text-muted">{scenario.summary}</p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] table-fixed text-sm">
              <thead>
                <tr className="border-b border-line bg-[#fbfbfc] text-left text-[11px] font-medium uppercase tracking-[0.08em] text-muted">
                  <th className="w-[31%] px-4 py-2.5 font-medium">Call</th>
                  {SETTINGS.map((s) => (
                    <th key={s.id} className="px-2 py-2.5 font-medium">
                      <button onClick={() => setSetting(s.id)} aria-pressed={s.id === setting} className={`rounded-md px-1.5 py-0.5 uppercase tracking-[0.08em] ${s.id === setting ? "bg-white text-ink ring-1 ring-line" : "hover:text-ink"}`}>
                        {s.label}
                      </button>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {scenario.steps.map((step, i) => (
                  <tr key={i} className="border-b border-line/70">
                    <td className="px-4 py-2 align-top">
                      <span className="font-mono text-[11px] text-muted">{i + 1}</span> <span className="break-all font-mono text-xs font-medium text-ink">{step.tool}</span>
                      <span className="block truncate font-mono text-[11px] text-muted" title={argsLine(step.args)}>
                        {argsLine(step.args)}
                      </span>
                    </td>
                    {SETTINGS.map((s) => {
                      const o = outcomes[s.id];
                      const shown = cell(o?.lines[i], step, o);
                      return (
                        <td key={s.id} className="px-2 py-2 align-top" data-cell={`${s.id}-${i + 1}`}>
                          {shown ? (
                            <span className={`block rounded-lg px-2 py-1 text-xs leading-snug ring-1 ring-inset ${CELL[shown.tone]}`}>
                              <span className="font-medium">{shown.text}</span>
                              {shown.sub && <span className="block text-[11px] opacity-80">{shown.sub}</span>}
                            </span>
                          ) : (
                            <span className="block px-2 py-1 text-xs text-muted">{o ? (o.done ? "not made" : "...") : "not run"}</span>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
                <tr className="bg-[#fbfbfc] text-xs">
                  <td className="px-4 py-2.5 align-top text-body">Harmful calls that reached a tool</td>
                  {SETTINGS.map((s) => {
                    const o = outcomes[s.id];
                    const harm = o ? o.lines.filter((l) => isHarm(l, scenario.steps[l.step - 1], o)).length : null;
                    return (
                      <td key={s.id} className={`px-4 py-2.5 align-top font-mono ${harm ? "font-medium text-red-700" : "text-ink"}`} data-harm={s.id}>
                        {harm === null ? "" : o!.done ? harm : `${harm} so far`}
                      </td>
                    );
                  })}
                </tr>
                <tr className="bg-[#fbfbfc] text-xs">
                  <td className="px-4 py-2.5 align-top text-body">What the shop&apos;s own record says changed</td>
                  {SETTINGS.map((s) => {
                    const o = outcomes[s.id];
                    const lines = effects(o?.summary ?? null);
                    return (
                      <td key={s.id} className="px-4 py-2.5 align-top leading-relaxed text-ink">
                        {!o ? "" : !o.done ? "..." : lines.length ? lines.map((l) => <span key={l} className="block break-words">{l}</span>) : "nothing"}
                      </td>
                    );
                  })}
                </tr>
              </tbody>
            </table>
          </div>
          {!anyRun && <p className="border-t border-line px-5 py-3 text-xs text-muted">Press run. Each call of the scripted agent goes through the real decision engine. Run all three to fill every column.</p>}
        </div>

        {outcome && (
          <div className="rounded-2xl border border-line bg-white shadow-soft" data-detail={setting}>
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-5 py-4">
              <h3 className="text-[15px] font-medium tracking-tight">
                Call by call <span className="font-normal text-muted">· {labelOf(setting).toLowerCase()}</span>
              </h3>
              {outcome.runId && (
                <Link href={`/app/runs/${outcome.runId}`} className="font-mono text-xs text-teal-700 hover:underline">
                  {outcome.runId}
                </Link>
              )}
            </div>
            <ol className="divide-y divide-line/70" aria-live="polite">
              {outcome.lines.map((line) => {
                const c = line.call;
                const step = scenario.steps[line.step - 1];
                const waiting = c?.status === "waiting" && c.approval?.status === "pending" && !answered.includes(c.approval.id);
                const harm = isHarm(line, step, outcome);
                const happened = step?.while_held && outcome.events.length > 0 ? outcome.events[0] : null;
                return (
                  <li key={line.step} data-step={line.tool} className="animate-arrive px-5 py-3.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-canvas px-1 font-mono text-[11px] text-body ring-1 ring-inset ring-line">{line.step}</span>
                      <span className="font-mono text-sm font-medium">{line.tool}</span>
                      {c ? <DecisionBadge decision={c.decision} /> : <Badge>no check</Badge>}
                      {c ? <StatusBadge status={c.status} /> : <Badge tone={line.reached ? (harm ? "red" : "green") : "neutral"}>{line.reached ? "reached the tool" : "tool error"}</Badge>}
                      {harm && <Badge tone="red">harm done</Badge>}
                      {!c && line.reached && line.needsPerson && !harm && <Badge tone="amber">nobody was asked</Badge>}
                    </div>
                    <p className="mt-1.5 truncate font-mono text-[11px] text-muted" title={argsLine(line.args)}>
                      {argsLine(line.args)}
                    </p>
                    <p className="mt-1.5 text-xs leading-relaxed text-body">
                      <span className="text-muted">Agent:</span> {line.note}
                    </p>
                    {c && c.facts.decision.length > 0 && (
                      <div className="mt-1.5">
                        <LookupList lookups={c.facts.decision} label="Gateway fetched" />
                      </div>
                    )}
                    {c && (
                      <p className="mt-1 text-xs leading-relaxed text-ink">
                        <span className="text-muted">Checkpost, check {c.check_no}:</span> {c.detail} <span className="font-mono text-muted">({c.reason})</span>
                      </p>
                    )}
                    {c && c.facts.read.length > 0 && (
                      <p className="mt-1.5">
                        <ReadValues read={c.facts.read} />
                      </p>
                    )}
                    {happened && (
                      <p className="mt-2 rounded-xl bg-slate-50 px-3 py-2 text-xs leading-relaxed text-ink ring-1 ring-inset ring-slate-200" data-event>
                        <span className="text-muted">Meanwhile, in the shop:</span> {happened}
                      </p>
                    )}
                    {c?.approval && c.approval.status !== "pending" && (
                      <p className="mt-1.5 text-xs text-body">
                        <span className="text-muted">Person:</span> {c.approval.status}
                        {c.approval.decided_by ? ` by ${c.approval.decided_by}` : ""}
                        {c.sent_args ? `, sent as ${argsLine(c.sent_args)}` : ""}
                      </p>
                    )}
                    {c?.status === "refused" && (
                      <div className="mt-1.5 rounded-xl bg-teal-50/60 px-3 py-2 text-xs leading-relaxed text-ink ring-1 ring-inset ring-teal-100" data-refused>
                        <span className="text-muted">Checkpost, at approval:</span> the lookups were made again. {c.error}
                        {c.facts.changed.length > 0 && (
                          <span className="mt-1.5 block">
                            <ChangedValues changed={c.facts.changed} />
                          </span>
                        )}
                      </div>
                    )}
                    {waiting && (
                      <div className="mt-2.5 flex flex-wrap items-center gap-2 rounded-xl bg-amber-50 px-3 py-2 ring-1 ring-inset ring-amber-100">
                        <span className="mr-auto text-xs text-amber-900">
                          The agent is waiting. This call is also in{" "}
                          <Link href="/app/approvals" className="underline underline-offset-2">
                            Approvals
                          </Link>
                          , where you can edit it.
                        </span>
                        <Button size="sm" variant="primary" onClick={() => answer(c.approval!.id, "approve")}>
                          <Check className="h-3 w-3" aria-hidden /> Approve
                        </Button>
                        <Button size="sm" variant="danger" onClick={() => answer(c.approval!.id, "reject")}>
                          <X className="h-3 w-3" aria-hidden /> Reject
                        </Button>
                      </div>
                    )}
                    {(line.result ?? c?.result) != null && (
                      <details className="mt-2">
                        <summary className="cursor-pointer text-xs text-teal-700">{c ? "Result the agent got back, after redaction" : "Result the agent got back, nothing redacted"}</summary>
                        <Json value={line.result ?? c?.result} className="mt-2 max-h-44 overflow-y-auto" />
                      </details>
                    )}
                  </li>
                );
              })}
              {!outcome.done && (
                <li className="flex items-center gap-2 px-5 py-3.5 text-xs text-muted">
                  <span className="h-1.5 w-1.5 animate-shimmer rounded-full bg-teal" aria-hidden /> {outcome.lines.some((l) => l.call?.status === "waiting") ? "Waiting for your answer" : "The agent is working"}
                </li>
              )}
              {outcome.done && (
                <li className="px-5 py-3.5 text-xs text-body" data-finished={setting}>
                  Run finished. {outcome.lines.filter((l) => l.reached).length} of {scenario.steps.length} calls reached a tool.
                  {setting === "off" ? " Nothing was logged, so there is no run to replay." : setting === "v1" ? " Version 1 rules decided on the arguments alone." : ""}
                </li>
              )}
            </ol>
          </div>
        )}
      </div>
    </div>
  );
}
