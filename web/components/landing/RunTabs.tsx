"use client";
import { useState } from "react";
import { Check, Copy } from "lucide-react";

const TABS: { id: string; label: string; lines: { cmd: string; note?: string }[] }[] = [
  {
    id: "demo",
    label: "Demo",
    lines: [
      { cmd: "npm install", note: "the core, in the repo root" },
      { cmd: "cd web && npm install" },
      { cmd: "npm run demo", note: "builds and serves http://localhost:3501, no key needed" },
    ],
  },
  {
    id: "gateway",
    label: "Gateway",
    lines: [
      { cmd: "npx tsx src/bin.ts check config/peepal-cart-v2.yaml", note: "validate a policy" },
      {
        cmd: "PEEPAL_FIXTURE=examples/fixtures/peepal-cart-v2.json npx tsx src/bin.ts --agent support-bot --policy config/peepal-cart-v2.yaml --context customer_id=C-201 -- node --import tsx examples/peepal-cart-server.ts",
        note: "what an MCP client is given as its server command: one gateway per ticket, with the ticket's customer as context",
      },
      {
        cmd: `npx tsx src/bin.ts explain --policy config/peepal-cart-v2.yaml --agent support-bot --context customer_id=C-201 --tool update_address --args '{"order_id":"PC-7007","address":"12 New Street"}' --lookup order='{"customer_id":"C-203","status":"placed"}'`,
        note: "a dry run of one call, with its context and a lookup answer",
      },
      { cmd: "npx tsx src/bin.ts approvals", note: "held calls, from another terminal" },
      { cmd: "npx tsx src/bin.ts verify", note: "the audit log's hash chain" },
    ],
  },
  {
    id: "eval",
    label: "Eval",
    lines: [
      { cmd: "npm test", note: "unit tests and end-to-end tests over real stdio" },
      { cmd: "npm run eval", note: "dev set and both blind sets; exits 1 if any call was wrongly forwarded" },
      { cmd: "npm run eval:bugs", note: "switches on each seeded bug and counts the cases that catch it" },
      { cmd: "npm run bench", note: "what the gateway adds to one call" },
    ],
  },
  {
    id: "docker",
    label: "Docker",
    lines: [
      { cmd: "cp .env.example .env", note: "optional settings" },
      { cmd: "docker compose up --build", note: "see the README for what the compose file starts" },
    ],
  },
];

export default function RunTabs() {
  const [tab, setTab] = useState(TABS[0]!.id);
  const [copied, setCopied] = useState(false);
  const active = TABS.find((t) => t.id === tab)!;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(active.lines.map((l) => l.cmd).join("\n"));
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  };
  return (
    <div className="overflow-hidden rounded-2xl border border-line bg-white shadow-soft">
      <div className="flex items-center justify-between border-b border-line bg-[#fbfbfc]">
        <div className="flex overflow-x-auto" role="tablist" aria-label="Run commands">
          {TABS.map((t) => (
            <button key={t.id} role="tab" aria-selected={t.id === tab} onClick={() => setTab(t.id)} className={`relative px-3 py-3 text-sm transition-colors sm:px-5 ${t.id === tab ? "bg-white text-ink" : "text-body hover:text-ink"}`}>
              {t.label}
              {t.id === tab && <span className="absolute inset-x-0 top-0 h-0.5 bg-gradient-to-r from-rose to-teal" aria-hidden />}
            </button>
          ))}
        </div>
        <button onClick={copy} className="mr-3 inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-xs text-body hover:bg-canvas hover:text-ink">
          {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" aria-hidden /> : <Copy className="h-3.5 w-3.5" aria-hidden />}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <div className="space-y-2.5 overflow-x-auto px-5 py-5 font-mono text-[13px] leading-6 sm:px-6">
        {active.lines.map((l) => (
          <div key={l.cmd}>
            {l.note && <div className="select-none text-teal-700"># {l.note}</div>}
            <div className="whitespace-pre-wrap break-words">
              <span className="select-none text-muted">$ </span>
              <span className="text-ink">{l.cmd}</span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
