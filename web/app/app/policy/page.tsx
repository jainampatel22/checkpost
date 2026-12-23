import { Database, FileCog, Search, ShieldCheck, Users, Wallet } from "lucide-react";
import ExplainBox from "@/components/app/ExplainBox";
import { PageHeader } from "@/components/app/Shell";
import { Badge, Card, DecisionBadge, type Tone } from "@/components/ui";
import { patternMatches } from "@/lib/core";
import { policyNames, policyView } from "@/lib/data";
import { n } from "@/lib/format";
import { ready } from "@/lib/runtime";

export const dynamic = "force-dynamic";

const EFFECT: Record<string, Tone> = { read: "neutral", write: "accent", irreversible: "red" };

export default async function PolicyPage() {
  const rt = await ready();
  const p = rt.policy;
  const view = policyView(p);
  const names = policyNames(rt);
  const toolNames = Object.keys(p.tools);
  const usesFacts = view.agents.some((a) => a.context.length > 0) || view.tools.some((t) => t.lookups.length > 0);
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
            The file the gateway loaded: <span className="font-mono text-xs text-ink">{names.v2}</span>. Every decision on this dashboard comes from it. No model is involved.
            {usesFacts && " Its rules read three things: the arguments of the call, what the run is about, and facts the gateway fetches before it decides."}
          </>
        }
      />

      {rt.settings.standIn && (
        <p role="note" className="mb-4 rounded-xl bg-amber-50 px-4 py-3 text-sm leading-relaxed text-amber-900 ring-1 ring-inset ring-amber-100">
          This is a stand-in policy written for the demo. The policy of the second live experiment, <span className="font-mono text-xs">config/peepal-cart-v2.yaml</span>, is not in this checkout.
        </p>
      )}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {facts.map(([k, v]) => (
          <div key={k} className="min-w-0 rounded-xl border border-line bg-white px-4 py-3 shadow-soft">
            <div className="truncate text-xs text-muted">{k}</div>
            <div className="mt-1 break-words font-mono text-sm text-ink">
              {v}
            </div>
          </div>
        ))}
      </div>
      {rt.warnings.length > 0 && (
        <ul className="mt-4 space-y-1 rounded-xl bg-amber-50 px-4 py-3 text-xs text-amber-800 ring-1 ring-inset ring-amber-100">
          {rt.warnings.map((w) => (
            <li key={w.path}>
              Warning at <span className="font-mono">{w.path}</span>: {w.message}
            </li>
          ))}
        </ul>
      )}

      <div className="mt-6">
        <Card
          id="explain"
          title="Explain a call"
          description="The same dry run as `checkpost explain --context ... --lookup ...`: the call is checked as the first call of a new run, with the context and the lookup answers you give it."
          icon={Search}
        >
          <ExplainBox agents={view.agents} tools={view.tools} canFetch={rt.settings.demo} />
        </Card>
      </div>

      <div className="mt-6 grid grid-cols-1 gap-6 xl:grid-cols-3">
        <div className="min-w-0 space-y-6">
          <Card title="Agents" description="An agent can only call tools that match one of its patterns. Its runs must carry the context keys listed here, or every call is denied." icon={Users}>
            <div className="space-y-5">
              {view.agents.map((agent) => (
                <div key={agent.name} data-agent={agent.name}>
                  <div className="font-mono text-sm font-medium">{agent.name}</div>
                  <p className="mt-2 text-xs leading-relaxed text-body">
                    {agent.context.length > 0 ? (
                      <>
                        Every run must carry{" "}
                        {agent.context.map((key) => (
                          <code key={key} className="mr-1 rounded-md bg-teal-50 px-1.5 py-0.5 font-mono text-[11px] text-teal-800 ring-1 ring-inset ring-teal-100">
                            context.{key}
                          </code>
                        ))}
                        set by the program that starts the run, never by the agent. Without it: deny, <span className="font-mono">no_context</span>.
                      </>
                    ) : (
                      "Its runs need no context."
                    )}
                  </p>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {toolNames.filter((t) => agent.tools.some((pattern) => patternMatches(pattern, t))).map((t) => (
                      <code key={t} className="rounded-md bg-canvas px-2 py-1 font-mono text-xs ring-1 ring-inset ring-line">
                        {t}
                      </code>
                    ))}
                  </div>
                  <p className="mt-2 break-words text-xs text-muted">
                    Patterns: <span className="font-mono">{agent.tools.join(", ") || "none"}</span>
                  </p>
                </div>
              ))}
            </div>
          </Card>

          <Card title="Budgets" description="Added up over forwarded calls only. A budget field is always an argument of the call." icon={Wallet}>
            {p.budgets.length === 0 ? (
              <p className="text-sm text-body">No budgets.</p>
            ) : (
              <ul className="space-y-3 text-sm">
                {p.budgets.map((b) => (
                  <li key={b.name}>
                    <span className="font-mono text-xs font-medium">{b.name}</span>
                    <p className="mt-0.5 text-xs text-body">
                      <span className="font-mono">{b.field}</span> of <span className="font-mono">{b.tool}</span> may add up to {n(b.max)} per {b.per}.
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card title="Redaction" description="Applied to tool results, to lookup results in the log, and to everything stored. Rules read a lookup result as the tool returned it." icon={ShieldCheck}>
            {p.redact.length === 0 ? (
              <p className="text-sm text-body">Nothing is redacted.</p>
            ) : (
              <ul className="space-y-3">
                {p.redact.map((r) => (
                  <li key={r.name}>
                    <Badge tone="accent">{r.name}</Badge>
                    <code className="mt-1.5 block break-all rounded-md bg-canvas px-2 py-1.5 font-mono text-[11px] text-body ring-1 ring-inset ring-line">{r.pattern}</code>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>

        <div className="min-w-0 xl:col-span-2">
          <Card title="Tools, lookups and rules" description="Lookups are made first. Then every rule of the tool is evaluated. Of the ones that match, deny beats hold beats allow." icon={FileCog} flush>
            <ul className="divide-y divide-line">
              {view.tools.map((tool) => (
                <li key={tool.name} className="px-5 py-4" data-tool={tool.name}>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm font-medium">{tool.name}</span>
                    <Badge tone={EFFECT[tool.effect]}>{tool.effect}</Badge>
                    {tool.cost > 0 && <span className="font-mono text-xs text-muted">cost {n(tool.cost)} per call</span>}
                  </div>
                  {tool.lookups.length > 0 && (
                    <ul className="mt-3 space-y-1.5" data-lookups-defined>
                      {tool.lookups.map((l) => (
                        <li key={l.name} className="flex items-start gap-2 rounded-xl bg-teal-50/50 px-3 py-2 text-xs leading-relaxed text-ink ring-1 ring-inset ring-teal-100">
                          <Database className="mt-0.5 h-3.5 w-3.5 shrink-0 text-teal-700" aria-hidden />
                          <span className="min-w-0">
                            Before deciding, the gateway {l.words}. Rules read the answer as <span className="font-mono">lookup.{l.name}</span>. If it fails: deny, <span className="font-mono">lookup_failed</span>.
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                  <ul className="mt-3 space-y-2.5">
                    {tool.rules.map((rule, i) => (
                      <li key={i} className="flex items-start gap-3 text-xs">
                        <span className="w-12 shrink-0">
                          <DecisionBadge decision={rule.then} />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block leading-5 text-ink">
                            when {rule.words}
                            {rule.reason && <span className="text-body">: {rule.reason}</span>}
                          </span>
                          <span className="mt-0.5 block break-words font-mono text-[11px] leading-4 text-muted">{rule.text}</span>
                        </span>
                      </li>
                    ))}
                    <li className="flex items-start gap-3 text-xs">
                      <span className="w-12 shrink-0">
                        <DecisionBadge decision={tool.effect === "irreversible" ? "hold" : "allow"} />
                      </span>
                      <span className="min-w-0 flex-1 leading-5 text-body">
                        {tool.rules.length ? "when no rule matches" : "always"}: {tool.effect === "irreversible" ? "it cannot be undone, so a person decides" : `allowed, because it is a ${tool.effect} tool`}
                      </span>
                    </li>
                  </ul>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      </div>
    </>
  );
}
