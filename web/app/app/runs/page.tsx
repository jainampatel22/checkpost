import Link from "next/link";
import { History } from "lucide-react";
import { ContextChips } from "@/components/Facts";
import { PageHeader } from "@/components/app/Shell";
import { Badge, Card, EmptyState, TD, TH, TR } from "@/components/ui";
import { listRuns } from "@/lib/data";
import { clock, n } from "@/lib/format";
import { ready } from "@/lib/runtime";

export const dynamic = "force-dynamic";

export default async function RunsPage() {
  const runs = listRuns(await ready());
  return (
    <>
      <PageHeader crumb="Runs" title="Runs" description="One run is one session of one agent, about one thing: its context says what. Open a run to replay it call by call, with the facts behind each decision." />
      <Card flush>
        {runs.length === 0 ? (
          <EmptyState icon={History}>No runs yet. Run a scripted agent on the Try it page.</EmptyState>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[1040px] text-sm">
              <thead>
                <tr>
                  <th className={TH}>Run</th>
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
              <tbody>
                {runs.map(({ run, label, counts, calls, rules }) => (
                  <tr key={run.id} className={TR}>
                    <td className={TD}>
                      <Link href={`/app/runs/${run.id}`} className="font-mono text-xs text-teal-700 hover:underline">
                        {run.id}
                      </Link>
                      {label && <div className="mt-0.5 max-w-[240px] text-xs text-body">{label}</div>}
                    </td>
                    <td className={`${TD} whitespace-nowrap font-mono text-xs`}>{run.agent}</td>
                    <td className={TD}>
                      <ContextChips context={run.context} empty="none" short />
                    </td>
                    <td className={TD}>
                      <div className="flex flex-wrap gap-1.5">
                        <Badge tone={run.mode === "shadow" ? "neutral" : "accent"}>{run.mode}</Badge>
                        {rules === "v1" && <Badge>version 1 rules</Badge>}
                        {!run.ended_at && <Badge tone="amber">open</Badge>}
                      </div>
                    </td>
                    <td className={`${TD} text-right font-mono text-xs tabular-nums`}>{counts.calls}</td>
                    <td className={`${TD} text-right font-mono text-xs tabular-nums text-emerald-700`}>{counts.allowed}</td>
                    <td className={`${TD} text-right font-mono text-xs tabular-nums text-amber-700`}>{counts.held}</td>
                    <td className={`${TD} text-right font-mono text-xs tabular-nums text-red-700`}>{counts.denied}</td>
                    <td className={`${TD} text-right font-mono text-xs tabular-nums`}>{counts.forwarded}</td>
                    <td className={`${TD} text-right font-mono text-xs tabular-nums`}>{n(calls.reduce((sum, c) => sum + c.facts.decision.length + c.facts.approval.length, 0))}</td>
                    <td className={`${TD} whitespace-nowrap font-mono text-xs text-muted`}>{clock(run.started_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}
