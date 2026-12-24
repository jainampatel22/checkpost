import Link from "next/link";
import { notFound } from "next/navigation";
import { ChangedValues, ContextChips, LookupList, ReadValues } from "@/components/Facts";
import { PageHeader } from "@/components/app/PageHeader";
import { DecisionTag, HazardStripe, Json, KpiRail, Label, Note, NUM, Panel, StatusTag, TABLE, TD, TH, TR, Tag, Timeline, TimelineItem, buttonClass, decisionTone } from "@/components/ui";
import { CHECKS } from "@/lib/checks";
import { runDetail } from "@/lib/data";
import { clock, n, shortHash } from "@/lib/format";
import { INSTANCE, ready } from "@/lib/runtime";

export const dynamic = "force-dynamic";

export default async function RunPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const rt = await ready();
  const detail = runDetail(rt, id);
  if (!detail) notFound();
  const { run, label, calls, counts, spend, audit, chain, rules, policyVersion, contextNeeded, events } = detail;
  const lookupsMade = calls.reduce((sum, c) => sum + c.facts.decision.length + c.facts.approval.length, 0);
  const broken = new Set(chain.problems.map((p) => p.seq));
  return (
    <>
      {/* which server process rendered this page: scripts/probe-hosted.ts counts them */}
      <span hidden data-instance={INSTANCE.id} />
      <PageHeader
        crumb="Runs"
        title={label ?? "Run"}
        description={
          <span className="font-mono text-xs">
            <span className="text-bright">{run.id}</span> · {run.agent} · {run.mode} mode · started {clock(run.started_at)}
            {run.ended_at ? ` · ended ${clock(run.ended_at)}` : " · still open"}
            {label && " · scripted agent"}
            {rules && ` · version ${rules === "v1" ? 1 : 2} rules`}
          </span>
        }
        action={
          <Link href="/app/runs" className={buttonClass("secondary")}>
            All runs
          </Link>
        }
      />

      <div className="rounded-sm border border-hairline bg-panel px-4 py-3" data-run-context>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <Label>What this run is about</Label>
          <ContextChips context={run.context} needed={contextNeeded} empty="No context was given when this run started." />
        </div>
        <p className="mt-2 max-w-5xl text-xs leading-relaxed text-muted">
          Context is set by the program that starts the run, for example the helpdesk that opened the ticket. It is fixed for the run. The agent cannot read it or change it.{" "}
          {policyVersion < 2
            ? "This run was decided by a version 1 policy, whose rules read only the arguments of each call, so nothing below used it."
            : `The gateway made ${lookupsMade} ${lookupsMade === 1 ? "lookup" : "lookups"} of its own in this run. They are not steps of the agent, and the agent never saw the answers.`}
        </p>
      </div>

      <div className="mt-4">
        <KpiRail
          columns="grid-cols-2 md:grid-cols-3 xl:grid-cols-6"
          cells={[
            { label: "Calls", value: counts.calls, hint: `${counts.forwarded} reached a tool` },
            { label: "Allowed", value: counts.allowed, hint: "by a rule or by default", tone: "allow" },
            { label: "Held", value: counts.held, hint: "waited for a person", tone: "hold" },
            { label: "Denied", value: counts.denied, hint: run.mode === "shadow" ? "would be, in enforce mode" : "never reached a tool", tone: "deny" },
            { label: "Lookups", value: lookupsMade, hint: "made by the gateway itself", tone: "info" },
            { label: "Spend", value: n(spend), hint: "on forwarded calls" },
          ]}
        />
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-sm border border-hairline bg-panel px-4 py-2.5 font-mono text-xs text-body">
        <Label>Audit hash chain</Label>
        <Tag>{chain.ok ? "intact" : "broken"}</Tag>
        <span>
          {n(chain.entries)} entries in the log, {audit.length} from this run
        </span>
        <span className="text-muted">head {shortHash(chain.head)}</span>
        {!chain.ok && <span className="basis-full text-bright">Entries {chain.problems.map((p) => p.seq).join(", ")} do not verify. Run `checkpost verify` for the details.</span>}
      </div>

      <Label className="mb-1 mt-8">Replay, call by call</Label>
      <Timeline>
        {calls.map((c) => {
          const check = CHECKS.find((k) => k.n === c.check_no);
          const meanwhile = events.filter((e) => c.decision === "hold" && e.ts >= c.created_at && (!c.finished_at || e.ts <= c.finished_at));
          return (
            <TimelineItem key={c.id} id={`step-${c.step}`} n={c.step} tone={decisionTone(c.decision)} className="pb-3">
              <div className="flex overflow-hidden rounded-sm border border-hairline bg-panel">
                {c.decision === "hold" && <HazardStripe className="w-1.5 self-stretch" />}
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 border-b border-hairline px-4 py-2.5">
                    <span className="font-mono text-sm font-medium text-bright">{c.tool}</span>
                    <DecisionTag decision={c.decision} />
                    <StatusTag status={c.status} />
                    {run.mode === "shadow" && c.decision !== "allow" && <Tag>shadow: forwarded anyway</Tag>}
                    <span className="ml-auto font-mono text-[11px] text-muted">{clock(c.created_at)}</span>
                  </div>
                  <div className="space-y-2.5 px-4 py-3">
                    <p className="text-[15px] leading-snug text-bright" data-call-sentence>
                      {c.detail}
                    </p>
                    <p className="text-xs leading-relaxed text-muted">
                      Decided by check {c.check_no} of 16{check ? `: ${check.label.toLowerCase()}` : ""} · <span className="font-mono text-[11px]">{c.reason}</span>
                      {c.facts.ruleText && (
                        <>
                          {" "}
                          · rule {c.rule!.index + 1}: <span className="font-mono text-body">{c.facts.ruleText}</span>
                        </>
                      )}
                    </p>
                    {(c.facts.decision.length > 0 || c.facts.read.length > 0) && (
                      <div className="space-y-2" data-call-facts>
                        <LookupList lookups={c.facts.decision} label="gateway fetched" />
                        {c.facts.rule && (
                          <p className="text-xs leading-relaxed text-body">
                            <span className="text-muted">The rule that decided reads:</span> {c.facts.rule}
                          </p>
                        )}
                        <ReadValues read={c.facts.read} />
                      </div>
                    )}
                    {meanwhile.map((e) => (
                      <Note key={e.ts} className="text-xs text-bright" data-event="">
                        <span className="text-muted">Meanwhile, in the shop ({clock(e.ts)}):</span> {e.what}
                      </Note>
                    ))}
                    {c.approval && (
                      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-body">
                        <span>
                          Approval <span className="font-mono text-muted">{c.approval.id}</span>
                        </span>
                        <StatusTag status={c.approval.status} />
                        <span>
                          {c.approval.decided_by && `by ${c.approval.decided_by}`}
                          {c.approval.note && `, note: "${c.approval.note}"`}
                        </span>
                      </p>
                    )}
                    {c.facts.approval.length > 0 && (
                      <div className="space-y-2" data-approval-facts>
                        <Label>Checked again when the person approved</Label>
                        <LookupList lookups={c.facts.approval} label="gateway fetched again" />
                        {c.facts.changed.length > 0 ? <ChangedValues changed={c.facts.changed} /> : <p className="text-xs text-body">The looked-up facts were the same as when the call was held.</p>}
                      </div>
                    )}
                    {c.error && (
                      <Note tone="deny" className="text-xs text-bright">
                        {c.error}
                      </Note>
                    )}
                  </div>
                  <div className="grid grid-cols-1 gap-px border-t border-hairline bg-hairline lg:grid-cols-2">
                    <div className="min-w-0 bg-panel px-4 py-3">
                      <Label className="mb-2">Arguments</Label>
                      <Json value={c.args} />
                      {c.sent_args != null && (
                        <>
                          <Label className="mb-2 mt-3">Sent to the tool after the edit</Label>
                          <Json value={c.sent_args} />
                        </>
                      )}
                    </div>
                    <div className="min-w-0 bg-panel px-4 py-3">
                      <Label className="mb-2">Result, as stored after redaction</Label>
                      {c.result != null ? <Json value={c.result} className="max-h-56 overflow-y-auto" /> : <p className="rounded-xs border border-hairline bg-inset px-3 py-2.5 font-mono text-xs text-muted">No result. The call did not reach the tool.</p>}
                    </div>
                  </div>
                </div>
              </div>
            </TimelineItem>
          );
        })}
      </Timeline>

      <Panel label="Audit entries of this run" description="Each entry stores the hash of the one before it. A changed or deleted row breaks every hash after it." flush className="mt-6">
        <div className="max-h-[420px] overflow-auto">
          <table className={`${TABLE} min-w-[640px]`}>
            <thead>
              <tr>
                <th className={`${TH} w-16 text-right`}>Seq</th>
                <th className={TH}>Time</th>
                <th className={TH}>Entry</th>
                <th className={TH}>Previous hash</th>
                <th className={TH}>Hash</th>
                <th className={TH}>Verified</th>
              </tr>
            </thead>
            <tbody className="font-mono text-xs">
              {audit.map((e) => (
                <tr key={e.seq} className={TR}>
                  <td className={`${TD} ${NUM} text-muted`}>{e.seq}</td>
                  <td className={`${TD} whitespace-nowrap text-muted`}>{clock(e.ts)}</td>
                  <td className={`${TD} text-bright`}>{e.kind}</td>
                  <td className={`${TD} text-muted`}>{shortHash(e.prev_hash)}</td>
                  <td className={`${TD} text-body`}>{shortHash(e.hash)}</td>
                  <td className={TD}>
                    <Tag>{broken.has(e.seq) ? "broken" : "ok"}</Tag>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
    </>
  );
}
