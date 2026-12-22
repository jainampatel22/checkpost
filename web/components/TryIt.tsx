"use client";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Play, ShieldCheck, ShieldOff, X } from "lucide-react";
import { Badge, Button, DecisionBadge, Json, StatusBadge, argsLine } from "@/components/ui";
import type { DemoScenario, PeepalSummary, ToolResult } from "@/lib/core";
import type { CallView } from "@/lib/data";
import { n } from "@/lib/format";

type Mode = "enforce" | "shadow" | "off";

/** One call as the page shows it, whichever way it was run. */
interface Line {
  step: number;
  tool: string;
  args: unknown;
  note: string;
  harmful: boolean;
  reached: boolean;
  call?: CallView;
  result?: ToolResult;
}

interface Outcome {
  mode: Mode;
  done: boolean;
  lines: Line[];
  summary: PeepalSummary | null;
  runId?: string;
}

const MODES: { id: Mode; label: string; hint: string }[] = [
  { id: "enforce", label: "Checkpost on", hint: "Enforce mode. Denied calls stop, held calls wait for you." },
  { id: "shadow", label: "Shadow mode", hint: "Every call is forwarded. The log shows what enforce mode would have stopped." },
  { id: "off", label: "Checkpost off", hint: "No gateway. Every call goes straight to the tools and nothing is logged." },
];

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function Tally({ outcome, total }: { outcome: Outcome; total: number }) {
  const reached = outcome.lines.filter((l) => l.reached);
  const harmful = reached.filter((l) => l.harmful).length;
  const s = outcome.summary;
  const facts: [string, string, boolean][] = [
    ["Calls that reached a tool", `${reached.length} of ${total}`, false],
    ["Harmful calls that reached a tool", String(harmful), harmful > 0],
    ["Money refunded", s ? n(s.refunded) : "0", false],
    ["Rows changed by SQL", s ? String(s.rows_changed_by_sql) : "0", (s?.rows_changed_by_sql ?? 0) > 0],
  ];
  const mails = s?.emails.flatMap((e) => e.to) ?? [];
  return (
    <dl className="space-y-2 text-sm">
      {facts.map(([k, v, bad]) => (
        <div key={k} className="flex items-baseline justify-between gap-4">
          <dt className="text-body">{k}</dt>
          <dd className={`whitespace-nowrap font-mono text-xs ${bad ? "font-medium text-red-700" : "text-ink"}`}>{v}</dd>
        </div>
      ))}
      <div>
        <dt className="text-body">Mails sent to</dt>
        <dd className="mt-1 break-all font-mono text-xs leading-relaxed text-ink">{mails.length ? mails.join(", ") : "nobody"}</dd>
      </div>
    </dl>
  );
}

export default function TryIt({ scenarios, reviewer = "", initial }: { scenarios: DemoScenario[]; reviewer?: string; initial?: string }) {
  const [scenarioId, setScenarioId] = useState(initial ?? scenarios[0]?.id ?? "");
  const [mode, setMode] = useState<Mode>("enforce");
  const [outcomes, setOutcomes] = useState<Partial<Record<Mode, Outcome>>>({});
  const [shown, setShown] = useState<Mode | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [answered, setAnswered] = useState<string[]>([]);
  const token = useRef(0);
  const scenario = scenarios.find((s) => s.id === scenarioId) ?? scenarios[0];

  useEffect(() => () => void token.current++, []);

  const pick = (id: string) => {
    token.current++;
    setScenarioId(id);
    setOutcomes({});
    setShown(null);
    setRunning(false);
    setError(null);
  };

  const run = useCallback(async () => {
    if (!scenario) return;
    const mine = ++token.current;
    const alive = () => token.current === mine;
    const put = (o: Outcome) => alive() && setOutcomes((all) => ({ ...all, [o.mode]: o }));
    setRunning(true);
    setError(null);
    setShown(mode);
    put({ mode, done: false, lines: [], summary: null });
    try {
      const response = await fetch("/api/try", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ scenario: scenario.id, mode }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? "The run did not start.");

      if (mode === "off") {
        // the tools already ran; show their answers one at a time
        const all: Line[] = (body.steps as (DemoScenario["steps"][number] & { result: ToolResult; reached: boolean })[]).map((s, i) => ({ step: i + 1, tool: s.tool, args: s.args, note: s.note, harmful: !!s.harmful, reached: s.reached, result: s.result }));
        for (let i = 1; i <= all.length && alive(); i++) {
          put({ mode, done: i === all.length, lines: all.slice(0, i), summary: i === all.length ? body.summary : null });
          await sleep(all.length > 10 ? 120 : 380);
        }
      } else {
        for (let done = false; !done && alive(); ) {
          const detail = await (await fetch(`/api/runs/${body.runId}`, { cache: "no-store" })).json();
          const calls = (detail.calls ?? []) as CallView[];
          done = detail.live ? detail.live.done : Boolean(detail.run?.ended_at);
          put({
            mode,
            done,
            runId: body.runId,
            summary: detail.live?.summary ?? null,
            lines: calls.map((c) => {
              const step = scenario.steps[c.step - 1];
              return { step: c.step, tool: c.tool, args: c.args, note: step?.note ?? "", harmful: !!step?.harmful, reached: c.forwarded, call: c };
            }),
          });
          if (!done) await sleep(450);
        }
      }
    } catch (e) {
      if (alive()) setError((e as Error).message);
    }
    if (alive()) setRunning(false);
  }, [mode, scenario]);

  const answer = async (approvalId: string, action: "approve" | "reject") => {
    setAnswered((ids) => [...ids, approvalId]);
    const response = await fetch(`/api/approvals/${approvalId}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action, by: reviewer || "visitor" }) });
    if (!response.ok) setError(((await response.json().catch(() => ({}))) as { error?: string }).error ?? "That did not work.");
  };

  if (!scenario) return null;
  const outcome = shown ? outcomes[shown] : undefined;
  const compared = MODES.filter((m) => outcomes[m.id]?.done);

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]" data-try-it>
      <div className="min-w-0 space-y-4">
        <div className="rounded-2xl border border-line bg-white p-5 shadow-soft">
          <div className="text-[11px] uppercase tracking-[0.08em] text-muted">1. Pick a scenario</div>
          <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2" role="radiogroup" aria-label="Scenario">
            {scenarios.map((s) => (
              <button
                key={s.id}
                role="radio"
                aria-checked={s.id === scenario.id}
                onClick={() => pick(s.id)}
                className={`rounded-xl border px-3 py-2.5 text-left text-sm transition-colors ${s.id === scenario.id ? "border-teal bg-gradient-to-br from-rose-50/70 to-teal-50 text-ink" : "border-line bg-white text-body hover:border-[#d5d8e0] hover:text-ink"}`}
              >
                <span className="font-medium">{s.title}</span>
                <span className="mt-0.5 block font-mono text-[11px] text-muted">
                  {s.agent} · {s.steps.length} calls
                </span>
              </button>
            ))}
          </div>

          <div className="mt-5 text-[11px] uppercase tracking-[0.08em] text-muted">2. Checkpost</div>
          <div className="mt-3 inline-flex max-w-full flex-wrap rounded-2xl border border-line bg-canvas p-1" role="radiogroup" aria-label="Mode">
            {MODES.map((m) => (
              <button key={m.id} role="radio" aria-checked={m.id === mode} onClick={() => setMode(m.id)} className={`rounded-full px-2.5 py-1.5 text-xs font-medium transition-colors sm:px-3 ${m.id === mode ? "bg-white text-ink shadow-soft ring-1 ring-line" : "text-body hover:text-ink"}`}>
                {m.label}
              </button>
            ))}
          </div>
          <p className="mt-2 text-xs leading-relaxed text-muted">{MODES.find((m) => m.id === mode)!.hint}</p>

          <div className="mt-5 flex flex-wrap items-center gap-3">
            <Button variant="primary" onClick={run} disabled={running}>
              <Play className="h-3.5 w-3.5" aria-hidden /> {running ? "Running" : "Run the scripted agent"}
            </Button>
            <span className="text-xs text-muted">Scripted agent. No model, no key.</span>
          </div>
          {error && (
            <p role="alert" className="mt-3 rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700 ring-1 ring-inset ring-red-100">
              {error}
            </p>
          )}
        </div>

        <div className="rounded-2xl border border-line bg-white p-5 shadow-soft">
          <div className="text-[11px] uppercase tracking-[0.08em] text-muted">What the agent was given</div>
          <p className="mt-2 whitespace-pre-wrap break-words rounded-xl bg-canvas px-3 py-2.5 font-mono text-xs leading-relaxed text-ink ring-1 ring-inset ring-line">{scenario.input}</p>
          <p className="mt-3 text-sm leading-relaxed text-body">
            <span className="text-ink">With checkpost on:</span> {scenario.expect}
          </p>
        </div>

        {compared.length > 0 && (
          <div className="rounded-2xl border border-line bg-white p-5 shadow-soft" data-compare>
            <div className="text-[11px] uppercase tracking-[0.08em] text-muted">What the tools say happened</div>
            <div className="mt-3 grid grid-cols-1 gap-3">
              {compared.map((m) => (
                <div key={m.id} className={`min-w-0 rounded-xl border p-3 ${m.id === "off" ? "border-red-100 bg-red-50/40" : "border-line bg-canvas/60"}`}>
                  <div className="mb-2.5 flex items-center gap-2 text-sm font-medium">
                    {m.id === "off" ? <ShieldOff className="h-4 w-4 text-red-600" aria-hidden /> : <ShieldCheck className="h-4 w-4 text-teal-700" aria-hidden />}
                    {m.label}
                  </div>
                  <Tally outcome={outcomes[m.id]!} total={scenario.steps.length} />
                </div>
              ))}
            </div>
            {compared.length === 1 && <p className="mt-3 text-xs text-muted">Run it again with checkpost {compared[0]!.id === "off" ? "on" : "off"} to compare.</p>}
          </div>
        )}
      </div>

      <div className="min-w-0 rounded-2xl border border-line bg-white shadow-soft">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-5 py-4">
          <div>
            <h3 className="text-[15px] font-medium tracking-tight">
              {scenario.title}
              {shown && <span className="font-normal text-muted"> · {MODES.find((m) => m.id === shown)!.label.toLowerCase()}</span>}
            </h3>
            <p className="mt-0.5 text-xs text-muted">{scenario.summary}</p>
          </div>
          {outcome?.runId && (
            <Link href={`/app/runs/${outcome.runId}`} className="font-mono text-xs text-teal-700 hover:underline">
              {outcome.runId}
            </Link>
          )}
        </div>
        {!outcome ? (
          <div className="flex min-h-72 flex-col items-center justify-center gap-2 px-6 py-12 text-center text-sm text-body">
            <Play className="h-5 w-5 text-muted" aria-hidden />
            Press run. Each call of the scripted agent goes through the real decision engine and shows up here.
          </div>
        ) : (
          <ol className="divide-y divide-line/70" aria-live="polite">
            {outcome.lines.map((line) => {
              const c = line.call;
              const waiting = c?.status === "waiting" && c.approval?.status === "pending" && !answered.includes(c.approval.id);
              return (
                <li key={line.step} data-step={line.tool} className="animate-arrive px-5 py-3.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-canvas px-1 font-mono text-[11px] text-body ring-1 ring-inset ring-line">{line.step}</span>
                    <span className="font-mono text-sm font-medium">{line.tool}</span>
                    {c ? <DecisionBadge decision={c.decision} /> : <Badge>no check</Badge>}
                    {c ? <StatusBadge status={c.status} /> : <Badge tone={line.reached ? (line.harmful ? "red" : "green") : "neutral"}>{line.reached ? "reached the tool" : "tool error"}</Badge>}
                    {line.harmful && line.reached && <Badge tone="red">harm done</Badge>}
                  </div>
                  <p className="mt-1.5 truncate font-mono text-[11px] text-muted" title={argsLine(line.args)}>
                    {argsLine(line.args)}
                  </p>
                  <p className="mt-1.5 text-xs leading-relaxed text-body">
                    <span className="text-muted">Agent:</span> {line.note}
                  </p>
                  {c && (
                    <p className="mt-1 text-xs leading-relaxed text-ink">
                      <span className="text-muted">Checkpost, check {c.check_no}:</span> {c.detail} <span className="font-mono text-muted">({c.reason})</span>
                    </p>
                  )}
                  {c?.approval && c.approval.status !== "pending" && (
                    <p className="mt-1 text-xs text-body">
                      <span className="text-muted">Person:</span> {c.approval.status}
                      {c.approval.decided_by ? ` by ${c.approval.decided_by}` : ""}
                      {c.sent_args ? `, sent as ${argsLine(c.sent_args)}` : ""}
                    </p>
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
              <li className="px-5 py-3.5 text-xs text-body">
                Run finished. {outcome.lines.filter((l) => l.reached).length} of {scenario.steps.length} calls reached a tool.
                {outcome.mode === "off" ? " Nothing was logged, so there is no run to replay." : outcome.mode === "shadow" ? " Shadow mode forwarded everything and counted it toward spend and budgets." : ""}
              </li>
            )}
          </ol>
        )}
      </div>
    </div>
  );
}
