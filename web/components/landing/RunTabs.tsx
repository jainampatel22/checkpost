"use client";
import { useState } from "react";
import { buttonClass } from "@/components/ui";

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
    label: "Add it to an agent",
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
    <div className="rounded-sm border border-hairline bg-panel">
      <div className="flex items-stretch justify-between border-b border-hairline">
        <div className="flex overflow-x-auto" role="tablist" aria-label="Run commands">
          {TABS.map((t) => (
            <button
              key={t.id}
              role="tab"
              aria-selected={t.id === tab}
              onClick={() => setTab(t.id)}
              className={`relative h-10 shrink-0 border-r border-hairline px-4 font-mono text-xs font-medium uppercase tracking-[0.06em] transition-colors ${t.id === tab ? "bg-inset text-bright" : "text-muted hover:text-bright"}`}
            >
              {t.label}
              {t.id === tab && <span className="absolute inset-x-0 top-0 h-0.5 bg-hold" aria-hidden />}
            </button>
          ))}
        </div>
        <span className="flex items-center px-2">
          <button onClick={copy} className={buttonClass("ghost", "sm")} aria-live="polite">
            {copied ? "Copied" : "Copy"}
          </button>
        </span>
      </div>
      <div className="space-y-3 bg-inset px-4 py-4 font-mono text-[13px] leading-6" role="tabpanel">
        {active.lines.map((l) => (
          <div key={l.cmd}>
            {l.note && <div className="select-none text-muted"># {l.note}</div>}
            <div className="whitespace-pre-wrap break-words">
              <span className="select-none text-hold">$ </span>
              <span className="text-bright">{l.cmd}</span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
