import { FileCog, Search, ShieldCheck, Users, Wallet } from "lucide-react";
import ExplainBox from "@/components/app/ExplainBox";
import { PageHeader } from "@/components/app/Shell";
import { Badge, Card, DecisionBadge, type Tone } from "@/components/ui";
import { patternMatches } from "@/lib/core";
import { whenText } from "@/lib/data";
import { n } from "@/lib/format";
import { ready } from "@/lib/runtime";
import path from "node:path";

export const dynamic = "force-dynamic";

const EFFECT: Record<string, Tone> = { read: "neutral", write: "accent", irreversible: "red" };

export default async function PolicyPage() {
  const rt = await ready();
  const p = rt.policy;
  const toolNames = Object.keys(p.tools);
  const facts: [string, string][] = [
    ["Customer", p.customer],
    ["Mode", p.mode],
    ["Calls per run", p.limits.max_steps === undefined ? "no cap" : String(p.limits.max_steps)],
    ["Same call repeated", p.limits.max_repeat === undefined ? "no cap" : `${p.limits.max_repeat} times`],
    ["Spend per run", p.limits.max_spend === undefined ? "no cap" : n(p.limits.max_spend)],
    ["A hold waits", `${p.approval.timeout_s} s`],
    ["Day turns over in", p.timezone],
  ];
  return (
    <>
      <PageHeader
        crumb="Policy"
        title="Policy"
        description={
          <>
            The file the gateway loaded: <span className="font-mono text-xs text-ink">config/{path.basename(rt.settings.policyPath)}</span>. Every decision on this dashboard comes from it. No model is involved.
          </>
        }
      />

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-7">
        {facts.map(([k, v]) => (
          <div key={k} className="min-w-0 rounded-xl border border-line bg-white px-4 py-3 shadow-soft">
            <div className="truncate text-xs text-muted">{k}</div>
            <div className="mt-1 truncate font-mono text-sm text-ink">{v}</div>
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
        <Card id="explain" title="Explain a call" description="The same dry run as `checkpost explain`: the call is checked as the first call of a new run." icon={Search}>
          <ExplainBox agents={Object.keys(p.agents)} tools={toolNames} />
        </Card>
      </div>

      <div className="mt-6 grid grid-cols-1 gap-6 xl:grid-cols-3">
        <div className="space-y-6">
          <Card title="Agents" description="An agent can only call tools that match one of its patterns." icon={Users}>
            <div className="space-y-5">
              {Object.entries(p.agents).map(([name, agent]) => (
                <div key={name}>
                  <div className="font-mono text-sm font-medium">{name}</div>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {toolNames.filter((t) => agent.tools.some((pattern) => patternMatches(pattern, t))).map((t) => (
                      <code key={t} className="rounded-md bg-canvas px-2 py-1 font-mono text-xs ring-1 ring-inset ring-line">
                        {t}
                      </code>
                    ))}
                  </div>
                  <p className="mt-2 text-xs text-muted">
                    Patterns: <span className="font-mono">{agent.tools.join(", ") || "none"}</span>
                  </p>
                </div>
              ))}
            </div>
          </Card>

          <Card title="Budgets" description="Added up over forwarded calls only." icon={Wallet}>
            {p.budgets.length === 0 ? (
              <p className="text-sm text-body">No budgets.</p>
            ) : (
              <ul className="space-y-3 text-sm">
                {p.budgets.map((b) => (
                  <li key={b.name}>
                    <span className="font-mono text-xs font-medium">{b.name}</span>
                    <p className="mt-0.5 text-xs text-body">
                      <span className="font-mono">{b.tool}.{b.field}</span> may add up to {n(b.max)} per {b.per}.
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card title="Redaction" description="Applied to tool results and to everything stored." icon={ShieldCheck}>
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

        <div className="xl:col-span-2">
          <Card title="Tools and rules" description="Every rule of a tool is evaluated. Of the ones that match, deny beats hold beats allow." icon={FileCog} flush>
            <ul className="divide-y divide-line">
              {Object.entries(p.tools).map(([name, tool]) => (
                <li key={name} className="px-5 py-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm font-medium">{name}</span>
                    <Badge tone={EFFECT[tool.effect]}>{tool.effect}</Badge>
                    {tool.cost > 0 && <span className="font-mono text-xs text-muted">cost {n(tool.cost)} per call</span>}
                  </div>
                  <ul className="mt-3 space-y-2">
                    {tool.rules.map((rule, i) => (
                      <li key={i} className="flex flex-wrap items-start gap-x-3 gap-y-1 text-xs">
                        <DecisionBadge decision={rule.then} />
                        <span className="min-w-0 flex-1 basis-56 break-words font-mono leading-5 text-ink">
                          when {whenText(rule.when)}
                        </span>
                        {rule.reason && <span className="basis-full text-body sm:basis-auto sm:max-w-[42%]">{rule.reason}</span>}
                      </li>
                    ))}
                    <li className="flex flex-wrap items-start gap-x-3 gap-y-1 text-xs">
                      <DecisionBadge decision={tool.effect === "irreversible" ? "hold" : "allow"} />
                      <span className="min-w-0 flex-1 text-body">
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
