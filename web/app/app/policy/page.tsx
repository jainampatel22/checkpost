import Link from "next/link";
import type { ReactNode } from "react";
import ExplainBox from "@/components/app/ExplainBox";
import { PageHeader } from "@/components/app/PageHeader";
import { DecisionTag, Label, Note, Panel, Tag } from "@/components/ui";
import { patternMatches } from "@/lib/core";
import { policyNames, policyView } from "@/lib/data";
import { n } from "@/lib/format";
import { ready } from "@/lib/runtime";

export const dynamic = "force-dynamic";

/** One row of a spec sheet: the name of the property on the left, what the file says on the right. */
function Row({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-1 gap-x-6 gap-y-1.5 border-b border-hairline px-4 py-3 last:border-0 md:grid-cols-[150px_minmax(0,1fr)]">
      <Label className="md:pt-0.5">{name}</Label>
      <div className="min-w-0 text-[13px] leading-relaxed text-body">{children}</div>
    </div>
  );
}

function Pick({ href, active, children, right }: { href: string; active: boolean; children: ReactNode; right?: ReactNode }) {
  return (
    <Link
      href={href}
      scroll={false}
      aria-current={active ? "true" : undefined}
      className={`flex items-center justify-between gap-3 border-b border-l-2 border-b-hairline px-3.5 py-2 font-mono text-xs transition-colors last:border-b-0 ${active ? "border-l-hold bg-raised text-bright" : "border-l-transparent text-body hover:bg-raised hover:text-bright"}`}
    >
      <span className="min-w-0 truncate">{children}</span>
      {right}
    </Link>
  );
}

export default async function PolicyPage({ searchParams }: { searchParams: Promise<{ tool?: string; agent?: string }> }) {
  const rt = await ready();
  const p = rt.policy;
  const view = policyView(p);
  const names = policyNames(rt);
  const picked = await searchParams;
  const toolNames = Object.keys(p.tools);
  const usesFacts = view.agents.some((a) => a.context.length > 0) || view.tools.some((t) => t.lookups.length > 0);
  const agent = picked.agent ? view.agents.find((a) => a.name === picked.agent) : undefined;
  const tool = agent ? undefined : (view.tools.find((t) => t.name === picked.tool) ?? view.tools.find((t) => t.lookups.length > 0) ?? view.tools[0]);
  const callers = (name: string) => view.agents.filter((a) => a.tools.some((pattern) => patternMatches(pattern, name))).map((a) => a.name);
  const facts: [string, string][] = [
    ["Customer", `${p.customer} · fictional`],
    ["Policy version", String(p.version)],
    ["Mode", p.mode],
    ["Calls per run", p.limits.max_steps === undefined ? "no cap" : String(p.limits.max_steps)],
    ["Same call repeated", p.limits.max_repeat === undefined ? "no cap" : `${p.limits.max_repeat} times`],
    ["Spend per run", p.limits.max_spend === undefined ? "no cap" : n(p.limits.max_spend)],
    ["A hold waits", `${p.approval.timeout_s} s`],
    ["A lookup waits", `${p.limits.lookup_timeout_s ?? 5} s`],
  ];
  return (
    <>
      <PageHeader
        crumb="Policy"
        title="Policy"
        description={
          <>
            The rules, as written in <span className="font-mono text-xs text-bright">{names.v2}</span>. Every answer in this console comes from this file. No AI model takes part.
            {usesFacts && " A rule can read three things: what the assistant asked for, what the run is about, and facts that are looked up before the answer is given."}
          </>
        }
      />

      {rt.settings.standIn && (
        <Note role="note" tone="hold" className="mb-4">
          This is a stand-in policy written for the demo. The policy of the second live experiment, <span className="font-mono text-xs">config/peepal-cart-v2.yaml</span>, is not in this checkout.
        </Note>
      )}

      <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-sm border border-hairline bg-hairline sm:grid-cols-4 xl:grid-cols-8">
        {facts.map(([k, v]) => (
          <div key={k} className="min-w-0 bg-panel px-4 py-2.5">
            <dt className="label truncate">{k}</dt>
            <dd className="mt-1 break-words font-mono text-[13px] text-bright">{v}</dd>
          </div>
        ))}
      </dl>
      {rt.warnings.length > 0 && (
        <Note tone="hold" className="mt-4">
          <ul className="space-y-1 text-xs">
            {rt.warnings.map((w) => (
              <li key={w.path}>
                Warning at <span className="font-mono text-bright">{w.path}</span>: {w.message}
              </li>
            ))}
          </ul>
        </Note>
      )}

      <div className="mt-4 grid grid-cols-1 items-start gap-4 lg:grid-cols-[300px_minmax(0,1fr)]">
        <div className="min-w-0 space-y-4 lg:sticky lg:top-28">
          <Panel label="Agents" flush>
            {view.agents.map((a) => (
              <Pick key={a.name} href={`/app/policy?agent=${encodeURIComponent(a.name)}`} active={agent?.name === a.name} right={<span className="shrink-0 text-[11px] text-muted">{toolNames.filter((t) => a.tools.some((pattern) => patternMatches(pattern, t))).length} tools</span>}>
                {a.name}
              </Pick>
            ))}
          </Panel>
          <Panel label="Tools" flush>
            {view.tools.map((t) => (
              <Pick
                key={t.name}
                href={`/app/policy?tool=${encodeURIComponent(t.name)}`}
                active={tool?.name === t.name}
                right={
                  <span className="flex shrink-0 items-center gap-2 text-[11px] text-muted">
                    {t.lookups.length > 0 && <span className="text-info">lookup</span>}
                    {t.effect}
                  </span>
                }
              >
                {t.name}
              </Pick>
            ))}
          </Panel>
          <Panel label="Redaction" description="Applied to tool results, to lookup results in the log, and to everything stored. Rules read a lookup result as the tool returned it." flush>
            {p.redact.length === 0 ? (
              <p className="px-4 py-3 text-[13px] text-body">Nothing is redacted.</p>
            ) : (
              <ul className="divide-y divide-hairline">
                {p.redact.map((r) => (
                  <li key={r.name} className="px-4 py-2.5">
                    <div className="font-mono text-xs text-bright">{r.name}</div>
                    <code className="mt-1 block break-all font-mono text-[11px] leading-relaxed text-muted">{r.pattern}</code>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>

        <div className="min-w-0 space-y-4">
          {agent && (
            <Panel label="Agent" title={<span className="font-mono text-base">{agent.name}</span>} description="An agent can only call tools that match one of its patterns. Its runs must carry the context keys listed here, or every call is denied." flush>
              <div data-agent={agent.name}>
                <Row name="Context">
                  {agent.context.length > 0 ? (
                    <>
                      Every run must carry{" "}
                      {agent.context.map((key) => (
                        <code key={key} className="mr-1 rounded-xs border border-info/40 bg-info/12 px-1.5 py-px font-mono text-[11px] text-info">
                          context.{key}
                        </code>
                      ))}
                      set by the program that starts the run, never by the agent. Without it: <DecisionTag decision="deny" /> <span className="font-mono text-xs">no_context</span>.
                    </>
                  ) : (
                    "Its runs need no context."
                  )}
                </Row>
                <Row name="May call">
                  <div className="flex flex-wrap gap-1.5">
                    {toolNames.filter((t) => agent.tools.some((pattern) => patternMatches(pattern, t))).map((t) => (
                      <Link key={t} href={`/app/policy?tool=${encodeURIComponent(t)}`} scroll={false} className="rounded-xs border border-hairline bg-inset px-1.5 py-px font-mono text-xs text-bright hover:border-strong">
                        {t}
                      </Link>
                    ))}
                  </div>
                </Row>
                <Row name="Patterns">
                  <span className="break-words font-mono text-xs text-bright">{agent.tools.join(", ") || "none"}</span>
                </Row>
              </div>
            </Panel>
          )}

          {tool && (
            <Panel
              label="Tool"
              title={<span className="font-mono text-base">{tool.name}</span>}
              description="Lookups are made first. Then every rule of the tool is evaluated. Of the ones that match, deny beats hold beats allow."
              right={
                <span className="flex items-center gap-2">
                  <Tag>{tool.effect}</Tag>
                  {tool.cost > 0 && <span className="font-mono text-xs text-muted">cost {n(tool.cost)} per call</span>}
                </span>
              }
              flush
            >
              <div data-tool={tool.name}>
                <Row name="Effect">
                  <span className="font-mono text-xs text-bright">{tool.effect}</span>. {tool.effect === "irreversible" ? "It cannot be undone, so when no rule matches a person decides." : `When no rule matches, the call is allowed, because it is a ${tool.effect} tool.`}
                </Row>
                <Row name="Who may call it">
                  <span className="font-mono text-xs text-bright">{callers(tool.name).join(", ") || "nobody"}</span>
                </Row>
                <Row name="Lookups">
                  {tool.lookups.length === 0 ? (
                    "None. Its rules read the arguments and the context."
                  ) : (
                    <ul className="space-y-2" data-lookups-defined>
                      {tool.lookups.map((l) => (
                        <li key={l.name}>
                          Before deciding, the gateway {l.words}. Rules read the answer as <span className="font-mono text-xs text-info">lookup.{l.name}</span>. If it fails: <DecisionTag decision="deny" /> <span className="font-mono text-xs">lookup_failed</span>.
                        </li>
                      ))}
                    </ul>
                  )}
                </Row>
                <Row name="Rules">
                  <ul className="space-y-3">
                    {tool.rules.map((rule, i) => (
                      <li key={i} className="grid grid-cols-[52px_minmax(0,1fr)] gap-x-3">
                        <span className="pt-px">
                          <DecisionTag decision={rule.then} />
                        </span>
                        <span className="min-w-0">
                          <span className="block text-bright">
                            when {rule.words}
                            {rule.reason && <span className="text-body">: {rule.reason}</span>}
                          </span>
                          <span className="mt-0.5 block break-words font-mono text-[11px] leading-relaxed text-muted">{rule.text}</span>
                        </span>
                      </li>
                    ))}
                    <li className="grid grid-cols-[52px_minmax(0,1fr)] gap-x-3">
                      <span className="pt-px">
                        <DecisionTag decision={tool.effect === "irreversible" ? "hold" : "allow"} />
                      </span>
                      <span className="min-w-0">
                        {tool.rules.length ? "when no rule matches" : "always"}: {tool.effect === "irreversible" ? "it cannot be undone, so a person decides" : `allowed, because it is a ${tool.effect} tool`}
                      </span>
                    </li>
                  </ul>
                </Row>
                <Row name="Budgets">
                  {p.budgets.filter((b) => b.tool === tool.name).length === 0 ? (
                    "No budget names this tool."
                  ) : (
                    <ul className="space-y-1.5">
                      {p.budgets.filter((b) => b.tool === tool.name).map((b) => (
                        <li key={b.name}>
                          <span className="font-mono text-xs text-bright">{b.name}</span>: <span className="font-mono text-xs">{b.field}</span> may add up to {n(b.max)} per {b.per}. Added up over forwarded calls only.
                        </li>
                      ))}
                    </ul>
                  )}
                </Row>
              </div>
            </Panel>
          )}

          <Panel
            id="explain"
            label="Explain a call"
            description="The same dry run as `checkpost explain --context ... --lookup ...`: the call is checked as the first call of a new run, with the context and the lookup answers you give it."
          >
            <ExplainBox agents={view.agents} tools={view.tools} canFetch={rt.settings.demo} />
          </Panel>
        </div>
      </div>
    </>
  );
}
