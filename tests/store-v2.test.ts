// What the store keeps for version 2: the run's context, the lookups made for a call, and a `lookup` entry in
// the audit log. And a store file written before these columns existed still opens.
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Store, makeRedactor, type LookupRecord, type Verdict } from "../src/index.ts";

const deny: Verdict = { decision: "deny", reason: "rule", detail: "That order belongs to another customer", check: 10, rule: { index: 0, then: "deny" } };
const hold: Verdict = { decision: "hold", reason: "irreversible_default", detail: "a person decides", check: 15 };
const card = makeRedactor([{ name: "card", pattern: "\\b\\d{16}\\b" }]);
const looked = (at: LookupRecord["at"] = "decision", more: Partial<LookupRecord> = {}): LookupRecord =>
  ({ name: "order", tool: "get_order", args: { order_id: "PC-5006" }, ok: true, result: { customer_id: "C-103", card: "4111111111111111" }, at, ...more });

let dir: string;
let path: string;
let store: Store;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "checkpost-store2-"));
  path = join(dir, "checkpost.db");
  store = new Store(path, card);
});
afterEach(() => {
  try {
    store.close();
  } catch {}
  rmSync(dir, { recursive: true, force: true });
});

describe("the run's context", () => {
  test("is stored on the run and in the first audit entry, after redaction", () => {
    const id = store.startRun({ agent: "bot", customer: "shop", mode: "enforce", context: { customer_id: "C-101", card: "4111111111111111" } });
    expect(store.getRun(id)!.context).toEqual({ customer_id: "C-101", card: "[redacted:card]" });
    expect(store.listRuns()[0]!.context).toEqual({ customer_id: "C-101", card: "[redacted:card]" });
    expect(JSON.parse(store.listAudit(id)[0]!.body)).toEqual({ agent: "bot", customer: "shop", mode: "enforce", context: { customer_id: "C-101", card: "[redacted:card]" } });
  });
  test("a run with no context has none, and its first entry is what it always was", () => {
    for (const context of [undefined, {}]) {
      const id = store.startRun({ agent: "bot", customer: "shop", mode: "enforce", context });
      expect(store.getRun(id)!.context).toBeNull();
      expect(JSON.parse(store.listAudit(id)[0]!.body)).toEqual({ agent: "bot", customer: "shop", mode: "enforce" });
    }
  });
});

describe("the lookups of a call", () => {
  test("a lookup is in the audit log as soon as it is back, before the call has a row", () => {
    const runId = store.startRun({ agent: "bot", customer: "shop", mode: "enforce" });
    const callId = store.newCallId();
    store.logLookup(runId, callId, 1, looked());
    expect(store.getCall(callId)).toBeNull();
    const entry = store.listAudit(runId).at(-1)!;
    expect(entry.kind).toBe("lookup");
    expect(JSON.parse(entry.body)).toEqual({ call: callId, step: 1, name: "order", tool: "get_order", args: { order_id: "PC-5006" }, ok: true, result: { customer_id: "C-103", card: "[redacted:card]" }, at: "decision" });
  });

  test("recordCall keeps them on the row under the id they were logged with, redacted", () => {
    const runId = store.startRun({ agent: "bot", customer: "shop", mode: "enforce" });
    const callId = store.newCallId();
    store.logLookup(runId, callId, 1, looked());
    const id = store.recordCall({ id: callId, runId, step: 1, tool: "update_address", args: { order_id: "PC-5006" }, verdict: deny, status: "blocked", lookups: [looked()] });
    expect(id).toBe(callId);
    expect(store.getCall(id)!.lookups).toEqual([{ name: "order", tool: "get_order", args: { order_id: "PC-5006" }, ok: true, result: { customer_id: "C-103", card: "[redacted:card]" }, at: "decision" }]);
    expect(store.listAudit(runId).map((e) => e.kind)).toEqual(["run_started", "lookup", "call_decided"]);
  });

  test("a call with no lookups has null there, with or without an empty list", () => {
    const runId = store.startRun({ agent: "bot", customer: "shop", mode: "enforce" });
    const a = store.recordCall({ runId, step: 1, tool: "get_order", args: {}, verdict: hold, status: "decided" });
    const b = store.recordCall({ runId, step: 2, tool: "get_order", args: {}, verdict: hold, status: "decided", lookups: [] });
    expect(store.getCall(a)!.lookups).toBeNull();
    expect(store.getCall(b)!.lookups).toBeNull();
  });

  test("a lookup made again at approval is added to the row and to the log", () => {
    const runId = store.startRun({ agent: "bot", customer: "shop", mode: "enforce" });
    const id = store.recordCall({ runId, step: 1, tool: "create_refund", args: { order_id: "PC-5006" }, verdict: hold, status: "decided", lookups: [looked()] });
    store.logLookup(runId, id, 1, looked("approval", { ok: false, why: "the tool answered with an error", result: { isError: true, content: [{ type: "text", text: "card 4111111111111111 not found" }] } }));
    const row = store.getCall(id)!;
    expect(row.lookups!.map((l) => [l.at, l.ok])).toEqual([["decision", true], ["approval", false]]);
    expect(row.lookups![1]).toMatchObject({ why: "the tool answered with an error" });
    expect(JSON.stringify(row.lookups)).not.toContain("4111111111111111");
    expect(JSON.stringify(store.listAudit())).not.toContain("4111111111111111");
    expect(store.listAudit(runId).map((e) => e.kind)).toEqual(["run_started", "call_decided", "lookup"]);
    expect(store.verifyChain()).toMatchObject({ ok: true, entries: 3 });
  });

  test("a store that cannot be written does not take the lookup: the gateway must then stop the call", () => {
    const runId = store.startRun({ agent: "bot", customer: "shop", mode: "enforce" });
    store.close();
    expect(() => store.logLookup(runId, "call_x", 1, looked())).toThrow();
  });
});

describe("a store file from before these columns", () => {
  test("opens, gets the columns, keeps its rows and its audit chain", () => {
    store.close();
    rmSync(path);
    const old = new DatabaseSync(path);
    old.exec(`
      CREATE TABLE runs (id TEXT PRIMARY KEY, agent TEXT NOT NULL, customer TEXT NOT NULL, mode TEXT NOT NULL, started_at TEXT NOT NULL, ended_at TEXT);
      CREATE TABLE calls (
        id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id), step INTEGER NOT NULL, tool TEXT NOT NULL, args TEXT NOT NULL,
        decision TEXT NOT NULL, reason TEXT NOT NULL, detail TEXT NOT NULL, check_no INTEGER NOT NULL, rule TEXT, budget TEXT,
        status TEXT NOT NULL, forwarded INTEGER NOT NULL DEFAULT 0, sent_args TEXT, result TEXT, error TEXT, approval_id TEXT,
        created_at TEXT NOT NULL, finished_at TEXT);
      INSERT INTO runs VALUES ('run_old', 'bot', 'shop', 'enforce', '2026-01-01T00:00:00.000Z', NULL);
      INSERT INTO calls (id, run_id, step, tool, args, decision, reason, detail, check_no, status, created_at)
        VALUES ('call_old', 'run_old', 1, 'get_order', '{}', 'allow', 'effect_default', 'ok', 14, 'forwarded', '2026-01-01T00:00:01.000Z');
    `);
    old.close();

    store = new Store(path, card);
    expect(store.getRun("run_old")).toMatchObject({ id: "run_old", agent: "bot", context: null });
    expect(store.getCall("call_old")).toMatchObject({ id: "call_old", check_no: 14, lookups: null });
    const runId = store.startRun({ agent: "bot", customer: "shop", mode: "enforce", context: { customer_id: "C-101" } });
    const id = store.recordCall({ runId, step: 1, tool: "update_address", args: {}, verdict: deny, status: "blocked", lookups: [looked()] });
    expect(store.getRun(runId)!.context).toEqual({ customer_id: "C-101" });
    expect(store.getCall(id)!.lookups).toHaveLength(1);
    expect(store.verifyChain().ok).toBe(true);
    // opening it a second time changes nothing
    store.close();
    store = new Store(path, card);
    expect(store.getCall(id)!.lookups).toHaveLength(1);
  });
});
