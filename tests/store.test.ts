import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Store, dayOf, makeRedactor, type Verdict } from "../src/index.ts";

const allow: Verdict = { decision: "allow", reason: "effect_default", detail: "ok", check: 16 };
const hold: Verdict = { decision: "hold", reason: "irreversible_default", detail: "a person decides", check: 15 };
const card = makeRedactor([{ name: "card", pattern: "\\b\\d{16}\\b" }]);

let dir: string;
let path: string;
let store: Store;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "checkpost-store-"));
  path = join(dir, "nested", "checkpost.db"); // the folder does not exist yet
  store = new Store(path, card);
});
afterEach(() => {
  try {
    store.close();
  } catch {}
  rmSync(dir, { recursive: true, force: true });
});

/** A run with one recorded call. */
function oneCall(verdict = allow, args: unknown = { order_id: "A" }) {
  const runId = store.startRun({ agent: "bot", customer: "test", mode: "enforce" });
  const callId = store.recordCall({ runId, step: 1, tool: "get_order", args, verdict, status: "decided" });
  return { runId, callId };
}

/** Change the database behind the store's back, the way someone tampering with the file would. */
function tamper(sql: string) {
  const raw = new DatabaseSync(path);
  raw.exec(sql);
  raw.close();
}

describe("runs and calls", () => {
  test("a run and its calls come back as written, in step order", () => {
    const { runId, callId } = oneCall();
    store.recordCall({ runId, step: 2, tool: "pay", args: { amount: 5 }, verdict: { ...hold, rule: { index: 0, then: "hold", reason: "why" } }, status: "decided" });
    store.updateCall(callId, "call_forwarded", { status: "forwarded", forwarded: true });
    store.updateCall(callId, "call_finished", { status: "forwarded", result: { content: [{ type: "text", text: "ok" }] }, done: true });
    store.endRun(runId);

    expect(store.getRun(runId)).toMatchObject({ agent: "bot", customer: "test", mode: "enforce" });
    expect(store.getRun(runId)!.ended_at).not.toBeNull();
    expect(store.listRuns().map((r) => r.id)).toEqual([runId]);
    const [first, second] = store.listCalls(runId);
    expect(first).toMatchObject({ id: callId, step: 1, tool: "get_order", args: { order_id: "A" }, decision: "allow", reason: "effect_default", check_no: 16, status: "forwarded", forwarded: true, result: { content: [{ type: "text", text: "ok" }] } });
    expect(first!.finished_at).not.toBeNull();
    expect(second).toMatchObject({ step: 2, decision: "hold", status: "decided", forwarded: false, rule: { index: 0, then: "hold", reason: "why" }, result: null });
  });

  test("a later update cannot un-forward a call", () => {
    const { callId } = oneCall();
    store.updateCall(callId, "call_forwarded", { status: "forwarded", forwarded: true });
    store.updateCall(callId, "call_failed", { status: "failed", error: "no answer", done: true });
    expect(store.getCall(callId)).toMatchObject({ status: "failed", forwarded: true, error: "no answer" });
  });

  test("updating a call that does not exist throws", () => {
    expect(() => store.updateCall("call_nope", "call_finished", { status: "forwarded" })).toThrow(/no call/);
  });
});

describe("redaction before storing", () => {
  test("arguments, sent arguments, results and audit bodies are stored redacted", () => {
    const { runId, callId } = oneCall(hold, { card: "4111111111111111", note: "refund to 5500000000000004" });
    store.updateCall(callId, "call_forwarded", { status: "forwarded", forwarded: true, sentArgs: { card: "4000056655665556" } });
    store.updateCall(callId, "call_finished", { status: "forwarded", result: { content: [{ type: "text", text: "paid 4111111111111111" }] }, done: true });
    store.createApproval({ callId, runId, agent: "bot", tool: "pay", args: { card: "4111111111111111" }, verdict: hold, timeoutS: 60 });

    const everything = new DatabaseSync(path);
    const dump = JSON.stringify(["calls", "approvals", "audit"].map((t) => everything.prepare(`SELECT * FROM ${t}`).all()));
    everything.close();
    expect(dump).not.toMatch(/4111111111111111|5500000000000004|4000056655665556/);
    expect(dump.match(/\[redacted:card\]/g)!.length).toBeGreaterThanOrEqual(7);
  });

  test("a person's edit is kept as typed until the gateway takes it, then only the redacted form stays", () => {
    const { runId, callId } = oneCall(hold);
    const ap = store.createApproval({ callId, runId, agent: "bot", tool: "pay", args: {}, verdict: hold, timeoutS: 60 });
    store.decideApproval(ap.id, { approve: true, edit: { card: "4000056655665556" } });
    expect(store.takeEdit(ap.id)).toEqual({ card: "4000056655665556" });
    expect(store.getApproval(ap.id)!.edit).toEqual({ card: "[redacted:card]" });
    expect(JSON.stringify([store.listAudit(), store.listApprovals()])).not.toContain("4000056655665556");
  });
});

describe("approvals", () => {
  const park = (timeoutS = 60) => {
    const { runId, callId } = oneCall(hold);
    return { runId, callId, ap: store.createApproval({ callId, runId, agent: "bot", tool: "pay", args: { amount: 900 }, verdict: hold, timeoutS }) };
  };

  test("a held call is pending, and its call row is waiting", () => {
    const { ap, callId } = park();
    expect(ap).toMatchObject({ status: "pending", agent: "bot", tool: "pay", args: { amount: 900 }, reason: "irreversible_default", detail: "a person decides" });
    expect(ap.id).toMatch(/^ap_[0-9a-f]{8}$/);
    expect(store.listApprovals("pending").map((a) => a.id)).toEqual([ap.id]);
    expect(store.getCall(callId)).toMatchObject({ status: "waiting", approval_id: ap.id });
  });

  test("approve and reject record who and why", () => {
    const a = park().ap;
    const b = park().ap;
    expect(store.decideApproval(a.id, { approve: true, by: "meera", note: "checked the order" })).toMatchObject({ status: "approved", decided_by: "meera", note: "checked the order" });
    expect(store.decideApproval(b.id, { approve: false, by: "meera" })).toMatchObject({ status: "rejected", edit: null });
    expect(store.listApprovals("pending")).toEqual([]);
    expect(store.listApprovals().length).toBe(2);
  });

  test("an approval can be answered once", () => {
    const { ap } = park();
    store.decideApproval(ap.id, { approve: false });
    expect(() => store.decideApproval(ap.id, { approve: true })).toThrow(/already rejected/);
    expect(store.getApproval(ap.id)!.status).toBe("rejected");
  });

  test("an unknown id, or an edit on a rejection, throws", () => {
    expect(() => store.decideApproval("ap_nope", { approve: true })).toThrow(/no approval/);
    const { ap } = park();
    expect(() => store.decideApproval(ap.id, { approve: false, edit: { amount: 1 } })).toThrow(/edit/);
    expect(store.getApproval(ap.id)!.status).toBe("pending");
  });

  test("an expired approval cannot be approved, even if its gateway is gone", async () => {
    const { ap } = park(0.02);
    await new Promise((r) => setTimeout(r, 40));
    expect(() => store.decideApproval(ap.id, { approve: true })).toThrow(/expired/);
    expect(store.getApproval(ap.id)!.status).toBe("timeout");
  });

  test("the gateway closing an approval does not overwrite an answer that came first", () => {
    const { ap } = park();
    store.decideApproval(ap.id, { approve: true });
    expect(store.closeApproval(ap.id, "timeout").status).toBe("approved");
    const other = park().ap;
    expect(store.closeApproval(other.id, "timeout").status).toBe("timeout");
    expect(() => store.decideApproval(other.id, { approve: true })).toThrow(/already timeout/);
  });
});

describe("the store file itself (found by the failure drill)", () => {
  test("a deleted database file: every write fails instead of going to a file nobody can see", () => {
    const { runId } = oneCall();
    for (const suffix of ["", "-wal", "-shm"]) rmSync(path + suffix, { force: true });
    expect(() => store.recordCall({ runId, step: 2, tool: "get_order", args: {}, verdict: allow, status: "decided" })).toThrow(/the store file .*checkpost\.db is gone/);
    expect(() => store.audit(runId, "note", {})).toThrow(/is gone/);
    expect(() => store.startRun({ agent: "bot", customer: "test", mode: "enforce" })).toThrow(/is gone/);
  });

  test("a database file swapped for another one: every write fails", () => {
    const { callId } = oneCall(hold);
    renameSync(path, `${path}.old`);
    new Store(path).close(); // someone, or a second process, created a fresh file at the same path
    expect(() => store.createApproval({ callId, runId: "r", agent: "bot", tool: "t", args: {}, verdict: hold, timeoutS: 5 })).toThrow(/was replaced by another file/);
    expect(() => store.updateCall(callId, "call_forwarded", { status: "forwarded", forwarded: true })).toThrow(/was replaced by another file/);
  });

  test("an in-memory store has no file to lose", () => {
    const memory = new Store(":memory:");
    expect(() => memory.startRun({ agent: "bot", customer: "test", mode: "enforce" })).not.toThrow();
    memory.close();
  });
});

describe("daily budgets", () => {
  test("usage adds up per day and per budget, across store handles", () => {
    store.addUsage("2026-03-10", "refunds", 300);
    store.addUsage("2026-03-10", "refunds", 200.5);
    store.addUsage("2026-03-10", "coupons", 10);
    store.addUsage("2026-03-11", "refunds", 1);
    const other = new Store(path);
    expect(other.dayUsage("2026-03-10")).toEqual({ refunds: 500.5, coupons: 10 });
    expect(other.dayUsage("2026-03-12")).toEqual({});
    other.close();
  });

  test("usage is kept to millionths: 0.1 + 0.2 is stored as 0.3", () => {
    store.addUsage("2026-03-10", "tips", 0.1);
    store.addUsage("2026-03-10", "tips", 0.2);
    expect(store.dayUsage("2026-03-10")).toEqual({ tips: 0.3 });
  });

  test("the day is the calendar day in the given time zone, UTC when none is given", () => {
    const lateEvening = new Date("2026-03-10T20:00:00Z"); // 01:30 the next morning in India
    expect(dayOf(lateEvening)).toBe("2026-03-10");
    expect(dayOf(lateEvening, "UTC")).toBe("2026-03-10");
    expect(dayOf(lateEvening, "Asia/Kolkata")).toBe("2026-03-11");
    expect(dayOf(new Date("2026-03-10T03:00:00Z"), "America/Los_Angeles")).toBe("2026-03-09");
    expect(dayOf(new Date("2026-01-01T00:00:00Z"), "Asia/Kolkata")).toBe("2026-01-01");
  });

  test("a transaction that throws leaves nothing behind", () => {
    const before = store.listAudit().length;
    expect(() => store.transaction(() => {
      store.addUsage("2026-03-10", "refunds", 300);
      store.audit(null, "note", {});
      throw new Error("stop");
    })).toThrow("stop");
    expect(store.dayUsage("2026-03-10")).toEqual({});
    expect(store.listAudit().length).toBe(before);
  });
});

describe("the audit chain", () => {
  test("every write appends an entry that points at the one before", () => {
    const { runId, callId } = oneCall();
    store.updateCall(callId, "call_forwarded", { status: "forwarded", forwarded: true });
    store.endRun(runId);
    const entries = store.listAudit();
    expect(entries.map((e) => e.kind)).toEqual(["run_started", "call_decided", "call_forwarded", "run_ended"]);
    expect(entries.map((e) => e.seq)).toEqual([1, 2, 3, 4]);
    expect(entries[0]!.prev_hash).toBe("0".repeat(64));
    for (let i = 1; i < entries.length; i++) expect(entries[i]!.prev_hash).toBe(entries[i - 1]!.hash);
    expect(store.listAudit(runId).length).toBe(4);
    expect(store.verifyChain()).toMatchObject({ ok: true, entries: 4, head: entries[3]!.hash, problems: [] });
  });

  test("an empty log is intact", () => {
    expect(store.verifyChain()).toMatchObject({ ok: true, entries: 0 });
  });

  const fill = () => {
    const { callId, runId } = oneCall();
    store.updateCall(callId, "call_forwarded", { status: "forwarded", forwarded: true });
    store.updateCall(callId, "call_finished", { status: "forwarded", result: { ok: true }, done: true });
    store.endRun(runId);
    store.close();
  };

  test("a changed row is found", () => {
    fill();
    tamper(`UPDATE audit SET body = replace(body, '"allow"', '"deny"') WHERE seq = 2`);
    store = new Store(path);
    expect(store.verifyChain()).toMatchObject({ ok: false, problems: [{ seq: 2, problem: "content does not match its hash" }] });
  });

  test("a changed row with a recomputed hash is found at the next row", () => {
    fill();
    tamper(`UPDATE audit SET hash = '${"ab".repeat(32)}' WHERE seq = 2`);
    store = new Store(path);
    const report = store.verifyChain();
    expect(report.ok).toBe(false);
    expect(report.problems.map((p) => p.seq)).toEqual([2, 3]);
  });

  test("a deleted row is found", () => {
    fill();
    tamper("DELETE FROM audit WHERE seq = 3");
    store = new Store(path);
    expect(store.verifyChain()).toMatchObject({ ok: false, problems: [{ seq: 3, problem: "entries 3 to 3 are missing" }] });
  });

  test("rows deleted from the end are found", () => {
    fill();
    tamper("DELETE FROM audit WHERE seq >= 4");
    store = new Store(path);
    expect(store.verifyChain()).toMatchObject({ ok: false, problems: [{ seq: 4, problem: "entries up to 5 were written, the log ends at 3" }] });
  });

  test("an emptied log is found", () => {
    fill();
    tamper("DELETE FROM audit");
    store = new Store(path);
    expect(store.verifyChain().ok).toBe(false);
  });

  test("a changed timestamp or a row moved to another run is found", () => {
    fill();
    tamper("UPDATE audit SET ts = '2020-01-01T00:00:00.000Z' WHERE seq = 1; UPDATE audit SET run_id = 'run_other' WHERE seq = 4");
    store = new Store(path);
    expect(store.verifyChain().problems.map((p) => p.seq)).toEqual([1, 4]);
  });

  test("writing after tampering does not heal the chain", () => {
    fill();
    tamper("DELETE FROM audit WHERE seq = 5");
    store = new Store(path);
    store.audit(null, "note", { text: "later" });
    expect(store.verifyChain().ok).toBe(false);
  });
});

describe("a given id source and clock", () => {
  /** Two stores fed the same ids and the same time, and the same writes. */
  function twin() {
    let n = 0;
    let at = Date.parse("2026-05-01T10:00:00.000Z");
    const s = new Store(":memory:", card, { newId: (prefix) => `${prefix}_${String(++n).padStart(4, "0")}`, now: () => new Date(at) });
    const runId = s.startRun({ agent: "bot", customer: "test", mode: "enforce", context: { customer_id: "C-1" } });
    const callId = s.recordCall({ id: s.newCallId(), runId, step: 1, tool: "create_refund", args: { amount: 700 }, verdict: hold, status: "decided" });
    const approval = s.createApproval({ callId, runId, agent: "bot", tool: "create_refund", args: { amount: 700 }, verdict: hold, timeoutS: 60 });
    at += 30_000;
    s.decideApproval(approval.id, { approve: true, by: "asha" });
    s.updateCall(callId, "call_forwarded", { status: "forwarded", forwarded: true, done: true });
    s.endRun(runId);
    return { s, runId, callId, approval, later: (ms: number) => (at += ms) };
  }

  test("ids come from the source, in the order they are asked for", () => {
    const { s, runId, callId, approval } = twin();
    expect([runId, callId, approval.id]).toEqual(["run_0001", "call_0002", "ap_0003"]);
    s.close();
  });

  test("every timestamp comes from the clock, and the expiry is counted from it", () => {
    const { s, runId, callId, approval } = twin();
    expect(s.getRun(runId)).toMatchObject({ started_at: "2026-05-01T10:00:00.000Z", ended_at: "2026-05-01T10:00:30.000Z" });
    expect(s.getCall(callId)).toMatchObject({ created_at: "2026-05-01T10:00:00.000Z", finished_at: "2026-05-01T10:00:30.000Z" });
    expect(approval).toMatchObject({ created_at: "2026-05-01T10:00:00.000Z", expires_at: "2026-05-01T10:01:00.000Z" });
    expect(s.getApproval(approval.id)!.decided_at).toBe("2026-05-01T10:00:30.000Z");
    expect(s.listAudit().map((e) => e.ts)).toEqual([...Array(3).fill("2026-05-01T10:00:00.000Z"), ...Array(3).fill("2026-05-01T10:00:30.000Z")]);
    s.close();
  });

  test("the same writes give the same rows and the same audit chain, hash for hash", () => {
    const a = twin();
    const b = twin();
    expect(b.s.listAudit()).toEqual(a.s.listAudit());
    expect(b.s.listCalls(b.runId)).toEqual(a.s.listCalls(a.runId));
    expect(b.s.verifyChain()).toEqual(a.s.verifyChain());
    expect(a.s.verifyChain().ok).toBe(true);
    a.s.close();
    b.s.close();
  });

  test("a held call expires by the given clock, not by the system clock", () => {
    let at = Date.parse("2026-05-01T10:00:00.000Z");
    const s = new Store(":memory:", card, { now: () => new Date(at) });
    const runId = s.startRun({ agent: "bot", customer: "test", mode: "enforce" });
    const callId = s.recordCall({ runId, step: 1, tool: "create_refund", args: {}, verdict: hold, status: "decided" });
    const approval = s.createApproval({ callId, runId, agent: "bot", tool: "create_refund", args: {}, verdict: hold, timeoutS: 60 });
    expect(s.expireStale()).toEqual([]);
    at += 60_000;
    expect(s.expireStale()).toEqual([approval.id]);
    s.close();
  });

  test("without options the ids are random and the time is now", () => {
    const { runId } = oneCall();
    expect(runId).toMatch(/^run_[0-9a-f]{8}$/);
    expect(Math.abs(Date.parse(store.getRun(runId)!.started_at) - Date.now())).toBeLessThan(5000);
  });
});
