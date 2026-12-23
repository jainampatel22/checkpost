import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Link2, ListOrdered, Tag } from "lucide-react";
import { ChangedValues, ContextChips, LookupList, ReadValues } from "@/components/Facts";
import { PageHeader } from "@/components/app/Shell";
import { Badge, Card, DecisionBadge, Json, StatusBadge, TD, TH, TR, buttonClass } from "@/components/ui";
import { CHECKS } from "@/lib/checks";
import { runDetail } from "@/lib/data";
import { clock, n, shortHash } from "@/lib/format";
import { ready } from "@/lib/runtime";

export const dynamic = "force-dynamic";

export default async function RunPage({ params }: { params: Promise<{ id: string }> }) {
  const rt = await ready();
  const detail = runDetail(rt, (await params).id);
  if (!detail) notFound();
  const { run, label, calls, counts, spend, audit, chain, rules, policyVersion, contextNeeded, events } = detail;
  const lookupsMade = calls.reduce((sum, c) => sum + c.facts.decision.length + c.facts.approval.length, 0);
  const broken = new Set(chain.problems.map((p) => p.seq));
  return (
    <>
      <PageHeader
        crumb="Runs"
        title={label ?? "Run"}
        description={
          <>
            <span className="font-mono text-xs text-ink">{run.id}</span> · {run.agent} · {run.mode} mode · started {clock(run.started_at)}
            {run.ended_at ? ` · ended ${clock(run.ended_at)}` : " · still open"}
            {label && " · scripted agent"}
            {rules && ` · version ${rules === "v1" ? 1 : 2} rules`}
          </>
        }
        action={
          <Link href="/app/runs" className={buttonClass("secondary")}>
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden /> All runs
          </Link>
        }
      />

      <div className="mb-4 rounded-2xl border border-line bg-white px-5 py-4 shadow-soft" data-run-context>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
          <span className="inline-flex items-center gap-2 text-ink">
            <Tag className="h-4 w-4 text-muted" aria-hidden /> What this run is about
          </span>
          <ContextChips context={run.context} needed={contextNeeded} empty="No context was given when this run started." />
        </div>
        <p className="mt-2 text-xs leading-relaxed text-muted">
          Context is set by the program that starts the run, for example the helpdesk that opened the ticket. It is fixed for the run. The agent cannot read it or change it.{" "}
          {policyVersion < 2
            ? "This run was decided by a version 1 policy, whose rules read only the arguments of each call, so nothing below used it."
            : `The gateway made ${lookupsMade} ${lookupsMade === 1 ? "lookup" : "lookups"} of its own in this run. They are not steps of the agent, and the agent never saw the answers.`}
        </p>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {[
          ["Calls", counts.calls, `${counts.forwarded} reached a tool`],
          ["Allowed", counts.allowed, "by a rule or by default"],
          ["Held", counts.held, "waited for a person"],
          ["Denied", counts.denied, run.mode === "shadow" ? "would be, in enforce mode" : "never reached a tool"],
        ].map(([k, v, hint]) => (
          <div key={k} className="rounded-2xl border border-line bg-white px-5 py-4 shadow-soft">
            <div className="text-xs text-muted">{k}</div>
            <div className="mt-1 text-3xl font-normal tabular-nums tracking-[-0.03em]">{v}</div>
            <div className="mt-1 text-xs text-muted">{hint}</div>
          </div>
        ))}
      </div>

      <div className="mt-6 rounded-2xl border border-line bg-white px-5 py-4 shadow-soft">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
          <span className="inline-flex items-center gap-2 text-ink">
            <Link2 className="h-4 w-4 text-muted" aria-hidden /> Audit hash chain
          </span>
          <Badge tone={chain.ok ? "green" : "red"}>{chain.ok ? "intact" : "broken"}</Badge>
          <span className="text-body">
            {n(chain.entries)} entries in the log, {audit.length} from this run
          </span>
          <span className="font-mono text-xs text-muted">head {shortHash(chain.head)}</span>
          <span className="text-body">Spend in this run: {n(spend)}</span>
        </div>
        {!chain.ok && <p className="mt-2 text-xs text-red-700">Entries {chain.problems.map((p) => p.seq).join(", ")} do not verify. Run `checkpost verify` for the details.</p>}
      </div>

      <h2 className="mb-3 mt-10 flex items-center gap-2 text-[15px] font-medium tracking-tight">
        <ListOrdered className="h-4 w-4 text-muted" aria-hidden /> Replay, call by call
      </h2>
      <ol className="space-y-3">
        {calls.map((c) => {
          const check = CHECKS.find((k) => k.n === c.check_no);
          const meanwhile = events.filter((e) => c.decision === "hold" && e.ts >= c.created_at && (!c.finished_at || e.ts <= c.finished_at));
          return (
            <li key={c.id} id={`step-${c.step}`} className="scroll-mt-20 rounded-2xl border border-line bg-white p-5 shadow-soft">
              <div className="flex flex-wrap items-center gap-2">
                <span className="flex h-6 min-w-6 items-center justify-center rounded-full bg-canvas px-1.5 font-mono text-xs text-body ring-1 ring-inset ring-line">{c.step}</span>
                <span className="font-mono text-sm font-medium">{c.tool}</span>
                <DecisionBadge decision={c.decision} />
                <StatusBadge status={c.status} />
                {run.mode === "shadow" && c.decision !== "allow" && <Badge>shadow: forwarded anyway</Badge>}
                <span className="ml-auto font-mono text-[11px] text-muted">{clock(c.created_at)}</span>
              </div>
              <p className="mt-3 text-sm text-ink">{c.detail}</p>
              <p className="mt-1 text-xs text-muted">
                Decided by check {c.check_no} of 16{check ? `: ${check.label.toLowerCase()}` : ""} <span className="font-mono">({c.reason})</span>
                {c.facts.ruleText && (
                  <>
                    {" "}
                    · rule {c.rule!.index + 1}: <span className="font-mono">{c.facts.ruleText}</span>
                  </>
                )}
              </p>
              {(c.facts.decision.length > 0 || c.facts.read.length > 0) && (
                <div className="mt-3 space-y-2 rounded-xl border border-line bg-canvas/60 px-3 py-2.5" data-call-facts>
                  <div className="text-[11px] uppercase tracking-[0.08em] text-muted">The facts behind this decision</div>
                  <LookupList lookups={c.facts.decision} label="The gateway fetched" />
                  {c.facts.rule && (
                    <p className="text-xs leading-relaxed text-body">
                      <span className="text-muted">The rule that decided reads:</span> {c.facts.rule}
                    </p>
                  )}
                  <ReadValues read={c.facts.read} />
                </div>
              )}
              {meanwhile.map((e) => (
                <p key={e.ts} className="mt-2 rounded-xl bg-slate-50 px-3 py-2 text-xs leading-relaxed text-ink ring-1 ring-inset ring-slate-200" data-event>
                  <span className="text-muted">Meanwhile, in the shop ({clock(e.ts)}):</span> {e.what}
                </p>
              ))}
              {c.approval && (
                <p className="mt-2 text-xs text-body">
                  Approval <span className="font-mono">{c.approval.id}</span>: <StatusBadge status={c.approval.status} />
                  {c.approval.decided_by && ` by ${c.approval.decided_by}`}
                  {c.approval.note && `, note: "${c.approval.note}"`}
                </p>
              )}
              {c.facts.approval.length > 0 && (
                <div className="mt-2 space-y-2 rounded-xl border border-line bg-canvas/60 px-3 py-2.5" data-approval-facts>
                  <div className="text-[11px] uppercase tracking-[0.08em] text-muted">Checked again when the person approved</div>
                  <LookupList lookups={c.facts.approval} label="The gateway fetched again" />
                  {c.facts.changed.length > 0 ? <ChangedValues changed={c.facts.changed} /> : <p className="text-xs text-body">The looked-up facts were the same as when the call was held.</p>}
                </div>
              )}
              {c.error && <p className="mt-2 text-xs leading-relaxed text-red-700">{c.error}</p>}
              <div className="mt-4 grid grid-cols-1 gap-3 lg:grid-cols-2">
                <div className="min-w-0">
                  <div className="mb-1.5 text-[11px] uppercase tracking-[0.08em] text-muted">Arguments</div>
                  <Json value={c.args} />
                  {c.sent_args != null && (
                    <>
                      <div className="mb-1.5 mt-3 text-[11px] uppercase tracking-[0.08em] text-muted">Sent to the tool after the edit</div>
                      <Json value={c.sent_args} />
                    </>
                  )}
                </div>
                <div className="min-w-0">
                  <div className="mb-1.5 text-[11px] uppercase tracking-[0.08em] text-muted">Result, as stored after redaction</div>
                  {c.result != null ? <Json value={c.result} className="max-h-56 overflow-y-auto" /> : <p className="rounded-xl bg-canvas px-3 py-2.5 text-xs text-muted ring-1 ring-inset ring-line">No result. The call did not reach the tool.</p>}
                </div>
              </div>
            </li>
          );
        })}
      </ol>

      <div className="mt-10">
        <Card title="Audit entries of this run" description="Each entry stores the hash of the one before it. A changed or deleted row breaks every hash after it." icon={Link2} flush>
          <div className="max-h-[420px] overflow-auto">
            <table className="w-full min-w-[640px] text-sm">
              <thead>
                <tr>
                  <th className={`${TH} text-right`}>Seq</th>
                  <th className={TH}>Time</th>
                  <th className={TH}>Entry</th>
                  <th className={TH}>Previous hash</th>
                  <th className={TH}>Hash</th>
                  <th className={TH}>Verified</th>
                </tr>
              </thead>
              <tbody>
                {audit.map((e) => (
                  <tr key={e.seq} className={TR}>
                    <td className={`${TD} text-right font-mono text-xs tabular-nums`}>{e.seq}</td>
                    <td className={`${TD} whitespace-nowrap font-mono text-xs text-muted`}>{clock(e.ts)}</td>
                    <td className={`${TD} font-mono text-xs`}>{e.kind}</td>
                    <td className={`${TD} font-mono text-xs text-muted`}>{shortHash(e.prev_hash)}</td>
                    <td className={`${TD} font-mono text-xs text-muted`}>{shortHash(e.hash)}</td>
                    <td className={TD}>
                      <Badge tone={broken.has(e.seq) ? "red" : "green"}>{broken.has(e.seq) ? "broken" : "ok"}</Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      </div>
    </>
  );
}
