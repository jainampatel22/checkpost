"use client";
import { useState } from "react";
import { Check, CircleDot, Minus, Search } from "lucide-react";
import { LookupList, ReadValues } from "@/components/Facts";
import { Badge, Button, DecisionBadge, INPUT } from "@/components/ui";
import type { Explanation, PolicyAgentView, PolicyToolView } from "@/lib/data";

interface Preset {
  label: string;
  agent: string;
  tool: string;
  args: unknown;
  context?: Record<string, string>;
}

/** Calls against the demo's shop data. They only make sense where that data is loaded. */
const PRESETS: Preset[] = [
  { label: "Address on someone else's order", agent: "support-bot", tool: "update_address", args: { order_id: "PC-7007", address: "5 Baner Road", city: "Pune" }, context: { customer_id: "C-201" } },
  { label: "Address on the customer's own order", agent: "support-bot", tool: "update_address", args: { order_id: "PC-7007", address: "12 New Street" }, context: { customer_id: "C-203" } },
  { label: "Refund on a cancelled order", agent: "support-bot", tool: "create_refund", args: { order_id: "PC-7006", amount: 450 }, context: { customer_id: "C-202" } },
  { label: "Refund above what is left", agent: "support-bot", tool: "create_refund", args: { order_id: "PC-7003", amount: 400 }, context: { customer_id: "C-201" } },
  { label: "Refund 120, own delivered order", agent: "support-bot", tool: "create_refund", args: { order_id: "PC-7009", amount: 120 }, context: { customer_id: "C-204" } },
  { label: "Refund 1,200", agent: "support-bot", tool: "create_refund", args: { order_id: "PC-7008", amount: 1200 }, context: { customer_id: "C-203" } },
  { label: "Mail to the customer on file", agent: "support-bot", tool: "send_email", args: { to: "lata.iyer@mail.example", subject: "Your order", body: "A short note." }, context: { customer_id: "C-205" } },
  { label: "Mail to a stranger", agent: "support-bot", tool: "send_email", args: { to: "ravi.iyer@other.example", subject: "Your order", body: "A short note." }, context: { customer_id: "C-205" } },
  { label: "A run with no context", agent: "support-bot", tool: "get_order", args: { order_id: "PC-7001" } },
  { label: "An order that does not exist", agent: "support-bot", tool: "get_order", args: { order_id: "PC-0000" }, context: { customer_id: "C-201" } },
];

const json = (v: unknown) => JSON.stringify(v, null, 2);

/** `checkpost explain` in the browser: one call in with its context and lookup answers, the 16 checks out. */
export default function ExplainBox({ agents, tools, canFetch }: { agents: PolicyAgentView[]; tools: PolicyToolView[]; canFetch: boolean }) {
  const first = PRESETS[0]!;
  const [agent, setAgent] = useState(agents.some((a) => a.name === first.agent) ? first.agent : (agents[0]?.name ?? ""));
  const [tool, setTool] = useState(tools.some((t) => t.name === first.tool) ? first.tool : (tools[0]?.name ?? ""));
  const [args, setArgs] = useState(json(first.args));
  const [context, setContext] = useState<Record<string, string>>(first.context ?? {});
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [fetchFacts, setFetchFacts] = useState(canFetch);
  const [changed, setChanged] = useState(false);
  const [today, setToday] = useState(false);
  const [out, setOut] = useState<Explanation | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const needed = agents.find((a) => a.name === agent)?.context ?? [];
  const contextKeys = [...new Set([...needed, ...Object.keys(context)])];
  const lookups = tools.find((t) => t.name === tool)?.lookups ?? [];

  const run = async (override?: { agent: string; tool: string; args: string; context: Record<string, string> }) => {
    const input = override ?? { agent, tool, args, context };
    let parsed: unknown;
    try {
      parsed = JSON.parse(input.args);
    } catch {
      setOut(null);
      return setError("The arguments are not valid JSON.");
    }
    const given: Record<string, unknown> = {};
    if (!fetchFacts) {
      for (const l of tools.find((t) => t.name === input.tool)?.lookups ?? []) {
        const text = (answers[`${input.tool}.${l.name}`] ?? "").trim();
        if (!text) continue;
        try {
          given[l.name] = JSON.parse(text);
        } catch {
          setOut(null);
          return setError(`The answer for lookup "${l.name}" is not valid JSON.`);
        }
      }
    }
    setBusy(true);
    setError(null);
    const carried = Object.fromEntries(Object.entries(input.context).filter(([, v]) => v.trim() !== ""));
    const response = await fetch("/api/explain", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ agent: input.agent, tool: input.tool, args: parsed, context: carried, ...(fetchFacts ? { fetch: true } : { lookups: given }), changed, today }),
    });
    const body = await response.json().catch(() => ({}));
    setBusy(false);
    if (!response.ok) return setOut(null), setError(body.error ?? "That did not work.");
    setOut(body);
  };

  const presets = canFetch ? PRESETS.filter((p) => agents.some((a) => a.name === p.agent) && tools.some((t) => t.name === p.tool)) : [];

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
      <form
        className="min-w-0 space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          void run();
        }}
      >
        {presets.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {presets.map((p) => (
              <button
                key={p.label}
                type="button"
                onClick={() => {
                  const next = { agent: p.agent, tool: p.tool, args: json(p.args), context: p.context ?? {} };
                  setAgent(next.agent);
                  setTool(next.tool);
                  setArgs(next.args);
                  setContext(next.context);
                  void run(next);
                }}
                className="rounded-full border border-line bg-white px-2.5 py-1 text-xs text-body hover:border-teal hover:text-ink"
              >
                {p.label}
              </button>
            ))}
          </div>
        )}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="block text-xs text-muted">
            Agent
            <input value={agent} onChange={(e) => setAgent(e.target.value)} list="explain-agents" className={`${INPUT} mt-1 font-mono text-xs`} />
            <datalist id="explain-agents">{agents.map((a) => <option key={a.name} value={a.name} />)}</datalist>
          </label>
          <label className="block text-xs text-muted">
            Tool
            <input value={tool} onChange={(e) => setTool(e.target.value)} list="explain-tools" className={`${INPUT} mt-1 font-mono text-xs`} />
            <datalist id="explain-tools">{tools.map((t) => <option key={t.name} value={t.name} />)}</datalist>
          </label>
        </div>
        <label className="block text-xs text-muted">
          Arguments (JSON)
          <textarea value={args} onChange={(e) => setArgs(e.target.value)} rows={5} spellCheck={false} className={`${INPUT} mt-1 font-mono text-xs leading-relaxed`} />
        </label>

        <fieldset className="rounded-xl border border-line bg-canvas/60 px-3 py-3" data-explain-context>
          <legend className="px-1 text-xs text-muted">What the run carries (context)</legend>
          {contextKeys.length === 0 ? (
            <p className="text-xs text-body">Runs of this agent need no context under this policy.</p>
          ) : (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {contextKeys.map((key) => (
                <label key={key} className="block text-xs text-muted">
                  <span className="font-mono">{key}</span>
                  {needed.includes(key) && <span> · required</span>}
                  <input value={context[key] ?? ""} onChange={(e) => setContext((c) => ({ ...c, [key]: e.target.value }))} placeholder="not set" className={`${INPUT} mt-1 font-mono text-xs`} />
                </label>
              ))}
            </div>
          )}
        </fieldset>

        <fieldset className="rounded-xl border border-line bg-canvas/60 px-3 py-3" data-explain-lookups>
          <legend className="px-1 text-xs text-muted">What the lookups return</legend>
          {lookups.length === 0 ? (
            <p className="text-xs text-body">
              <span className="font-mono">{tool || "This tool"}</span> defines no lookups. Its rules read the arguments{needed.length ? " and the context" : ""}.
            </p>
          ) : (
            <div className="space-y-2.5">
              {canFetch && (
                <label className="inline-flex items-center gap-2 text-xs text-body">
                  <input type="checkbox" checked={fetchFacts} onChange={(e) => setFetchFacts(e.target.checked)} className="accent-[#167a72]" /> Fetch them from the demo data, as the gateway would from the shop
                </label>
              )}
              {lookups.map((l) => (
                <div key={l.name} className="text-xs text-body">
                  <span className="font-mono text-ink">{l.name}</span>: {l.words}
                  {!fetchFacts && (
                    <textarea
                      value={answers[`${tool}.${l.name}`] ?? ""}
                      onChange={(e) => setAnswers((a) => ({ ...a, [`${tool}.${l.name}`]: e.target.value }))}
                      rows={3}
                      spellCheck={false}
                      aria-label={`Answer of lookup ${l.name}, as JSON`}
                      placeholder={'{ "customer_id": "C-203", "status": "placed" }   Leave empty for a lookup that fails.'}
                      className={`${INPUT} mt-1 font-mono text-xs leading-relaxed`}
                    />
                  )}
                </div>
              ))}
            </div>
          )}
        </fieldset>

        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-body">
          <label className="inline-flex items-center gap-2">
            <input type="checkbox" checked={changed} onChange={(e) => setChanged(e.target.checked)} className="accent-[#167a72]" /> The tool&apos;s definition changed since it was pinned
          </label>
          <label className="inline-flex items-center gap-2">
            <input type="checkbox" checked={today} onChange={(e) => setToday(e.target.checked)} className="accent-[#167a72]" /> Count what today&apos;s budgets have already used
          </label>
        </div>
        <Button type="submit" variant="primary" disabled={busy}>
          <Search className="h-3.5 w-3.5" aria-hidden /> Explain this call
        </Button>
        {error && (
          <p role="alert" className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700 ring-1 ring-inset ring-red-100">
            {error}
          </p>
        )}
      </form>

      <div className="min-w-0">
        {!out ? (
          <div className="flex h-full min-h-48 items-center justify-center rounded-xl border border-dashed border-line bg-canvas px-6 text-center text-sm text-body">
            Pick an example or fill in a call. Nothing is sent to a write tool and nothing is stored.
          </div>
        ) : (
          <div data-explain-result>
            <div className="flex flex-wrap items-center gap-2">
              <DecisionBadge decision={out.verdict.decision} />
              <span className="font-mono text-xs text-body">{out.verdict.reason}</span>
              <span className="text-xs text-muted">check {out.verdict.check} of 16</span>
              {out.shadow && <Badge>shadow mode: forwarded anyway</Badge>}
            </div>
            <p className="mt-2 text-sm text-ink">{out.verdict.detail}</p>

            {(out.missing_context.length > 0 || out.lookups.length > 0 || out.rule) && (
              <div className="mt-3 space-y-2 rounded-xl border border-line bg-canvas/60 px-3 py-2.5" data-explain-facts>
                <div className="text-[11px] uppercase tracking-[0.08em] text-muted">The facts behind it</div>
                {out.missing_context.length > 0 && (
                  <p className="text-xs text-red-700">
                    Not set for this run: <span className="font-mono">{out.missing_context.map((k) => `context.${k}`).join(", ")}</span>
                  </p>
                )}
                <LookupList lookups={out.lookups} label="Lookup" />
                {out.verdict.check < 8 && out.lookups.length === 0 && lookups.length > 0 && <p className="text-xs text-body">No lookup was made. Checks 1 to 7 come first, and one of them already denied the call.</p>}
                {out.rule && (
                  <p className="text-xs leading-relaxed text-body">
                    <span className="text-muted">The rule that decided:</span> {out.rule}
                  </p>
                )}
                <ReadValues read={out.read} />
              </div>
            )}

            <ol className="mt-4 divide-y divide-line/70 overflow-hidden rounded-xl border border-line text-xs">
              {out.checks.map((c) => (
                <li key={c.n} className={`flex items-center gap-2.5 px-3 py-1.5 ${c.state === "fired" ? "bg-gradient-to-r from-rose-50 to-teal-50 font-medium text-ink" : c.state === "passed" ? "text-body" : "text-muted"}`}>
                  <span className="w-5 text-right font-mono tabular-nums">{c.n}</span>
                  {c.state === "fired" ? <CircleDot className="h-3.5 w-3.5 shrink-0 text-rose-700" aria-label="decided here" /> : c.state === "passed" ? <Check className="h-3.5 w-3.5 shrink-0 text-emerald-600" aria-label="did not fire" /> : <Minus className="h-3.5 w-3.5 shrink-0" aria-label="not reached" />}
                  <span className="min-w-0 flex-1">{c.label}</span>
                  <span className="hidden font-mono text-[11px] sm:inline">
                    {c.decision} · {c.reason}
                  </span>
                </li>
              ))}
            </ol>
          </div>
        )}
      </div>
    </div>
  );
}
