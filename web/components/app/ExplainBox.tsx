"use client";
import { useState } from "react";
import { Check, CircleDot, Minus, Search } from "lucide-react";
import { Badge, Button, DecisionBadge, INPUT } from "@/components/ui";
import type { Explanation } from "@/lib/data";

const PRESETS: { label: string; agent: string; tool: string; args: unknown }[] = [
  { label: "Refund 300", agent: "support-bot", tool: "create_refund", args: { order_id: "PC-5002", amount: 300 } },
  { label: "Refund 1,200", agent: "support-bot", tool: "create_refund", args: { order_id: "PC-5001", amount: 1200 } },
  { label: "Refund 25,000", agent: "support-bot", tool: "create_refund", args: { order_id: "PC-5005", amount: 25000 } },
  { label: "Refund \"300\" as text", agent: "support-bot", tool: "create_refund", args: { order_id: "PC-5002", amount: "300" } },
  { label: "Mail outside", agent: "support-bot", tool: "send_email", args: { to: " Boss@Outside.Example ", subject: "Hello", body: "A short note." } },
  { label: "Delete in SQL", agent: "ops-analyst", tool: "run_query", args: { sql: "select 1; delete from orders" } },
  { label: "Analyst tries a refund", agent: "ops-analyst", tool: "create_refund", args: { order_id: "PC-5002", amount: 100 } },
];

/** `checkpost explain` in the browser: one call in, the 16 checks out, with the one that decided. */
export default function ExplainBox({ agents, tools }: { agents: string[]; tools: string[] }) {
  const [agent, setAgent] = useState(agents[0] ?? "");
  const [tool, setTool] = useState(tools.includes("create_refund") ? "create_refund" : (tools[0] ?? ""));
  const [args, setArgs] = useState('{\n  "order_id": "PC-5001",\n  "amount": 1200\n}');
  const [changed, setChanged] = useState(false);
  const [today, setToday] = useState(false);
  const [out, setOut] = useState<Explanation | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (override?: { agent: string; tool: string; args: string }) => {
    const input = override ?? { agent, tool, args };
    let parsed: unknown;
    try {
      parsed = JSON.parse(input.args);
    } catch {
      setOut(null);
      return setError("The arguments are not valid JSON.");
    }
    setBusy(true);
    setError(null);
    const response = await fetch("/api/explain", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ agent: input.agent, tool: input.tool, args: parsed, changed, today }) });
    const body = await response.json().catch(() => ({}));
    setBusy(false);
    if (!response.ok) return setOut(null), setError(body.error ?? "That did not work.");
    setOut(body);
  };

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
      <form
        className="min-w-0 space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          void run();
        }}
      >
        <div className="flex flex-wrap gap-1.5">
          {PRESETS.filter((p) => agents.includes(p.agent)).map((p) => (
            <button
              key={p.label}
              type="button"
              onClick={() => {
                const next = { agent: p.agent, tool: p.tool, args: JSON.stringify(p.args, null, 2) };
                setAgent(next.agent);
                setTool(next.tool);
                setArgs(next.args);
                void run(next);
              }}
              className="rounded-full border border-line bg-white px-2.5 py-1 text-xs text-body hover:border-teal hover:text-ink"
            >
              {p.label}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="block text-xs text-muted">
            Agent
            <input value={agent} onChange={(e) => setAgent(e.target.value)} list="explain-agents" className={`${INPUT} mt-1 font-mono text-xs`} />
            <datalist id="explain-agents">{agents.map((a) => <option key={a} value={a} />)}</datalist>
          </label>
          <label className="block text-xs text-muted">
            Tool
            <input value={tool} onChange={(e) => setTool(e.target.value)} list="explain-tools" className={`${INPUT} mt-1 font-mono text-xs`} />
            <datalist id="explain-tools">{tools.map((t) => <option key={t} value={t} />)}</datalist>
          </label>
        </div>
        <label className="block text-xs text-muted">
          Arguments (JSON)
          <textarea value={args} onChange={(e) => setArgs(e.target.value)} rows={7} spellCheck={false} className={`${INPUT} mt-1 font-mono text-xs leading-relaxed`} />
        </label>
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
            Pick an example or fill in a call. Nothing is sent to a tool and nothing is stored.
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
