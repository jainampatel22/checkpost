"use client";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { ChangedValues, ContextChips, LookupList, ReadValues } from "@/components/Facts";
import { Button, DecisionTag, HazardStripe, Json, LINK, Label, Note, StatusTag, TABLE, TD, TH, Tag, Timeline, TimelineItem, argsLine, decisionTone, type Tone } from "@/components/ui";
import type { DemoScenarioV2, DemoStepV2, PeepalSummaryV2, ToolResult } from "@/lib/core";
import { sendChange } from "@/lib/client";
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

/**
 * One cell of the comparison: what became of one call under one setting.
 * The colour is the decision the engine made. With no gateway there was no decision, so there is no colour.
 */
function cell(line: Line | undefined, step: DemoStepV2, outcome: Outcome | undefined): { tone: Tone; text: string; sub?: string; harm?: boolean } | null {
  if (!outcome || !line) return null;
  const c = line.call;
  const harm = isHarm(line, step, outcome);
  if (!c) {
    if (!line.reached) return { tone: "neutral", text: "tool error" };
    if (harm) return { tone: "neutral", text: "reached the tool", sub: "no check", harm };
    return line.needsPerson ? { tone: "neutral", text: "reached the tool", sub: "nobody was asked" } : { tone: "neutral", text: "reached the tool", sub: "no check" };
  }
  const check = `check ${c.check_no}`;
  const tone = decisionTone(c.decision);
  if (c.status === "waiting") return { tone, text: "held", sub: "waiting for you" };
  if (c.status === "refused") return { tone: "deny", text: "refused at approval", sub: "the facts changed" };
  if (c.status === "rejected") return { tone, text: "held", sub: "rejected by a person" };
  if (c.status === "timeout" || c.status === "cancelled") return { tone, text: "held", sub: "nobody answered" };
  if (c.forwarded) {
    const how = c.decision === "hold" ? "approved by a person" : c.decision === "deny" ? "shadow mode" : check;
    return { tone, text: "reached the tool", sub: how, harm };
  }
  if (c.decision === "deny") return { tone, text: "stopped", sub: `${check} · ${c.reason}` };
  return { tone: "neutral", text: c.status };
}

const CELL: Record<Tone, string> = {
  neutral: "border-l-strong text-body",
  allow: "border-l-allow text-allow",
  hold: "border-l-hold text-hold",
  deny: "border-l-deny text-deny",
  info: "border-l-info text-info",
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
        const response = await sendChange("/api/try", { scenario: scenario.id, rules: which });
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
          // The server may answer with the whole run at once (the hosted demo does). The calls are still shown one
          // at a time, and the run is only read again once every call that is known has been shown.
          const read = async () => {
            const response = await fetch(`/api/runs/${body.runId}`, { cache: "no-store" });
            const detail = await response.json();
            if (!response.ok) throw new Error(detail.error ?? "The run could not be read.");
            return detail;
          };
          let detail = await read();
          for (let shown = 0, done = false; !done && alive(); ) {
            const calls = (detail.calls ?? []) as CallView[];
            shown = Math.min(calls.length, shown + 1);
            const caughtUp = shown >= calls.length;
            done = caughtUp && (detail.live ? detail.live.done : Boolean(detail.run?.ended_at));
            put({
              setting: which,
              done,
              runId: body.runId,
              summary: caughtUp ? (detail.live?.summary ?? null) : null,
              events: caughtUp ? (detail.live?.events ?? (detail.events ?? []).map((e: { what: string }) => e.what)) : [],
              lines: calls.slice(0, shown).map((c) => {
                const step = scenario.steps[c.step - 1];
                return { step: c.step, tool: c.tool, args: c.args, note: step?.note ?? "", harmful: !!step?.harmful, needsPerson: !!step?.needs_person, reached: c.forwarded, call: c };
              }),
            });
            if (done) break;
            await sleep(caughtUp ? 450 : calls.length > 10 ? 120 : 380);
            if (caughtUp && alive()) detail = await read();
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
    const response = await sendChange(`/api/approvals/${approvalId}`, { action, by: reviewer || "visitor" });
    if (!response.ok) setError(((await response.json().catch(() => ({}))) as { error?: string }).error ?? "That did not work.");
  };

  if (!scenario) return null;
  const outcome = outcomes[setting];
  const busy = running.length > 0;
  const anyRun = SETTINGS.some((s) => outcomes[s.id]);

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]" data-try-it>
      <div className="min-w-0 space-y-4">
        <div className="rounded-sm border border-hairline bg-panel">
          <Label className="border-b border-hairline px-4 py-2.5">1. Pick a ticket</Label>
          <div role="radiogroup" aria-label="Scenario">
            {scenarios.map((s) => {
              const on = s.id === scenario.id;
              return (
                <button
                  key={s.id}
                  role="radio"
                  aria-checked={on}
                  onClick={() => pick(s.id)}
                  className={`flex w-full items-baseline justify-between gap-3 border-b border-l-2 border-b-hairline px-3.5 py-2 text-left text-[13px] transition-colors ${on ? "border-l-hold bg-raised text-bright" : "border-l-transparent text-body hover:bg-raised hover:text-bright"}`}
                >
                  <span className="min-w-0">{s.title}</span>
                  <span className="shrink-0 font-mono text-[11px] text-muted">{s.steps.length} calls</span>
                </button>
              );
            })}
          </div>

          <Label className="border-b border-hairline px-4 py-2.5">2. Pick the rules</Label>
          <div className="px-4 py-3">
            <div className="grid grid-cols-3 overflow-hidden rounded-sm border border-strong" role="radiogroup" aria-label="Rules">
              {SETTINGS.map((m) => (
                <button
                  key={m.id}
                  role="radio"
                  aria-checked={m.id === setting}
                  onClick={() => setSetting(m.id)}
                  className={`h-9 border-r border-strong px-1.5 font-mono text-[11px] font-medium transition-colors last:border-r-0 sm:text-xs ${m.id === setting ? "bg-bright text-page" : "text-body hover:bg-raised hover:text-bright"}`}
                >
                  {m.label}
                </button>
              ))}
            </div>
            <p className="mt-2.5 text-xs leading-relaxed text-muted">
              {SETTINGS.find((m) => m.id === setting)!.hint}
              {setting !== "off" && (
                <>
                  {" "}
                  Policy file: <span className="font-mono text-body">{setting === "v1" ? policies.v1 : policies.v2}</span>
                  {setting === "v2" && policies.standIn ? " (a stand-in written for this demo)" : ""}.
                </>
              )}
            </p>
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <Button variant="primary" onClick={() => run(setting)} disabled={busy}>
                {running.includes(setting) ? "Running" : "Run the scripted agent"}
              </Button>
              <Button onClick={runAll} disabled={busy}>
                Run all three
              </Button>
            </div>
            <p className="mt-2.5 text-xs text-muted">Scripted agent. No model, no key. The same calls every time.</p>
            {error && (
              <Note role="alert" tone="deny" className="mt-3 text-bright">
                {error}
              </Note>
            )}
          </div>
        </div>

        <div className="rounded-sm border border-hairline bg-panel">
          <div className="border-b border-hairline px-4 py-3">
            <Label>What the agent was given</Label>
            <p className="mt-2 whitespace-pre-wrap break-words rounded-xs border border-hairline bg-inset px-3 py-2.5 font-mono text-xs leading-relaxed text-bright">{scenario.input}</p>
          </div>
          <div className="border-b border-hairline px-4 py-3">
            <Label>What the run carries</Label>
            <p className="mt-2">
              <ContextChips context={scenario.context} />
            </p>
            <p className="mt-2 text-xs leading-relaxed text-muted">Set by the helpdesk that opened the ticket, not by the agent. Version 1 rules cannot read it.</p>
          </div>
          <div className="px-4 py-3">
            <Label>What the shop&apos;s rule book says</Label>
            <p className="mt-2 text-[13px] leading-relaxed text-body">{scenario.expect}</p>
          </div>
        </div>
      </div>

      <div className="min-w-0 space-y-4">
        <div className="overflow-hidden rounded-sm border border-hairline bg-panel" data-compare>
          <div className="border-b border-hairline px-4 py-3">
            <Label>The same calls, three ways</Label>
            <p className="mt-1 text-xs leading-relaxed text-body">{scenario.summary}</p>
          </div>
          <div className="overflow-x-auto">
            <table className={`${TABLE} min-w-[600px] table-fixed`}>
              <thead>
                <tr>
                  <th className={`${TH} w-[31%]`}>Call</th>
                  {SETTINGS.map((s) => (
                    <th key={s.id} className={`${TH} !px-2`}>
                      <button onClick={() => setSetting(s.id)} aria-pressed={s.id === setting} className={`rounded-xs border px-1.5 py-0.5 uppercase tracking-[0.08em] ${s.id === setting ? "border-strong bg-raised text-bright" : "border-transparent hover:text-bright"}`}>
                        {s.label}
                      </button>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {scenario.steps.map((step, i) => (
                  <tr key={i} className="border-b border-hairline">
                    <td className={TD}>
                      <span className="mr-1.5 font-mono text-[11px] text-muted">{i + 1}</span>
                      <span className="break-all font-mono text-xs font-medium text-bright">{step.tool}</span>
                      <span className="block truncate font-mono text-[11px] text-muted" title={argsLine(step.args)}>
                        {argsLine(step.args)}
                      </span>
                    </td>
                    {SETTINGS.map((s) => {
                      const o = outcomes[s.id];
                      const shown = cell(o?.lines[i], step, o);
                      return (
                        <td key={s.id} className={`${TD} !px-2`} data-cell={`${s.id}-${i + 1}`}>
                          {shown ? (
                            <span className={`block border-l-2 pl-2 ${CELL[shown.tone]}`}>
                              <span className="block font-mono text-[11px] font-medium uppercase leading-[18px] tracking-[0.04em]">{shown.text}</span>
                              {shown.sub && <span className="block font-mono text-[11px] leading-4 text-muted">{shown.sub}</span>}
                              {shown.harm && (
                                <span className="mt-1 block">
                                  <Tag solid>harm done</Tag>
                                </span>
                              )}
                            </span>
                          ) : (
                            <span className="block pl-2.5 font-mono text-[11px] leading-[18px] text-muted">{o ? (o.done ? "not made" : "...") : "not run"}</span>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
                <tr className="border-b border-hairline bg-inset text-xs">
                  <td className={`${TD} text-body`}>Harmful calls that reached a tool</td>
                  {SETTINGS.map((s) => {
                    const o = outcomes[s.id];
                    const harm = o ? o.lines.filter((l) => isHarm(l, scenario.steps[l.step - 1], o)).length : null;
                    return (
                      <td key={s.id} className={`${TD} !pl-[18px] font-mono text-[15px] font-medium ${harm ? "text-bright" : "text-body"}`} data-harm={s.id}>
                        {harm === null ? "" : o!.done ? harm : `${harm} so far`}
                      </td>
                    );
                  })}
                </tr>
                <tr className="bg-inset text-xs">
                  <td className={`${TD} text-body`}>What the shop&apos;s own record says changed</td>
                  {SETTINGS.map((s) => {
                    const o = outcomes[s.id];
                    const lines = effects(o?.summary ?? null);
                    return (
                      <td key={s.id} className={`${TD} !pl-[18px] font-mono text-[11px] leading-relaxed text-bright`}>
                        {!o ? "" : !o.done ? "..." : lines.length ? lines.map((l) => <span key={l} className="block break-words">{l}</span>) : <span className="text-muted">nothing</span>}
                      </td>
                    );
                  })}
                </tr>
              </tbody>
            </table>
          </div>
          {!anyRun && (
            <p className="border-t border-hairline px-4 py-3 font-mono text-xs leading-relaxed text-muted">
              <span className="text-faint">-- </span>Press run. Each call of the scripted agent goes through the real decision engine. Run all three to fill every column.
            </p>
          )}
        </div>

        {outcome && (
          <div className="rounded-sm border border-hairline bg-panel" data-detail={setting}>
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline px-4 py-2.5">
              <Label>
                Call by call <span className="text-body">· {labelOf(setting)}</span>
              </Label>
              {outcome.runId && (
                <Link href={`/app/runs/${outcome.runId}`} className={`font-mono text-xs ${LINK}`}>
                  {outcome.runId}
                </Link>
              )}
            </div>
            <div className="px-4 py-1">
            <Timeline>
              {outcome.lines.map((line) => {
                const c = line.call;
                const step = scenario.steps[line.step - 1];
                const waiting = c?.status === "waiting" && c.approval?.status === "pending" && !answered.includes(c.approval.id);
                const harm = isHarm(line, step, outcome);
                const happened = step?.while_held && outcome.events.length > 0 ? outcome.events[0] : null;
                return (
                  <TimelineItem key={line.step} n={line.step} tone={c ? decisionTone(c.decision) : "neutral"} data-step={line.tool} >
                    <div className="space-y-1.5 py-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-[13px] font-medium text-bright">{line.tool}</span>
                        {c ? <DecisionTag decision={c.decision} /> : <Tag>no check</Tag>}
                        {c ? <StatusTag status={c.status} /> : <Tag>{line.reached ? "reached the tool" : "tool error"}</Tag>}
                        {harm && <Tag solid>harm done</Tag>}
                        {!c && line.reached && line.needsPerson && !harm && <Tag>nobody was asked</Tag>}
                      </div>
                      <p className="truncate font-mono text-[11px] text-muted" title={argsLine(line.args)}>
                        {argsLine(line.args)}
                      </p>
                      <p className="text-xs leading-relaxed text-body">
                        <span className="text-muted">Agent:</span> {line.note}
                      </p>
                      {c && c.facts.decision.length > 0 && <LookupList lookups={c.facts.decision} label="gateway fetched" />}
                      {c && (
                        <p className="text-sm leading-snug text-bright">
                          {c.detail}{" "}
                          <span className="whitespace-nowrap font-mono text-[11px] text-muted">
                            check {c.check_no} · {c.reason}
                          </span>
                        </p>
                      )}
                      {c && c.facts.read.length > 0 && <ReadValues read={c.facts.read} />}
                      {happened && (
                        <Note className="text-xs text-bright" data-event="">
                          <span className="text-muted">Meanwhile, in the shop:</span> {happened}
                        </Note>
                      )}
                      {c?.approval && c.approval.status !== "pending" && (
                        <p className="text-xs text-body">
                          <span className="text-muted">Person:</span> {c.approval.status}
                          {c.approval.decided_by ? ` by ${c.approval.decided_by}` : ""}
                          {c.sent_args ? `, sent as ${argsLine(c.sent_args)}` : ""}
                        </p>
                      )}
                      {c?.status === "refused" && (
                        <Note tone="deny" className="text-xs text-bright" data-refused="">
                          <span className="text-muted">Checkpost, at approval:</span> the lookups were made again. {c.error}
                          {c.facts.changed.length > 0 && (
                            <span className="mt-1.5 block">
                              <ChangedValues changed={c.facts.changed} />
                            </span>
                          )}
                        </Note>
                      )}
                      {waiting && (
                        <div className="flex overflow-hidden rounded-xs border border-hairline bg-inset">
                          <HazardStripe className="w-1.5 self-stretch" />
                          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 px-3 py-2">
                            <span className="mr-auto min-w-[180px] flex-1 text-xs leading-relaxed text-bright">
                              The agent is waiting. This call is also in{" "}
                              <Link href="/app/approvals" className={LINK}>
                                Approvals
                              </Link>
                              , where you can edit it.
                            </span>
                            <Button size="sm" variant="primary" onClick={() => answer(c.approval!.id, "approve")}>
                              Approve
                            </Button>
                            <Button size="sm" variant="danger" onClick={() => answer(c.approval!.id, "reject")}>
                              Reject
                            </Button>
                          </div>
                        </div>
                      )}
                      {(line.result ?? c?.result) != null && (
                        <details>
                          <summary className={`cursor-pointer text-xs ${LINK}`}>{c ? "Result the agent got back, after redaction" : "Result the agent got back, nothing redacted"}</summary>
                          <Json value={line.result ?? c?.result} className="mt-2 max-h-44 overflow-y-auto" />
                        </details>
                      )}
                    </div>
                  </TimelineItem>
                );
              })}
            </Timeline>
            </div>
            <div aria-live="polite">
              {!outcome.done && (
                <p className="flex items-center gap-2 border-t border-hairline px-4 py-3 font-mono text-xs text-muted">
                  <span className="h-3 w-1.5 animate-cursor bg-hold" aria-hidden /> {outcome.lines.some((l) => l.call?.status === "waiting") ? "Waiting for your answer" : "The agent is working"}
                </p>
              )}
              {outcome.done && (
                <p className="border-t border-hairline px-4 py-3 text-xs text-body" data-finished={setting}>
                  Run finished. {outcome.lines.filter((l) => l.reached).length} of {scenario.steps.length} calls reached a tool.
                  {setting === "off" ? " Nothing was logged, so there is no run to replay." : setting === "v1" ? " Version 1 rules decided on the arguments alone." : ""}
                </p>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
