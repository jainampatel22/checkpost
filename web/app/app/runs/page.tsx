import Link from "next/link";
import { ContextChips } from "@/components/Facts";
import { PageHeader } from "@/components/app/PageHeader";
import { EmptyState, LINK, NUM, Panel, TABLE, TD, TH, TR, Tag } from "@/components/ui";
import { listRuns } from "@/lib/data";
import { clock, n } from "@/lib/format";
import { ready } from "@/lib/runtime";

export const dynamic = "force-dynamic";

export default async function RunsPage() {
  const runs = listRuns(await ready());
  return (
    <>
      <PageHeader crumb="Runs" title="Runs" description="One run is one session of one agent, about one thing: its context says what. Open a run to replay it call by call, with the facts behind each decision." />
      <Panel label={`${runs.length} ${runs.length === 1 ? "run" : "runs"}, newest first`} flush>
        {runs.length === 0 ? (
          <EmptyState>No runs yet. Run a scripted agent on the Try it page.</EmptyState>
        ) : (
          <div className="overflow-x-auto">
            <table className={`${TABLE} min-w-[1080px]`}>
              <thead>
                <tr>
                  <th className={TH}>Run</th>
                  <th className={TH}>What it was</th>
                  <th className={TH}>Agent</th>
                  <th className={TH}>Context</th>
                  <th className={TH}>Mode</th>
                  <th className={`${TH} text-right`}>Calls</th>
                  <th className={`${TH} text-right`}>Allowed</th>
                  <th className={`${TH} text-right`}>Held</th>
                  <th className={`${TH} text-right`}>Denied</th>
                  <th className={`${TH} text-right`}>Reached</th>
                  <th className={`${TH} text-right`}>Lookups</th>
                  <th className={TH}>Started</th>
                </tr>
              </thead>
              <tbody className="font-mono text-xs">
                {runs.map(({ run, label, counts, calls, rules }) => (
                  <tr key={run.id} className={TR}>
                    <td className={`${TD} whitespace-nowrap`}>
                      <Link href={`/app/runs/${run.id}`} className={LINK}>
                        {run.id}
                      </Link>
                    </td>
                    <td className={`${TD} max-w-[280px] font-sans text-[13px] text-body`}>{label ?? <span className="font-mono text-xs text-muted">not scripted</span>}</td>
                    <td className={`${TD} whitespace-nowrap text-body`}>{run.agent}</td>
                    <td className={TD}>
                      <ContextChips context={run.context} empty="none" short />
                    </td>
                    <td className={TD}>
                      <div className="flex flex-wrap gap-1.5">
                        <Tag>{run.mode}</Tag>
                        {rules === "v1" && <Tag>version 1 rules</Tag>}
                        {!run.ended_at && <Tag>open</Tag>}
                      </div>
                    </td>
                    <td className={`${TD} ${NUM} text-bright`}>{counts.calls}</td>
                    <td className={`${TD} ${NUM} ${counts.allowed ? "text-allow" : "text-muted"}`}>{counts.allowed}</td>
                    <td className={`${TD} ${NUM} ${counts.held ? "text-hold" : "text-muted"}`}>{counts.held}</td>
                    <td className={`${TD} ${NUM} ${counts.denied ? "text-deny" : "text-muted"}`}>{counts.denied}</td>
                    <td className={`${TD} ${NUM} text-bright`}>{counts.forwarded}</td>
                    <td className={`${TD} ${NUM} text-info`}>{n(calls.reduce((sum, c) => sum + c.facts.decision.length + c.facts.approval.length, 0))}</td>
                    <td className={`${TD} whitespace-nowrap text-muted`}>{clock(run.started_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </>
  );
}
