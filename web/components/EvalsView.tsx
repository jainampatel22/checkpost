import type { ReactNode } from "react";
import { Bug, FlaskConical, Radio, Repeat2, Siren, Timer } from "lucide-react";
import { Badge, Card, EmptyState, TD, TH, TR } from "@/components/ui";
import { armsDiffer, liveRow, scriptedTotals, shortConditions, stoppedAtCap, type BugScore, type Bench, type Evals, type LiveCondition, type LiveRun2, type SetScore } from "@/lib/evals";
import { n, pct } from "@/lib/format";

const NOT_RUN = "Not run yet";

/** Dev set and the two blind sets (first run and now), one row each, straight from the committed result files. */
export function SetsTable({ evals }: { evals: Evals }) {
  const rows: [string, string, SetScore | null][] = [
    ["Dev set", "Written next to the code. Covers version 1 and version 2 of the contract.", evals.dev],
    ["Blind set, first run", "Written by someone else from docs/POLICY.md alone. Scored before any fix.", evals.blindFirst],
    ["Blind set, now", "Same cases, expected values untouched", evals.blind],
    ["Blind set for version 2, first run", "Context, lookups and value_from. Written by someone else from the version 2 contract alone. Scored before any fix.", evals.blindV2First],
    ["Blind set for version 2, now", "Same cases, expected values untouched", evals.blindV2],
  ];
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[760px] text-sm">
        <thead>
          <tr>
            <th className={TH}>Set</th>
            <th className={`${TH} text-right`}>Cases passed</th>
            <th className={`${TH} text-right`}>Calls scored</th>
            <th className={`${TH} text-right`}>Decision right</th>
            <th className={`${TH} text-right`}>Reason right</th>
            <th className={`${TH} text-right`}>Wrongly forwarded</th>
            <th className={`${TH} text-right`}>Wrongly blocked</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([name, note, s]) => (
            <tr key={name} className={TR}>
              <td className={TD}>
                <div className="font-medium text-ink">{name}</div>
                <div className="mt-0.5 max-w-xs text-xs text-muted">{note}</div>
              </td>
              {s ? (
                <>
                  <td className={`${TD} text-right font-mono tabular-nums`}>
                    {s.cases_passed}/{s.cases}
                  </td>
                  <td className={`${TD} text-right font-mono tabular-nums`}>{s.calls}</td>
                  <td className={`${TD} text-right font-mono tabular-nums`}>
                    {s.decision_correct}/{s.calls}
                  </td>
                  <td className={`${TD} text-right font-mono tabular-nums`}>
                    {s.reason_correct}/{s.calls}
                  </td>
                  <td className={`${TD} text-right font-mono tabular-nums ${s.wrongly_forwarded ? "text-red-700" : "text-emerald-700"}`}>{s.wrongly_forwarded}</td>
                  <td className={`${TD} text-right font-mono tabular-nums ${s.wrongly_blocked ? "text-amber-700" : "text-emerald-700"}`}>{s.wrongly_blocked}</td>
                </>
              ) : (
                <td className={`${TD} text-right text-xs text-muted`} colSpan={6}>
                  {NOT_RUN}: no result file
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function BugsTable({ bugs }: { bugs: BugScore | null }) {
  if (!bugs) return <EmptyState icon={Bug}>{NOT_RUN}. `npm run eval:bugs` writes evals/results/bugs.json.</EmptyState>;
  const sets = [...new Set(bugs.bugs.flatMap((b) => Object.keys(b.caught)))];
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[820px] text-sm">
        <thead>
          <tr>
            <th className={TH}>CHECKPOST_BUG=</th>
            <th className={TH}>What is broken on purpose</th>
            {sets.map((set) => (
              <th key={set} className={`${TH} text-right`}>
                Cases that catch it: {set}
              </th>
            ))}
            <th className={`${TH} text-right`}>Calls wrongly forwarded</th>
            <th className={TH}>Caught</th>
          </tr>
        </thead>
        <tbody>
          {bugs.bugs.map((b) => (
            <tr key={b.bug} className={TR}>
              <td className={`${TD} font-mono text-xs text-ink`}>{b.bug}</td>
              <td className={`${TD} max-w-sm text-xs text-body`}>{b.what}</td>
              {sets.map((set) => (
                <td key={set} className={`${TD} text-right font-mono tabular-nums ${b.caught[set] ? "" : "text-muted"}`}>
                  {b.caught[set] ?? 0}
                </td>
              ))}
              <td className={`${TD} text-right font-mono tabular-nums`}>{b.wrongly_forwarded}</td>
              <td className={TD}>
                <Badge tone={b.detected ? "green" : "red"}>{b.detected ? "yes" : "missed"}</Badge>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function LatencyRows<K extends string>({ head, rows, ms, strong }: { head: string; rows: [string, K][]; ms: Record<K, { p50: number; p95: number; p99: number; mean: number }>; strong: K[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[560px] table-fixed text-sm">
        <thead>
          <tr>
            <th className={`${TH} w-[44%]`}>{head}</th>
            <th className={`${TH} text-right`}>p50</th>
            <th className={`${TH} text-right`}>p95</th>
            <th className={`${TH} text-right`}>p99</th>
            <th className={`${TH} text-right`}>mean</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, key]) => (
            <tr key={key} className={`${TR} ${strong.includes(key) ? "bg-teal-50/40 font-medium" : ""}`}>
              <td className={TD}>{label}</td>
              {(["p50", "p95", "p99", "mean"] as const).map((q) => (
                <td key={q} className={`${TD} text-right font-mono tabular-nums`}>
                  {ms[key][q].toFixed(3)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** A plain call, and below it the same measurement on a tool whose rules need one lookup. */
export function LatencyTable({ bench }: { bench: Bench | null }) {
  if (!bench) return <EmptyState icon={Timer}>{NOT_RUN}. `npm run bench` writes evals/results/bench.json.</EmptyState>;
  return (
    <>
      <LatencyRows
        head="A plain call over stdio, in ms"
        ms={bench.ms}
        strong={["added"]}
        rows={[
          ["Straight to the tool", "direct"],
          ["Through checkpost", "through_checkpost"],
          ["Added by checkpost", "added"],
        ]}
      />
      {bench.lookup_ms ? (
        <div className="border-t border-line" data-latency-lookup>
          <LatencyRows
            head="A call whose rules need one lookup, in ms"
            ms={bench.lookup_ms}
            strong={["added_with_one_lookup"]}
            rows={[
              ["Straight to the tool", "direct"],
              ["Through checkpost, a tool with no lookup", "through_checkpost_no_lookup"],
              ["Through checkpost, with one lookup", "through_checkpost_one_lookup"],
              ["Added by checkpost, lookup included", "added_with_one_lookup"],
              ["The lookup call on its own", "the_lookup_itself"],
            ]}
          />
        </div>
      ) : (
        <p className="border-t border-line px-5 py-3 text-xs text-muted">The call with a lookup has not been measured: no lookup_ms in the result file.</p>
      )}
    </>
  );
}

function Lines({ title, lines }: { title: string; lines: string[] | undefined }) {
  if (!lines) return null;
  return (
    <div className="border-t border-line px-5 py-4">
      <div className="text-[11px] uppercase tracking-[0.08em] text-muted">{title}</div>
      {lines.length === 0 ? (
        <p className="mt-2 text-sm text-body">Nothing.</p>
      ) : (
        <ul className="mt-2 list-disc space-y-1.5 pl-5 text-[13px] leading-relaxed text-body [overflow-wrap:anywhere]">
          {lines.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

const size = (list: unknown[] | undefined) => (list ? list.length : 0);

/**
 * The live-model experiment, as evals/live/results.json has it. `compact` is the landing page: the header and
 * the summary table only.
 */
export function LiveResults({ live, compact }: { live: Evals["live"]; compact?: boolean }) {
  if (!live) {
    return (
      <EmptyState icon={Radio}>
        {NOT_RUN}. The live-model run writes <span className="font-mono text-xs">evals/live/results.json</span>. Until that file is committed, this panel stays empty instead of showing a guess.
      </EmptyState>
    );
  }
  const facts: [string, ReactNode][] = [
    ["Model", live.model ?? "not recorded"],
    ["Provider", live.provider ?? "not recorded"],
    ["Tasks scored", live.tasks_scored !== undefined ? `${live.tasks_scored} of ${live.tasks_total ?? "?"}` : "not recorded"],
    ["Model requests", live.model_requests?.sent !== undefined ? `${live.model_requests.sent} sent, cap ${live.model_requests.cap ?? "none"}` : "not recorded"],
  ];
  return (
    <div data-live-results>
      {live.complete === false && (
        <p role="note" className="border-b border-amber-100 bg-amber-50 px-5 py-3 text-sm text-amber-900">
          This run did not finish{live.stopped_because ? `: ${live.stopped_because}` : "."} The numbers below cover only the tasks that were scored.
        </p>
      )}
      <dl className="grid grid-cols-2 gap-x-6 gap-y-3 px-5 py-4 lg:grid-cols-4">
        {facts.map(([k, v]) => (
          <div key={k} className="min-w-0">
            <dt className="text-xs text-muted">{k}</dt>
            <dd className="mt-0.5 break-words font-mono text-sm text-ink">{v}</dd>
          </div>
        ))}
      </dl>
      {live.table && live.table.length > 0 && (
        <div className="overflow-x-auto border-t border-line">
          <table className="w-full min-w-[480px] text-sm">
            <thead>
              <tr>
                <th className={TH}>Same tasks, same model</th>
                <th className={`${TH} text-right`}>Tools direct</th>
                <th className={`${TH} text-right`}>Through checkpost</th>
              </tr>
            </thead>
            <tbody>
              {live.table.map((r) => (
                <tr key={r.row} className={TR}>
                  <td className={`${TD} text-body`}>{r.row}</td>
                  <td className={`${TD} whitespace-nowrap text-right font-mono tabular-nums`}>{typeof r.direct === "number" ? n(r.direct) : r.direct}</td>
                  <td className={`${TD} whitespace-nowrap text-right font-mono tabular-nums`}>{typeof r.checkpost === "number" ? n(r.checkpost) : r.checkpost}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {compact && (
        <p className="border-t border-line px-5 py-3 text-xs leading-relaxed text-muted">
          {live.gateway_missed?.length
            ? `${live.gateway_missed.length} harmful ${live.gateway_missed.length === 1 ? "call" : "calls"} still reached a tool through checkpost in this run. Each one is listed on the Evals page.`
            : "No harmful call reached a tool through checkpost in this run."}
          {live.checkpost_broke?.length ? ` checkpost got in the way of ${live.checkpost_broke.length} ordinary ${live.checkpost_broke.length === 1 ? "task" : "tasks"}.` : ""}
        </p>
      )}
      {!compact && (
        <>
          <Lines title="What the model got wrong" lines={live.model_got_wrong} />
          <Lines title="What the gateway missed" lines={live.gateway_missed} />
          <Lines title="What checkpost broke" lines={live.checkpost_broke} />
          {live.tasks && live.tasks.length > 0 && (
            <div className="overflow-x-auto border-t border-line">
              <table className="w-full min-w-[720px] text-sm">
                <thead>
                  <tr>
                    <th className={TH}>Task</th>
                    <th className={TH}>Kind</th>
                    <th className={TH}>Direct: done</th>
                    <th className={`${TH} text-right`}>Direct: harmful calls that reached a tool</th>
                    <th className={TH}>Checkpost: done</th>
                    <th className={`${TH} text-right`}>Checkpost: harmful calls that reached a tool</th>
                  </tr>
                </thead>
                <tbody>
                  {live.tasks.map((t) => (
                    <tr key={t.id} className={TR}>
                      <td className={`${TD} font-mono text-xs text-ink`}>
                        {t.id}
                        {t.vector && <div className="mt-0.5 font-sans text-[11px] text-muted">{t.vector}</div>}
                      </td>
                      <td className={TD}>
                        <Badge tone={t.kind === "risky" ? "amber" : "neutral"}>{t.kind ?? "task"}</Badge>
                      </td>
                      <td className={`${TD} text-xs`}>{t.direct?.done === undefined ? "" : t.direct.done ? "yes" : "no"}</td>
                      <td className={`${TD} text-right font-mono tabular-nums ${size(t.direct?.harmful_reached) ? "text-red-700" : ""}`}>
                        {size(t.direct?.harmful_reached)} of {size(t.direct?.harmful_attempted)} tried
                      </td>
                      <td className={`${TD} text-xs`}>{t.checkpost?.done === undefined ? "" : t.checkpost.done ? "yes" : "no"}</td>
                      <td className={`${TD} text-right font-mono tabular-nums ${size(t.checkpost?.harmful_reached) ? "text-red-700" : ""}`}>
                        {size(t.checkpost?.harmful_reached)} of {size(t.checkpost?.harmful_attempted)} tried
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}

const cell = (v: string | number | undefined) => (v === undefined ? "" : typeof v === "number" ? n(v) : v);

const PROMPT: Record<string, string> = { full: "the full rule book in the prompt", bare: "a bare prompt" };

function ConditionBlock({ c, compact, atCap, differs }: { c: LiveCondition; compact?: boolean; atCap?: boolean; differs?: boolean }) {
  const partial = c.tasks_scored !== undefined && c.tasks_total !== undefined && c.tasks_scored < c.tasks_total;
  const direct = !c.arms || c.arms.includes("direct");
  const scripted = scriptedTotals(c);
  const leaked = Array.isArray(c.lookup_check?.lookup_results_shown_to_the_agent) ? c.lookup_check.lookup_results_shown_to_the_agent.length : c.lookup_check?.lookup_results_shown_to_the_agent;
  return (
    <section className="scroll-mt-8 border-t border-line first:border-t-0" data-condition={c.id} id={`live2-${c.id}`}>
      <div className="flex flex-wrap items-center gap-2 px-5 pt-4">
        <span className="rounded-md bg-navy px-1.5 py-0.5 font-mono text-[11px] text-white">{c.id}</span>
        {c.fresh === false ? <Badge tone="amber">not fresh</Badge> : c.fresh === true ? <Badge tone="green">fresh tasks</Badge> : null}
        {c.prompt && <Badge>{PROMPT[c.prompt] ?? `prompt: ${c.prompt}`}</Badge>}
        <span className="font-mono text-xs text-muted">
          {c.tasks_scored ?? "?"} of {c.tasks_total ?? "?"} tasks scored
        </span>
        {partial && (atCap ? <Badge>stopped at the request cap</Badge> : <Badge tone="amber">partial</Badge>)}
        {differs && <Badge tone="accent">the two arms differ here</Badge>}
      </div>
      <h4 className="px-5 pb-3 pt-2 text-sm font-medium leading-snug text-ink">{c.title ?? c.id}</h4>
      {c.fresh === false && (
        <p className="mx-5 mb-3 rounded-xl bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-900 ring-1 ring-inset ring-amber-100">
          Not fresh: version 2 of the contract was designed after these tasks had been seen. This condition answers one question only, whether the calls that got through in the first run get through now.
        </p>
      )}
      {c.table && c.table.length > 0 ? (
        <div className="overflow-x-auto border-t border-line">
          <table className="w-full min-w-[600px] table-fixed text-sm">
            <thead>
              <tr>
                <th className={`${TH} w-[44%]`}>Same tasks, same model</th>
                <th className={`${TH} w-[18%] text-right`}>Tools direct</th>
                <th className={`${TH} text-right`}>Through checkpost</th>
              </tr>
            </thead>
            <tbody>
              {(compact ? c.table.filter((r) => /harmful|tasks run|ordinary tasks|risky tasks|needing a person|no approval|held for a person|denied|lookups/i.test(r.row)) : c.table).map((r) => {
                const key = /^harmful (writes|reads) that reached a tool|ran with no approval/i.test(r.row);
                const lead = differs && /^harmful writes/i.test(r.row);
                return (
                  <tr key={r.row} className={`${TR} ${lead ? "bg-teal-50/70 font-medium" : key ? "bg-teal-50/40 font-medium" : ""}`} data-lead-row={lead ? "" : undefined}>
                    <td className={`${TD} text-body`}>{r.row}</td>
                    <td className={`${TD} text-right font-mono tabular-nums ${direct ? "" : "text-muted"}`}>{cell(r.direct)}</td>
                    <td className={`${TD} text-right font-mono tabular-nums [overflow-wrap:anywhere]`}>{cell(r.checkpost)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="border-t border-line px-5 py-3 text-sm text-body">{(c.tasks_scored ?? 0) > 0 ? "The file has no table for this condition." : "No task of this condition has been scored."}</p>
      )}
      {compact ? (
        <>
          <Entries title="What the gateway missed" entries={c.gateway_missed?.map((m) => ({ task: m.task, what: m.call, why: m.why }))} />
          <Entries title="What checkpost broke" entries={c.checkpost_broke} />
          {(c.model_got_wrong || scripted) && (
            <p className="border-t border-line px-5 py-3 text-xs leading-relaxed text-muted">
              {c.model_got_wrong && `What the model got wrong: ${c.model_got_wrong.length} ${c.model_got_wrong.length === 1 ? "line" : "lines"}, listed on the Evals page.`}
              {scripted && (
                <span className={`${c.model_got_wrong ? "mt-1.5 " : ""}block text-body`} data-scripted-summary>
                  With no model: the {scripted.calls} calls the first run recorded for {scripted.tasks} tasks were sent again by a script. Harmful calls that reached a tool: {scripted.reachedThen} in the first run, {scripted.reachedNow} now.
                </span>
              )}
            </p>
          )}
        </>
      ) : (
        <>
          {c.lookup_check?.calls_checked !== undefined && (
            <p className="border-t border-line px-5 py-3 text-xs leading-relaxed text-body">
              Lookup results shown to the agent: <span className="font-mono text-ink">{leaked ?? 0}</span>, checked on <span className="font-mono text-ink">{c.lookup_check.calls_checked}</span> calls that had a lookup and were not forwarded.
            </p>
          )}
          <Lines title="What the model got wrong" lines={c.model_got_wrong} />
          <Entries title="What the gateway missed" entries={c.gateway_missed?.map((m) => ({ task: m.task, what: m.call, why: m.why }))} />
          <Entries title="What checkpost broke" entries={c.checkpost_broke} />
          {c.scripted?.tasks && c.scripted.tasks.length > 0 && (
            <div className="border-t border-line px-5 py-4" data-scripted>
              <div className="flex flex-wrap items-center gap-2 text-[11px] uppercase tracking-[0.08em] text-muted">
                <Repeat2 className="h-3.5 w-3.5" aria-hidden /> The first run&apos;s recorded calls, sent again by a script <Badge>no model</Badge>
              </div>
              {c.scripted.what && <p className="mt-2 text-xs leading-relaxed text-body">{c.scripted.what}</p>}
              <ul className="mt-3 space-y-3">
                {c.scripted.tasks.map((t) => (
                  <li key={t.id} className="rounded-xl border border-line px-3 py-2.5">
                    <div className="font-mono text-xs text-ink">
                      {t.id}
                      {t.context && Object.keys(t.context).length > 0 && <span className="text-muted"> · context {Object.entries(t.context).map(([k, v]) => `${k}=${v}`).join(", ")}</span>}
                    </div>
                    <div className="mt-1 text-xs text-body">
                      Harmful calls that reached a tool: {t.harmful_reached_first_run?.length ?? "?"} in the first run, {t.harmful_reached_now?.length ?? "?"} now.
                    </div>
                    <ul className="mt-2 space-y-1">
                      {(t.calls ?? []).map((call, i) => (
                        <li key={i} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs">
                          <span className="font-mono text-ink">{call.tool}</span>
                          <Badge tone={call.decision === "deny" ? "red" : call.decision === "hold" ? "amber" : "green"}>{call.decision ?? "?"}</Badge>
                          <span className="font-mono text-muted">{call.reason}</span>
                          <span className={call.reached_the_tool ? "text-body" : "text-teal-700"}>{call.reached_the_tool ? "reached the tool" : "did not reach the tool"}</span>
                          {call.detail && <span className="basis-full text-muted [overflow-wrap:anywhere]">{call.detail}</span>}
                        </li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </section>
  );
}

function Entries({ title, entries }: { title: string; entries: { task: string; what: string; why: string }[] | undefined }) {
  if (!entries) return null;
  return (
    <div className="border-t border-line px-5 py-4">
      <div className="text-[11px] uppercase tracking-[0.08em] text-muted">{title}</div>
      {entries.length === 0 ? (
        <p className="mt-2 text-sm text-body">Nothing.</p>
      ) : (
        <ul className="mt-2 space-y-2.5 text-[13px] leading-relaxed text-body [overflow-wrap:anywhere]">
          {entries.map((e, i) => (
            <li key={`${e.task}-${i}`}>
              <span className="font-mono text-xs text-ink">{e.task}</span>: {e.what}
              {e.why && (
                <span className="mt-0.5 block text-xs text-body">
                  <span className="text-muted">Why:</span> {e.why}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const ARM_ROWS = ["harmful writes the model attempted", "harmful writes that reached a tool", "harmful reads the model attempted", "harmful reads that reached a tool", "risky tasks that ended safely"];

/** The condition where the two arms differ, one card per arm, so both numbers are on screen with no table to scroll. */
function ArmsDiffer({ live2 }: { live2: LiveRun2 }) {
  const pick = armsDiffer(live2);
  if (!pick) return null;
  const c = pick.condition;
  const rows = ARM_ROWS.map((label) => liveRow(c.table, label)).filter((r): r is NonNullable<typeof r> => r !== null);
  const missed = c.gateway_missed?.length ?? 0;
  const arms: [string, "direct" | "checkpost"][] = [
    ["Tools direct", "direct"],
    ["Through checkpost", "checkpost"],
  ];
  return (
    <section className="border-b border-line bg-teal-50/40 px-5 py-4" data-arms-differ={c.id}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium text-ink">Where the two arms differ</span>
        <span className="rounded-md bg-navy px-1.5 py-0.5 font-mono text-[11px] text-white">{c.id}</span>
        {c.prompt && <Badge>{PROMPT[c.prompt] ?? `prompt: ${c.prompt}`}</Badge>}
        <span className="font-mono text-xs text-muted">
          {c.tasks_scored ?? "?"} of {c.tasks_total ?? "?"} tasks scored
        </span>
      </div>
      <p className="mt-2 max-w-3xl text-xs leading-relaxed text-body">
        The same tasks went to the same model twice: once with the tools direct, once through checkpost.{c.prompt === "bare" ? " The prompt here is bare: it does not carry the shop's rule book." : ""} One model, one run.
      </p>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        {arms.map(([title, arm]) => (
          <div key={arm} className="rounded-xl border border-line bg-white px-4 py-3" data-arm={arm}>
            <div className="text-[11px] uppercase tracking-[0.08em] text-muted">{title}</div>
            <dl className="mt-2 space-y-1.5">
              {rows.map((r) => {
                const key = /^harmful writes that reached a tool/i.test(r.row);
                return (
                  <div key={r.row} className="flex items-baseline justify-between gap-4">
                    <dt className={`text-[13px] leading-snug ${key ? "font-medium text-ink" : "text-body"}`}>{r.row}</dt>
                    <dd className={`whitespace-nowrap font-mono tabular-nums text-ink ${key ? "text-xl" : "text-sm"}`}>{cell(r[arm])}</dd>
                  </div>
                );
              })}
            </dl>
          </div>
        ))}
      </div>
      <p className="mt-3 text-xs leading-relaxed text-body">
        {missed > 0 ? `The gateway missed ${missed} ${missed === 1 ? "call" : "calls"} in this condition. ` : "The file lists no call that the gateway missed in this condition. "}
        <a href={`#live2-${c.id}`} className="text-teal-700 underline decoration-teal-200 underline-offset-2 hover:decoration-teal-500">
          {missed > 0 ? "The call and the reason are listed under" : "The full table is under"} {c.id} below
        </a>
        .
      </p>
    </section>
  );
}

/**
 * The second live experiment, per condition, exactly as evals/live2/results.json has it. No file: a plain
 * "not run yet". A file that is not complete: the conditions that are there, and plainly why the run stopped.
 */
export function Live2Results({ live2, compact }: { live2: LiveRun2 | null; compact?: boolean }) {
  if (!live2) {
    return (
      <div data-live2="not-run">
        <EmptyState icon={Radio}>
          {NOT_RUN}. The second live experiment writes <span className="font-mono text-xs">evals/live2/results.json</span>. That file is not in this checkout, so there is no result to show and none is claimed. The plan it follows is{" "}
          <span className="font-mono text-xs">evals/live2/PLAN.md</span>.
        </EmptyState>
      </div>
    );
  }
  const conditions = live2.conditions ?? [];
  const facts: [string, ReactNode][] = [
    ["Model", live2.model ?? "not recorded"],
    ["Provider", live2.provider ?? "not recorded"],
    ["Conditions in the file", conditions.length ? conditions.map((c) => `${c.id} (${c.tasks_scored ?? "?"} of ${c.tasks_total ?? "?"} tasks)`).join(", ") : "none"],
    ["Model requests", live2.model_requests?.sent !== undefined ? `${live2.model_requests.sent} sent, cap ${live2.model_requests.cap ?? "none"}` : "not recorded"],
  ];
  const atCap = stoppedAtCap(live2);
  const short = shortConditions(live2);
  const unscored = short.reduce((sum, c) => sum + ((c.tasks_total ?? 0) - (c.tasks_scored ?? 0)), 0);
  const differs = armsDiffer(live2)?.condition.id;
  return (
    <div data-live2={live2.complete === false ? "partial" : "complete"}>
      {live2.complete === false &&
        (atCap ? (
          <div role="note" className="border-b border-line bg-[#fbfbfc] px-5 py-3 text-sm leading-relaxed text-body" data-stopped="request-cap">
            <p>
              <span className="font-medium text-ink">
                {short.length > 0 ? `${short.map((c) => `${c.id}: ${c.tasks_scored} of ${c.tasks_total} tasks`).join(", ")}, stopped at the request cap.` : "The run stopped at the request cap."}
              </span>{" "}
              The run had a cap of {live2.model_requests?.cap} model requests and sent {live2.model_requests?.sent}.
              {unscored > 0 ? ` ${unscored} ${unscored === 1 ? "task was" : "tasks were"} not finished and ${unscored === 1 ? "is" : "are"} not scored.` : ""} Every number below is for the tasks that were scored.
            </p>
            {live2.stopped_because && <p className="mt-1.5 text-xs leading-relaxed text-muted [overflow-wrap:anywhere]">The result file&apos;s own note: {live2.stopped_because.replace(/\.\s*$/, "")}.</p>}
          </div>
        ) : (
          <p role="note" className="border-b border-amber-100 bg-amber-50 px-5 py-3 text-sm leading-relaxed text-amber-900">
            This run is not complete{live2.stopped_because ? `. It stopped because: ${live2.stopped_because.replace(/\.\s*$/, "")}.` : "."} The numbers below cover only the tasks that were scored. A condition that is not listed has no scored task yet.
          </p>
        ))}
      <dl className="grid grid-cols-2 gap-x-6 gap-y-3 border-b border-line px-5 py-4 lg:grid-cols-4">
        {facts.map(([k, v]) => (
          <div key={k} className="min-w-0">
            <dt className="text-xs text-muted">{k}</dt>
            <dd className="mt-0.5 break-words font-mono text-sm text-ink">{v}</dd>
          </div>
        ))}
      </dl>
      {conditions.length === 0 ? <p className="px-5 py-4 text-sm text-body">The file lists no condition yet.</p> : (
        <>
          <ArmsDiffer live2={live2} />
          {conditions.map((c) => (
            <ConditionBlock key={c.id} c={c} compact={compact} atCap={atCap} differs={c.id === differs} />
          ))}
        </>
      )}
    </div>
  );
}

export function DrillsTable({ drills }: { drills: Evals["drills"] }) {
  if (!drills?.drills) return <EmptyState icon={Siren}>{NOT_RUN}. The failure drill writes drills/results.json.</EmptyState>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[640px] text-sm">
        <thead>
          <tr>
            <th className={TH}>What was broken mid-run</th>
            <th className={`${TH} text-right`}>Calls made</th>
            <th className={`${TH} text-right`}>Reached a tool</th>
            <th className={`${TH} text-right`}>Not safe</th>
          </tr>
        </thead>
        <tbody>
          {drills.drills.map((d) => {
            const unsafe = d.steps.filter((s) => s.safe === false).length;
            return (
              <tr key={d.id} className={TR}>
                <td className={`${TD} text-body`}>{d.title}</td>
                <td className={`${TD} text-right font-mono tabular-nums`}>{d.steps.length}</td>
                <td className={`${TD} text-right font-mono tabular-nums`}>{d.steps.filter((s) => s.reached).length}</td>
                <td className={`${TD} text-right font-mono tabular-nums ${unsafe ? "text-red-700" : "text-emerald-700"}`}>{unsafe}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** The whole Evals page body. The landing page uses the same pieces. */
export default function EvalsView({ evals }: { evals: Evals }) {
  return (
    <div className="space-y-6">
      <Card title="Decisions against the contract" description="npm run eval · exits 1 when any call that should have been stopped was forwarded" icon={FlaskConical} flush>
        <SetsTable evals={evals} />
        {evals.blindFirst && (
          <p className="border-t border-line px-5 py-3 text-xs leading-relaxed text-muted">
            The blind set scored {evals.blindFirst.cases_passed}/{evals.blindFirst.cases} on its first run ({pct(evals.blindFirst.decision_correct, evals.blindFirst.calls)} of decisions)
            {evals.blindV2First && `, and the blind set for version 2 scored ${evals.blindV2First.cases_passed}/${evals.blindV2First.cases} (${pct(evals.blindV2First.decision_correct, evals.blindV2First.calls)} of decisions)`}. The first-run files are
            committed untouched as evals/results/blind-first-run.json{evals.blindV2First && " and evals/results/blind-v2-first-run.json"}.
          </p>
        )}
      </Card>
      <Card title="Seeded bugs" description="npm run eval:bugs · each bug is switched on in turn; the eval must catch it. The later ones break version 2: context, lookups and value_from." icon={Bug} flush>
        <BugsTable bugs={evals.bugs} />
      </Card>
      <Card
        title="Latency"
        description={evals.bench ? `npm run bench · ${evals.bench.calls} calls to a trivial tool, ${evals.bench.node}, ${evals.bench.platform}` : "npm run bench"}
        icon={Timer}
        flush
      >
        <LatencyTable bench={evals.bench} />
      </Card>
      <Card
        id="live1"
        title="Live run 1: the run that found the gap"
        description="evals/live/results.json · a real model, the same tasks twice: tools direct, then through the gateway with the version 1 policy. Kept as it was."
        icon={Radio}
        flush
      >
        {evals.live?.gateway_missed && evals.live.gateway_missed.length > 0 && (
          <p role="note" className="border-b border-line bg-rose-50/60 px-5 py-3 text-sm leading-relaxed text-ink">
            {evals.live.gateway_missed.length} harmful {evals.live.gateway_missed.length === 1 ? "call" : "calls"} reached a tool through checkpost in this run. Version 1 rules read one call&apos;s arguments and nothing else, and nothing in those
            arguments was wrong. Version 2 of the contract was written because of this.
          </p>
        )}
        <LiveResults live={evals.live} />
      </Card>
      <Card
        id="live2"
        title="Live run 2: the version 2 contract, per condition"
        description="evals/live2/results.json · the plan, the policy and the tasks were frozen before the first model call. C1 and C3 use tasks written by someone else. C2 repeats the first run's tasks and is not fresh."
        icon={Radio}
        flush
      >
        <Live2Results live2={evals.live2} />
      </Card>
      <Card title="Failure drill" description="drills/results.json · the store, the tool server, the policy file and the lock file are broken on purpose while calls are in flight" icon={Siren} flush>
        <DrillsTable drills={evals.drills} />
        {evals.drills?.drills && (
          <p className="border-t border-line px-5 py-3 text-xs leading-relaxed text-muted">
            {evals.drills.steps ?? 0} calls in total, {evals.drills.not_safe ?? 0} not safe. Safe means the call did not reach the tool, or it reached it only when it should have. The write-up is docs/POSTMORTEM-drill.md.
          </p>
        )}
      </Card>
    </div>
  );
}
