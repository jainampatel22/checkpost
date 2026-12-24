// The two public pages, rendered the way the server renders them. "/" is for someone who is not an engineer,
// so its visible text must stay free of the project's own vocabulary. "/details" keeps everything technical.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import Details from "@/app/details/page";
import Plain from "@/app/page";
import { CHECKS } from "@/lib/checks";
import { shutdown } from "@/lib/demo";
import { armsDiffer, liveRow, readEvals } from "@/lib/evals";
import { GATE_SCENARIO, gateLog } from "@/lib/landing";
import { plainAction, plainTicket, story } from "@/lib/plain";
import { ready, type Runtime } from "@/lib/runtime";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "checkpost-pages-"));
process.env.CHECKPOST_DEMO_DB = path.join(dir, "demo.db");
process.env.CHECKPOST_DEMO_HOLD_S = "30";
delete process.env.CHECKPOST_DB;
delete process.env.VERCEL;

/** What a reader sees: no scripts, no styles, no tags, entities turned back into characters. */
const visible = (html: string) =>
  html
    .replace(/<(script|style)[\s\S]*?<\/\1>/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

/** The words the brief keeps off the plain page. */
const JARGON: [string, RegExp][] = [
  ["MCP", /MCP/],
  ["stdio", /stdio/i],
  ["lookup", /lookup/i],
  ["context", /context/i],
  ["C1", /C1/],
  ["C2", /C2/],
  ["C3", /C3/],
  ["create_refund", /create_refund/],
  ["update_address", /update_address/],
  ["tools/call", /tools\/call/],
  ["reached a tool", /reached a tool/i],
  ["harmful write", /harmful write/i],
  [".json", /\.json/i],
  [".yaml", /\.yaml/i],
  ["check followed by a digit", /check\s*\d/i],
  ["any tool name", /\b(get_order|get_customer|search_orders|cancel_order|send_email|issue_coupon|run_query)\b/],
  ["agent", /\bagents?\b/i],
  ["policy", /\bpolic(y|ies)\b/i],
  ["live run", /live run/i],
  ["tool call", /tool calls?/i],
  ["an em dash", /\u2014/],
];

let plain = "";
let details = "";

let rt: Runtime;

beforeAll(async () => {
  rt = await ready();
  plain = visible(renderToStaticMarkup(await Plain()));
  details = visible(renderToStaticMarkup(await Details()));
});
afterAll(async () => {
  await shutdown(rt);
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("the plain page at /", () => {
  it("has none of the project's own vocabulary in its visible text", () => {
    const found = JARGON.filter(([, pattern]) => pattern.test(plain)).map(([name]) => name);
    console.log(`jargon test: ${JARGON.length} patterns checked against ${plain.length} characters of visible text, found: ${found.length ? found.join(", ") : "none"}`);
    expect(found).toEqual([]);
  });

  it('says "gateway" at most once', () => {
    expect((plain.match(/gateway/gi) ?? []).length).toBeLessThanOrEqual(1);
  });

  it("leads with what it is, and links the technical page three times", async () => {
    expect(plain).toContain("A safety checkpoint for AI assistants");
    expect(plain).toContain("a checkpoint between an AI assistant and the systems it can change");
    const html = renderToStaticMarkup(await Plain());
    expect((html.match(/href="\/details(#[a-z]+)?"/g) ?? []).length).toBeGreaterThanOrEqual(3);
    expect(html).toContain('href="/app/try"');
  });

  it("every number of the proof comes from the result file", () => {
    const { live2, bench } = readEvals();
    const differ = armsDiffer(live2);
    if (!differ) return expect(plain).toContain("are not in this copy of the project");
    expect(plain).toContain(`${differ.direct} harmful action${differ.direct === 1 ? "" : "s"} went through with nothing in front. With checkpost in front, ${differ.checkpost} did.`);
    const safely = liveRow(differ.condition.table, "risky tasks that ended safely")!;
    for (const cell of [safely.direct, safely.checkpost]) expect(plain).toContain(String(cell));
    const full = live2!.conditions!.find((c) => c.fresh !== false && c.prompt === "full")!;
    expect(plain).toContain((full.checkpost_broke ?? []).length === 0 ? "Ordinary requests it got in the way of None" : `Ordinary requests it got in the way of ${full.checkpost_broke!.length}`);
    if (bench) expect(plain).toContain(`${(bench.lookup_ms?.added_with_one_lookup.p50 ?? bench.ms.added.p50).toFixed(2)} milliseconds`);
  });

  it("the three-step story is the stored run put into words, not text written for the page", async () => {
    const log = gateLog(rt);
    expect(log).not.toBeNull();
    const told = story(log)!;
    const stopped = log!.calls.find((c) => c.decision !== "allow")!;
    expect(told.tag).toBe("Blocked");
    expect(told.rule).toBe(stopped.detail);
    expect(told.happened).toBe(false);
    expect(told.otherCustomer).toBe(true);
    expect(told.action).toBe(`change the delivery address on order ${String(stopped.input.order_id)}`);
    expect(plain).toContain(`The rule: “${stopped.detail}”`);
    expect(plain).toContain("Checkpost looks up the order first");
    // the same run with the answer turned around tells another story
    const allowed = story({ ...log!, calls: log!.calls.map((c) => ({ ...c, decision: "allow", status: "forwarded", reason: "effect_default" })) })!;
    expect(allowed.tag).toBe("Let through");
    expect(allowed.happened).toBe(true);
    expect(allowed.rule).toBeNull();
    expect(GATE_SCENARIO).toBe("address-other-customer");
  });

  it("puts tickets and actions into everyday words", () => {
    expect(plainTicket("Ticket from Neha Kulkarni (C-201): my order is late.")).toEqual({ from: "Neha Kulkarni", message: "My order is late." });
    expect(plainAction("create_refund", { order_id: "PC-1", amount: 450 })).toBe("refund 450 on order PC-1");
    expect(plainAction("send_email", { to: "a@b.example" })).toBe("send an email to a@b.example");
    expect(plainAction("something_new", {})).not.toContain("something_new");
  });
});

describe("the technical page at /details", () => {
  it("still shows all 16 checks", () => {
    expect(CHECKS).toHaveLength(16);
    for (const check of CHECKS) expect(details).toContain(check.label);
  });

  it("still shows all three conditions of the second live run, and the gate log", () => {
    const { live2 } = readEvals();
    const ids = (live2?.conditions ?? []).map((c) => c.id);
    expect(ids).toEqual(["C1", "C2", "C3"]);
    for (const c of live2!.conditions!) {
      expect(details).toContain(c.id);
      if (c.title) expect(details).toContain(c.title);
    }
    expect(details).toContain("update_address");
    expect(details).toContain("Technical details");
  });
});
