import Link from "next/link";
import CallsTable from "@/components/app/CallsTable";
import { PageHeader } from "@/components/app/PageHeader";
import { EmptyState, KpiRail, LINK, Label, Meter, Panel, Tag, buttonClass } from "@/components/ui";
import { overview } from "@/lib/data";
import { n, pct, shortHash } from "@/lib/format";
import { ready } from "@/lib/runtime";

export const dynamic = "force-dynamic";

export default async function OverviewPage() {
  const rt = await ready();
  const o = overview(rt);
  const c = o.counts;
  return (
    <>
      <PageHeader
        crumb="Overview"
        title="Overview"
        description={`Everything the assistants tried to do, and what the rules answered. ${o.runs} runs, ${o.openRuns} still open.${c.shadowWouldStop > 0 ? ` In shadow mode, ${n(c.shadowWouldStop)} more would have been stopped.` : ""}`}
        action={
          <Link href="/app/try" className={buttonClass("primary")}>
            Try it
          </Link>
        }
      />

      <KpiRail
        cells={[
          { label: "Calls", value: n(c.calls), hint: `${n(c.forwarded)} reached a tool` },
          { label: "Allowed", value: n(c.allowed), hint: `${pct(c.allowed, c.calls)} of all calls`, tone: "allow" },
          { label: "Held for a person", value: n(c.held), hint: "Approved, rejected, or still waiting", tone: "hold" },
          { label: "Denied", value: n(c.denied), hint: "Never reached a tool in enforce mode", tone: "deny" },
          { label: "Decided on facts", value: n(o.decidedOnFacts), hint: `The run's context or a looked-up record decided. ${n(o.lookups.made)} lookups made, ${n(o.lookups.failed)} failed.`, tone: "info" },
          {
            label: "Waiting for approval",
            value: n(o.pending),
            tone: o.pending > 0 ? "hold" : "neutral",
            hint:
              o.pending > 0 ? (
                <Link href="/app/approvals" className={LINK}>
                  Open the queue
                </Link>
              ) : (
                "Nothing is waiting"
              ),
          },
        ]}
      />

      <div className="mt-4 grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
        <Panel label="Recent decisions" description="Newest first. Each row leads with the answer in a sentence. The fact column is the value that decided it, when one did. Arguments are shown as stored, with private data removed." flush>
          {o.recent.length === 0 ? <EmptyState>No calls yet. Run a scripted agent on the Try it page, or point an MCP client at checkpost.</EmptyState> : <CallsTable calls={o.recent} />}
        </Panel>

        <div className="min-w-0 space-y-4">
          <Panel label="Spend and budgets" description={o.budgets.some((b) => b.per === "day") ? `Budgets per day count ${o.day} (${o.timezone}).` : "Budgets per run start again with every run."} flush>
            <div className="divide-y divide-hairline">
              <div className="px-4 py-3">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-[13px] text-body">Highest spend in one run</span>
                  <span className="font-mono text-xs text-bright">
                    {n(o.spend.highestRun)}
                    {o.spend.cap !== null && <span className="text-muted"> of {n(o.spend.cap)}</span>}
                  </span>
                </div>
                {o.spend.cap !== null && (
                  <div className="mt-2">
                    <Meter used={o.spend.highestRun} max={o.spend.cap} label={`${pct(o.spend.highestRun, o.spend.cap)} used`} full={o.spend.highestRun >= o.spend.cap} />
                  </div>
                )}
                <p className="mt-1.5 text-xs text-muted">{n(o.spend.total)} spent on forwarded calls across all runs.</p>
              </div>
              {o.budgets.map((b) => (
                <div key={b.name} className="px-4 py-3">
                  <div className="flex items-baseline justify-between gap-2 font-mono text-xs">
                    <span className="min-w-0 truncate text-bright">{b.name}</span>
                    <span className="whitespace-nowrap text-bright">{b.used === null ? <span className="text-muted">up to {n(b.max)} per run</span> : `${n(b.used)} of ${n(b.max)}`}</span>
                  </div>
                  {b.used !== null && (
                    <div className="mt-2">
                      <Meter used={b.used} max={b.max} label={`${pct(b.used, b.max)} used`} full={b.used >= b.max} />
                    </div>
                  )}
                  <p className="mt-1.5 text-xs leading-relaxed text-muted">
                    Adds up <span className="font-mono text-body">{b.field}</span> of forwarded <span className="font-mono text-body">{b.tool}</span> calls, per {b.per}.
                  </p>
                </div>
              ))}
              {o.budgets.length === 0 && <p className="px-4 py-3 text-[13px] text-body">This policy has no budgets.</p>}
            </div>
          </Panel>

          <Panel label="Audit chain" right={<Tag>{o.chain.ok ? "chain intact" : "chain broken"}</Tag>}>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
              <div>
                <Label>Entries</Label>
                <dd className="mt-1 font-mono text-sm text-bright">{n(o.chain.entries)}</dd>
              </div>
              <div className="min-w-0">
                <Label>Head</Label>
                <dd className="mt-1 truncate font-mono text-sm text-bright">{shortHash(o.chain.head)}</dd>
              </div>
            </dl>
            <p className="mt-3 text-xs leading-relaxed text-muted">Every entry carries the hash of the entry before it. A changed or deleted row breaks the chain.</p>
            {!o.chain.ok && (
              <ul className="mt-3 space-y-1 font-mono text-xs text-bright">
                {o.chain.problems.slice(0, 5).map((p) => (
                  <li key={`${p.seq}-${p.problem}`}>
                    Entry {p.seq}: {p.problem}
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
      </div>
    </>
  );
}
