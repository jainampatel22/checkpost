import Link from "next/link";
import type { CallView } from "@/lib/data";
import { clock } from "@/lib/format";
import { Badge, DecisionBadge, StatusBadge, TD, TH, TR, argsLine } from "@/components/ui";

/** Calls across runs, newest first: what was asked, what the policy said, and where the call ended up. */
export default function CallsTable({ calls }: { calls: CallView[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[600px] text-sm">
        <thead>
          <tr>
            <th className={TH}>Run</th>
            <th className={TH}>Tool and arguments</th>
            <th className={TH}>Decision</th>
            <th className={TH}>Outcome</th>
          </tr>
        </thead>
        <tbody>
          {calls.map((c) => (
            <tr key={c.id} className={TR}>
              <td className={`${TD} whitespace-nowrap`}>
                <Link href={`/app/runs/${c.run_id}#step-${c.step}`} className="font-mono text-xs text-teal-700 hover:underline">
                  {c.run_id} #{c.step}
                </Link>
                <div className="mt-0.5 text-[11px] text-muted">
                  {c.agent} · {clock(c.created_at)}
                </div>
              </td>
              <td className={`${TD} max-w-[230px]`}>
                <div className="font-mono text-xs font-medium text-ink">{c.tool}</div>
                <div className="mt-0.5 truncate font-mono text-[11px] text-muted" title={argsLine(c.args)}>
                  {argsLine(c.args)}
                </div>
              </td>
              <td className={TD}>
                <div className="flex flex-wrap items-center gap-1.5">
                  <DecisionBadge decision={c.decision} />
                  {c.mode === "shadow" && <Badge>shadow</Badge>}
                </div>
                <div className="mt-1 font-mono text-[11px] text-muted">
                  {c.reason} · check {c.check_no}
                </div>
              </td>
              <td className={`${TD} whitespace-nowrap`}>
                <StatusBadge status={c.status} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
