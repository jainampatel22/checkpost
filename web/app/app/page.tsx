import Link from "next/link";
import { Ban, CheckCircle2, DatabaseZap, Hand, Link2, ListChecks, PlayCircle, UserCheck, Wallet } from "lucide-react";
import CallsTable from "@/components/app/CallsTable";
import ResetButton from "@/components/app/ResetButton";
import { PageHeader } from "@/components/app/Shell";
import { Badge, Card, EmptyState, Kpi, buttonClass } from "@/components/ui";
import { overview } from "@/lib/data";
import { n, pct, shortHash } from "@/lib/format";
import { ready } from "@/lib/runtime";

export const dynamic = "force-dynamic";

function Meter({ used, max, tone = "teal" }: { used: number; max: number; tone?: "teal" | "amber" | "red" }) {
  const width = max > 0 ? Math.min(100, (used / max) * 100) : 0;
  const color = { teal: "bg-teal", amber: "bg-amber-400", red: "bg-red-500" }[tone];
  return (
    <div className="h-1.5 overflow-hidden rounded-full bg-canvas ring-1 ring-inset ring-line" role="img" aria-label={`${pct(used, max)} used`}>
      <div className={`h-full rounded-full ${color}`} style={{ width: `${width}%` }} />
    </div>
  );
}

export default async function OverviewPage() {
  const rt = await ready();
  const o = overview(rt);
  const c = o.counts;
  return (
    <>
      <PageHeader
        crumb="Overview"
        title="Overview"
        description={`Every tool call the agents made, and what the policy did with it. ${o.runs} runs, ${o.openRuns} still open.${c.shadowWouldStop > 0 ? ` In shadow mode, ${n(c.shadowWouldStop)} more would have been stopped.` : ""}`}
        action={
          <>
            <ResetButton />
            <Link href="/app/try" className={buttonClass("primary")}>
              <PlayCircle className="h-4 w-4" aria-hidden /> Try it
            </Link>
          </>
        }
      />

      <div className="grid grid-cols-2 gap-4 md:grid-cols-3">
        <Kpi label="Calls" value={n(c.calls)} hint={`${n(c.forwarded)} reached a tool`} icon={ListChecks} />
        <Kpi label="Allowed" value={n(c.allowed)} hint={`${pct(c.allowed, c.calls)} of all calls`} icon={CheckCircle2} tone="green" />
        <Kpi label="Held for a person" value={n(c.held)} hint="Approved, rejected, or still waiting" icon={Hand} tone="amber" />
        <Kpi label="Denied" value={n(c.denied)} hint="Never reached a tool in enforce mode" icon={Ban} tone="red" />
        <Kpi
          label="Decided on facts"
          value={n(o.decidedOnFacts)}
          hint={`The run's context or a looked-up record decided. ${n(o.lookups.made)} lookups made, ${n(o.lookups.failed)} failed.`}
          icon={DatabaseZap}
        />
        <Kpi
          label="Waiting for approval"
          value={n(o.pending)}
          hint={
            o.pending > 0 ? (
              <Link href="/app/approvals" className="text-teal-700 hover:underline">
                Open the queue
              </Link>
            ) : (
              "Nothing is waiting"
            )
          }
          icon={UserCheck}
          tone={o.pending > 0 ? "amber" : "neutral"}
        />
      </div>

      <div className="mt-6 grid grid-cols-1 gap-6 xl:grid-cols-3">
        <div className="min-w-0 xl:col-span-2">
          <Card title="Recent decisions" description="Newest first. Arguments are shown as stored, after redaction. Under each decision: the fact that decided it, when one did." icon={ListChecks} flush>
            {o.recent.length === 0 ? <EmptyState icon={ListChecks}>No calls yet. Run a scripted agent on the Try it page, or point an MCP client at checkpost.</EmptyState> : <CallsTable calls={o.recent} />}
          </Card>
        </div>

        <div className="min-w-0 space-y-6">
          <Card title="Spend and budgets" description={o.budgets.some((b) => b.per === "day") ? `Budgets per day count ${o.day} (${o.timezone}).` : "Budgets per run start again with every run."} icon={Wallet}>
            <div className="space-y-5">
              <div>
                <div className="flex items-baseline justify-between gap-2 text-sm">
                  <span className="text-body">Highest spend in one run</span>
                  <span className="font-mono text-xs tabular-nums text-ink">
                    {n(o.spend.highestRun)}
                    {o.spend.cap !== null && <span className="text-muted"> of {n(o.spend.cap)}</span>}
                  </span>
                </div>
                {o.spend.cap !== null && (
                  <div className="mt-2">
                    <Meter used={o.spend.highestRun} max={o.spend.cap} />
                  </div>
                )}
                <p className="mt-1.5 text-xs text-muted">{n(o.spend.total)} spent on forwarded calls across all runs.</p>
              </div>
              {o.budgets.map((b) => (
                <div key={b.name} className="border-t border-line pt-4">
                  <div className="flex items-baseline justify-between gap-2 text-sm">
                    <span className="min-w-0 truncate font-mono text-xs text-ink">{b.name}</span>
                    <span className="whitespace-nowrap font-mono text-xs tabular-nums text-ink">
                      {b.used === null ? <span className="text-muted">up to {n(b.max)} per run</span> : `${n(b.used)} of ${n(b.max)}`}
                    </span>
                  </div>
                  {b.used !== null && (
                    <div className="mt-2">
                      <Meter used={b.used} max={b.max} tone={b.used >= b.max ? "red" : b.used / b.max > 0.8 ? "amber" : "teal"} />
                    </div>
                  )}
                  <p className="mt-1.5 text-xs text-muted">
                    Adds up <span className="font-mono">{b.field}</span> of forwarded <span className="font-mono">{b.tool}</span> calls, per {b.per}.
                  </p>
                </div>
              ))}
              {o.budgets.length === 0 && <p className="text-sm text-body">This policy has no budgets.</p>}
            </div>
          </Card>

          <Card title="Audit log" icon={Link2}>
            <div className="flex items-center gap-2">
              <Badge tone={o.chain.ok ? "green" : "red"}>{o.chain.ok ? "chain intact" : "chain broken"}</Badge>
              <span className="text-sm text-body">{n(o.chain.entries)} entries</span>
            </div>
            <p className="mt-3 text-xs leading-relaxed text-muted">
              Every entry carries the hash of the entry before it. Head <span className="font-mono text-ink">{shortHash(o.chain.head)}</span>
            </p>
            {!o.chain.ok && (
              <ul className="mt-3 space-y-1 text-xs text-red-700">
                {o.chain.problems.slice(0, 5).map((p) => (
                  <li key={`${p.seq}-${p.problem}`}>
                    Entry {p.seq}: {p.problem}
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </>
  );
}
