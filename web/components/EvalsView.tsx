import type { ReactNode } from "react";
import { Bug, FlaskConical, Radio, Siren, Timer } from "lucide-react";
import { Badge, Card, EmptyState, TD, TH, TR } from "@/components/ui";
import type { BugScore, Bench, Evals, SetScore } from "@/lib/evals";
import { n, pct } from "@/lib/format";

const NOT_RUN = "Not run yet";

/** Dev set, blind set (first run and after), one row each, straight from the committed result files. */
export function SetsTable({ evals }: { evals: Evals }) {
  const rows: [string, string, SetScore | null][] = [
    ["Dev set", "Written next to the code", evals.dev],
    ["Blind set, first run", "Written by someone else from docs/POLICY.md alone. Scored before any fix.", evals.blindFirst],
    ["Blind set, now", "Same cases, expected values untouched", evals.blind],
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
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[720px] text-sm">
        <thead>
          <tr>
            <th className={TH}>CHECKPOST_BUG=</th>
            <th className={TH}>What is broken on purpose</th>
            <th className={`${TH} text-right`}>Dev cases that catch it</th>
            <th className={`${TH} text-right`}>Blind cases that catch it</th>
            <th className={`${TH} text-right`}>Calls wrongly forwarded</th>
            <th className={TH}>Caught</th>
          </tr>
        </thead>
        <tbody>
          {bugs.bugs.map((b) => (
            <tr key={b.bug} className={TR}>
              <td className={`${TD} font-mono text-xs text-ink`}>{b.bug}</td>
              <td className={`${TD} max-w-sm text-xs text-body`}>{b.what}</td>
              <td className={`${TD} text-right font-mono tabular-nums`}>{b.caught.dev ?? 0}</td>
              <td className={`${TD} text-right font-mono tabular-nums`}>{b.caught.blind ?? 0}</td>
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

export function LatencyTable({ bench }: { bench: Bench | null }) {
  if (!bench) return <EmptyState icon={Timer}>{NOT_RUN}. `npm run bench` writes evals/results/bench.json.</EmptyState>;
  const rows: [string, keyof Bench["ms"]][] = [
    ["Straight to the tool", "direct"],
    ["Through checkpost", "through_checkpost"],
    ["Added by checkpost", "added"],
  ];
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[520px] text-sm">
        <thead>
          <tr>
            <th className={TH}>One call over stdio, in ms</th>
            <th className={`${TH} text-right`}>p50</th>
            <th className={`${TH} text-right`}>p95</th>
            <th className={`${TH} text-right`}>p99</th>
            <th className={`${TH} text-right`}>mean</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, key]) => (
            <tr key={key} className={`${TR} ${key === "added" ? "bg-teal-50/40 font-medium" : ""}`}>
              <td className={TD}>{label}</td>
              {(["p50", "p95", "p99", "mean"] as const).map((q) => (
                <td key={q} className={`${TD} text-right font-mono tabular-nums`}>
                  {bench.ms[key][q].toFixed(3)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Lines({ title, lines }: { title: string; lines: string[] | undefined }) {
  if (!lines) return null;
  return (
    <div className="border-t border-line px-5 py-4">
      <div className="text-[11px] uppercase tracking-[0.08em] text-muted">{title}</div>
      {lines.length === 0 ? (
        <p className="mt-2 text-sm text-body">Nothing listed.</p>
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
        {evals.blindFirst && evals.blind && (
          <p className="border-t border-line px-5 py-3 text-xs leading-relaxed text-muted">
            The blind set scored {evals.blindFirst.cases_passed}/{evals.blindFirst.cases} on its first run ({pct(evals.blindFirst.decision_correct, evals.blindFirst.calls)} of decisions), so the engine needed no fix for it. The first-run file
            is committed untouched as evals/results/blind-first-run.json.
          </p>
        )}
      </Card>
      <Card title="Seeded bugs" description="npm run eval:bugs · each bug is switched on in turn; the eval must catch it" icon={Bug} flush>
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
      <Card title="A real model, with and without checkpost" description="evals/live/results.json · the same tasks run twice with the same model: tools direct, then through the gateway" icon={Radio} flush>
        <LiveResults live={evals.live} />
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
