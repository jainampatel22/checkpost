import Link from "next/link";
import type { CallView } from "@/lib/data";
import { factValue } from "@/components/Facts";
import { clock } from "@/lib/format";
import { DecisionTag, LINK, StatusTag, TABLE, TD, TH, TR, Tag, argsLine } from "@/components/ui";

/** Calls across runs, newest first: what was asked, what the policy said, and where the call ended up. */
export default function CallsTable({ calls }: { calls: CallView[] }) {
  return (
    <div className="max-h-[720px] overflow-auto">
      <table className={`${TABLE} min-w-[920px] table-fixed`}>
        <colgroup>
          <col className="w-[136px]" />
          <col />
          <col className="w-[290px]" />
          <col className="w-[190px]" />
          <col className="w-[176px]" />
        </colgroup>
        <thead>
          <tr>
            <th className={TH}>Run</th>
            <th className={TH}>Tool and arguments</th>
            <th className={TH}>Decision</th>
            <th className={TH}>Fact that decided</th>
            <th className={TH}>Outcome</th>
          </tr>
        </thead>
        <tbody className="font-mono text-xs">
          {calls.map((c) => {
            const fact = c.facts.read[0];
            return (
              <tr key={c.id} className={TR}>
                <td className={`${TD} whitespace-nowrap`}>
                  <Link href={`/app/runs/${c.run_id}#step-${c.step}`} className={LINK}>
                    {c.run_id}
                  </Link>
                  <span className="text-muted"> #{c.step}</span>
                  <span className="block text-[11px] text-muted">{clock(c.created_at)}</span>
                </td>
                <td className={TD}>
                  <span className="font-medium text-bright">{c.tool}</span>
                  <span className="block truncate text-[11px] text-muted" title={argsLine(c.args)}>
                    {argsLine(c.args)}
                  </span>
                </td>
                <td className={TD}>
                  <span className="flex items-center gap-1.5">
                    <DecisionTag decision={c.decision} />
                    {c.mode === "shadow" && <Tag>shadow</Tag>}
                  </span>
                  <span className="mt-1 line-clamp-2 font-sans text-[13px] leading-snug text-bright" title={c.detail}>
                    {c.detail}
                  </span>
                  <span className="mt-0.5 block truncate text-[11px] text-muted" title={`check ${c.check_no} of 16: ${c.reason}`}>
                    check {c.check_no} · {c.reason}
                  </span>
                </td>
                <td className={`${TD} text-info`} title={c.facts.read.map((r) => `${r.path} = ${r.found ? factValue(r.value) : "missing"}`).join(", ")}>
                  {fact ? (
                    <>
                      <span className="block truncate">{fact.path.replace(/^lookup\.|^context\./, "")}</span>
                      <span className="block truncate text-[11px] text-bright">= {fact.found ? factValue(fact.value) : "missing"}</span>
                    </>
                  ) : (
                    <span className="text-muted">none</span>
                  )}
                </td>
                <td className={TD}>
                  <StatusTag status={c.status} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
