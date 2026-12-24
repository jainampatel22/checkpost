// The gateway with a plain function standing in for the real tool, so every failure can be staged.
// The rule in all of them: when something the gateway depends on breaks, the call does not go through.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { Gateway, Store, makeRedactor, type Call, type GatewayOptions, type Policy, type ToolResult } from "../src/index.ts";
import { shop } from "./policies.ts";

let store: Store;
let sent: Call[];
let runId: string;

beforeEach(() => {
  store = new Store(":memory:");
  sent = [];
});
afterEach(() => {
  try {
    store.close();
  } catch {}
});

function gateway(policy: Policy, extra: Partial<GatewayOptions> = {}): Gateway {
  runId = store.startRun({ agent: "bot", customer: policy.customer, mode: policy.mode });
  return new Gateway({
    policy, agent: "bot", store, runId, pollMs: 10,
    forward: async (call) => {
      sent.push(call);
      return { content: [{ type: "text", text: `ran ${call.tool} for card 4111 1111 1111 1111` }] };
    },
    ...extra,
  });
}

const text = (r: ToolResult) => (r.content as { text: string }[])[0]!.text;
const refund = (amount: number): Call => ({ tool: "create_refund", args: { amount } });
const pending = () => store.listApprovals("pending")[0];
/** Answer the next held call as soon as it shows up. */
async function answerNext(answer: Parameters<Store["decideApproval"]>[1]) {
  while (!pending()) await new Promise((r) => setTimeout(r, 5));
  store.decideApproval(pending()!.id, answer);
}

describe("the three decisions", () => {
  test("allow: forwarded once, result returned and logged", async () => {
    const g = gateway(shop());
    const r = await g.call({ tool: "get_order", args: { order_id: "A" } });
    expect(r.isError).toBeUndefined();
    expect(sent).toEqual([{ tool: "get_order", args: { order_id: "A" } }]);
    expect(store.listCalls(runId)[0]).toMatchObject({ decision: "allow", status: "forwarded", forwarded: true });
  });

  test("deny: an error result that says what was blocked, why, and not to retry", async () => {
    const r = await gateway(shop()).call(refund(99999));
    expect(r.isError).toBe(true);
    expect(text(r)).toBe("Blocked by checkpost: No refund above 20,000 from the bot (reason: rule). The call was not run. Do not retry it.");
    expect(sent).toEqual([]);
    expect(store.listCalls(runId)[0]).toMatchObject({ decision: "deny", status: "blocked", forwarded: false });
  });

  test("hold, approved: forwarded once, after the approval", async () => {
    const g = gateway(shop());
    const call = g.call(refund(900));
    await new Promise((r) => setTimeout(r, 40));
    expect(sent).toEqual([]); // still waiting
    expect(store.listCalls(runId)[0]!.status).toBe("waiting");
    await answerNext({ approve: true, by: "meera" });
    expect((await call).isError).toBeUndefined();
    expect(sent).toEqual([refund(900)]);
    expect(store.listCalls(runId)[0]).toMatchObject({ decision: "hold", status: "forwarded", forwarded: true });
  });

  test("hold, rejected: never forwarded, and the note reaches the agent", async () => {
    const g = gateway(shop());
    const [r] = await Promise.all([g.call(refund(900)), answerNext({ approve: false, note: "wrong order" })]);
    expect(text(r)).toBe('Blocked by checkpost: "create_refund" needed approval and a person rejected it (wrong order). The call was not run. Do not retry it.');
    expect(sent).toEqual([]);
    expect(store.listCalls(runId)[0]).toMatchObject({ status: "rejected", forwarded: false });
  });

  test("hold, edited: forwarded with the edited arguments; an edit the policy denies is refused", async () => {
    const g = gateway(shop());
    const [ok] = await Promise.all([g.call({ tool: "create_refund", args: { amount: 900, order_id: "A" } }), answerNext({ approve: true, edit: { amount: 650 } })]);
    expect(ok.isError).toBeUndefined();
    expect(sent).toEqual([{ tool: "create_refund", args: { amount: 650, order_id: "A" } }]);
    expect(store.listCalls(runId)[0]).toMatchObject({ args: { amount: 900, order_id: "A" }, sent_args: { amount: 650, order_id: "A" } });

    const [refused] = await Promise.all([g.call(refund(901)), answerNext({ approve: true, edit: { amount: 25000 } })]);
    expect(text(refused)).toMatch(/was approved, but it can no longer go through: No refund above 20,000 from the bot \(reason: rule\)/);
    expect(sent.length).toBe(1);
    expect(store.listCalls(runId)[1]).toMatchObject({ status: "refused", forwarded: false });
  });

  test("progress is reported while a held call waits", async () => {
    const g = gateway(shop());
    const seen: string[] = [];
    const call = g.call(refund(900), { progress: (_e, total, message) => seen.push(`${total}: ${message}`) });
    await new Promise((r) => setTimeout(r, 60));
    await answerNext({ approve: false });
    await call;
    expect(seen.length).toBeGreaterThanOrEqual(2);
    expect(seen[0]).toMatch(/^120: Waiting for a person to approve ap_/);
  });

  test("results are redacted on the way back and in the log", async () => {
    const p = shop({ redact: [{ name: "card", pattern: "\\b\\d{4} \\d{4} \\d{4} \\d{4}\\b" }] });
    store.close();
    store = new Store(":memory:", makeRedactor(p.redact));
    const r = await gateway(p).call({ tool: "get_order", args: { card: "5500 0000 0000 0004" } });
    expect(text(r)).toBe("ran get_order for card [redacted:card]");
    expect(sent[0]!.args).toEqual({ card: "5500 0000 0000 0004" }); // the tool still gets the real value
    expect(JSON.stringify(store.listCalls(runId))).not.toMatch(/\d{4} \d{4}/);
  });
});

describe("budgets are checked again when a person approves", () => {
  test("two held refunds that fit alone but not together: the second approval is refused", async () => {
    const g = gateway(shop());
    const first = g.call(refund(3000));
    const second = g.call(refund(2500));
    while (store.listApprovals("pending").length < 2) await new Promise((r) => setTimeout(r, 5));
    const [a, b] = store.listApprovals("pending");
    store.decideApproval(a!.id, { approve: true });
    expect((await first).isError).toBeUndefined();
    store.decideApproval(b!.id, { approve: true });
    expect(text(await second)).toMatch(/was approved, but it can no longer go through: Budget "refunds-per-day" has used 3000 of 5000 per day; this call adds 2500 \(reason: budget\)/);
    expect(sent).toEqual([refund(3000)]);
  });

  test("a per-day budget is booked against the day in the policy's time zone", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-03-10T20:00:00Z") }); // 01:30 on the 11th in India
    try {
      await gateway(shop({ timezone: "Asia/Kolkata" })).call(refund(400));
      expect(store.dayUsage("2026-03-11")).toEqual({ "refunds-per-day": 400 });
      expect(store.dayUsage("2026-03-10")).toEqual({});
      await gateway(shop()).call(refund(300)); // no timezone in the policy: UTC
      expect(store.dayUsage("2026-03-10")).toEqual({ "refunds-per-day": 300 });
    } finally {
      vi.useRealTimers();
    }
  });

  test("a day's budget does not carry into the next day in the policy's time zone", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-03-10T18:00:00Z") }); // 23:30 on the 10th in India
    try {
      const p = shop({ timezone: "Asia/Kolkata", budgets: [{ name: "refunds-per-day", tool: "create_refund", field: "amount", max: 500, per: "day" }] });
      const g = gateway(p);
      expect((await g.call(refund(400))).isError).toBeUndefined();
      expect(text(await g.call(refund(200)))).toMatch(/reason: budget/); // 400 + 200 on the same Indian day
      vi.setSystemTime(new Date("2026-03-10T19:00:00Z")); // 00:30 on the 11th in India, still the 10th in UTC
      expect((await g.call(refund(200))).isError).toBeUndefined();
      expect(sent).toEqual([refund(400), refund(200)]);
    } finally {
      vi.useRealTimers();
    }
  });

  test("a per-day budget is shared with other runs on the same store", async () => {
    const first = gateway(shop());
    await first.call(refund(400));
    await first.call(refund(450));
    const second = gateway(shop()); // a new run, same store, same day
    const [held] = await Promise.all([second.call(refund(4000)), answerNext({ approve: true })]);
    expect(held.isError).toBeUndefined(); // 850 + 4000
    expect(text(await second.call(refund(200)))).toMatch(/reason: budget/); // 4850 + 200
    expect((await second.call(refund(150))).isError).toBeUndefined(); // 5000 exactly
    expect(sent.map((c) => c.args.amount)).toEqual([400, 450, 4000, 150]);
  });
});

describe("a given clock", () => {
  test("a per-day budget is booked on the day the given clock says", async () => {
    const p = shop({ budgets: [{ name: "refunds-per-day", tool: "create_refund", field: "amount", max: 500, per: "day" }] });
    let at = new Date("2026-03-10T23:59:00.000Z");
    const g = gateway(p, { now: () => at });
    expect((await g.call(refund(300))).isError).toBeUndefined();
    expect(store.dayUsage("2026-03-10")).toEqual({ "refunds-per-day": 300 });
    expect(text(await g.call(refund(300)))).toContain("refunds-per-day");
    at = new Date("2026-03-11T00:01:00.000Z");
    expect((await g.call(refund(300))).isError).toBeUndefined();
    expect(store.dayUsage("2026-03-11")).toEqual({ "refunds-per-day": 300 });
  });
});

describe("shadow mode", () => {
  test("everything is forwarded, nothing waits, and the log shows what enforce mode would have done", async () => {
    const g = gateway(shop({ mode: "shadow" }));
    const results = [await g.call(refund(99999)), await g.call(refund(900)), await g.call({ tool: "nope", args: {} }), await g.call({ tool: "get_order", args: {} })];
    expect(results.every((r) => !r.isError)).toBe(true);
    expect(sent.length).toBe(4);
    expect(store.listApprovals()).toEqual([]);
    expect(store.listCalls(runId).map((c) => `${c.decision}/${c.reason}/${c.status}`)).toEqual([
      "deny/rule/forwarded", "deny/budget/forwarded", "deny/unknown_tool/forwarded", "allow/effect_default/forwarded",
    ]);
  });
});

describe("fail closed", () => {
  const refused = /^checkpost did not run "get_order" because .*Nothing was sent to the tool\. Do not retry it/;

  test("the audit log cannot be written: not forwarded", async () => {
    const g = gateway(shop());
    store.audit = () => {
      throw new Error("disk is full");
    };
    const r = await g.call({ tool: "get_order", args: {} });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(refused);
    expect(text(r)).toContain("it could not write its log (disk is full)");
    expect(sent).toEqual([]);
  });

  test("the pinned definitions cannot be read: not forwarded", async () => {
    const g = gateway(shop(), {
      toolChanged: () => {
        throw new Error("checkpost.lock.json is not a checkpost lock file");
      },
    });
    const r = await g.call({ tool: "get_order", args: {} });
    expect(text(r)).toMatch(refused);
    expect(text(r)).toContain("it could not check the call");
    expect(sent).toEqual([]);
  });

  test("the policy on disk is no longer the one that was loaded: not forwarded, and the reason is logged once", async () => {
    let problem: string | null = null;
    const g = gateway(shop(), { policyProblem: () => problem });
    expect((await g.call({ tool: "get_order", args: {} })).isError).toBeUndefined();
    problem = "the policy file changed since this gateway started, and it has to be restarted to apply the new policy";
    const r = await g.call({ tool: "get_order", args: { order_id: "x" } });
    expect(text(r)).toBe('checkpost did not run "get_order" because the policy file changed since this gateway started, and it has to be restarted to apply the new policy. Nothing was sent to the tool. Do not retry it; tell a person the gateway needs attention.');
    await g.call(refund(100));
    expect(sent.length).toBe(1);
    expect(store.listAudit(runId).filter((e) => e.kind === "policy_changed").length).toBe(1);
    problem = null; // the file is back to the loaded policy
    expect((await g.call({ tool: "get_order", args: { order_id: "y" } })).isError).toBeUndefined();
  });

  test("the policy changes while a call waits for a person: the approval does not send it", async () => {
    let problem: string | null = null;
    const g = gateway(shop(), { policyProblem: () => problem });
    const held = g.call(refund(900));
    while (!pending()) await new Promise((r) => setTimeout(r, 5));
    problem = "the policy file is no longer valid (tools: Required), and this gateway will not keep running on the copy it read at startup";
    store.decideApproval(pending()!.id, { approve: true });
    expect(text(await held)).toMatch(/did not run "create_refund" because the policy file is no longer valid/);
    expect(sent).toEqual([]);
    expect(store.listCalls(runId)[0]).toMatchObject({ status: "failed", forwarded: false });
  });

  test("the policy check itself throws: not forwarded", async () => {
    const g = gateway(shop(), { policyProblem: () => { throw new Error("EACCES"); } });
    expect(text(await g.call({ tool: "get_order", args: {} }))).toContain("the policy file could not be checked (EACCES)");
    expect(sent).toEqual([]);
  });

  test("the store is gone: not forwarded", async () => {
    const g = gateway(shop());
    store.close();
    const r = await g.call({ tool: "get_order", args: {} });
    expect(text(r)).toMatch(refused);
    expect(sent).toEqual([]);
  });

  test("the store breaks between the decision and the forward: not forwarded", async () => {
    const g = gateway(shop());
    const update = store.updateCall.bind(store);
    store.updateCall = (id, kind, change) => {
      if (kind === "call_forwarded") throw new Error("database is locked");
      update(id, kind, change);
    };
    const r = await g.call(refund(100));
    expect(text(r)).toContain("it could not write its log (database is locked)");
    expect(sent).toEqual([]);
    expect(store.dayUsage(new Date().toISOString().slice(0, 10))).toEqual({}); // the budget booking was rolled back with it
    expect(store.listCalls(runId)[0]).toMatchObject({ status: "failed", forwarded: false });
  });

  test("the tool server is down: not forwarded, and the agent is told", async () => {
    const g = gateway(shop(), { upstreamAlive: () => false });
    const r = await g.call({ tool: "get_order", args: {} });
    expect(text(r)).toMatch(refused);
    expect(text(r)).toContain("the tool server behind it is not running");
    expect(sent).toEqual([]);
    expect(store.listCalls(runId)[0]).toMatchObject({ status: "failed", forwarded: false });
  });

  test("the tool server dies mid-call: an error, never a made-up result", async () => {
    const g = gateway(shop(), {
      forward: async () => {
        throw new Error("Connection closed");
      },
    });
    const r = await g.call({ tool: "get_order", args: {} });
    expect(r.isError).toBe(true);
    expect(text(r)).toBe('checkpost sent "get_order" to the tool but got no answer (Connection closed). It may or may not have run. Do not retry it; ask a person to check.');
    expect(store.listCalls(runId)[0]).toMatchObject({ status: "failed", forwarded: true, error: "Connection closed" });
  });

  test("nobody answers before approval.timeout_s: not forwarded", async () => {
    const g = gateway(shop({ approval: { timeout_s: 0.08 } }));
    const started = Date.now();
    const r = await g.call(refund(900));
    expect(Date.now() - started).toBeGreaterThanOrEqual(75);
    expect(text(r)).toBe('Blocked by checkpost: "create_refund" needed approval and nobody approved it within 0.08 seconds. The call was not run. Do not retry it.');
    expect(sent).toEqual([]);
    expect(store.listApprovals()[0]!.status).toBe("timeout");
    expect(store.listCalls(runId)[0]).toMatchObject({ status: "timeout", forwarded: false });
    expect(() => store.decideApproval(store.listApprovals()[0]!.id, { approve: true })).toThrow(/already timeout/); // too late
  });

  test("the approval cannot be created: not forwarded", async () => {
    const g = gateway(shop());
    store.createApproval = () => {
      throw new Error("no space left");
    };
    const r = await g.call(refund(900));
    expect(text(r)).toContain("it could not reach a person for approval (no space left)");
    expect(sent).toEqual([]);
  });

  test("the store breaks while a call is held: not forwarded, even if a person would have approved", async () => {
    const g = gateway(shop());
    const call = g.call(refund(900));
    while (!pending()) await new Promise((r) => setTimeout(r, 5));
    store.decideApproval(pending()!.id, { approve: true });
    store.getApproval = () => {
      throw new Error("disk I/O error");
    };
    expect(text(await call)).toContain("it could not reach a person for approval (disk I/O error)");
    expect(sent).toEqual([]);
  });

  test("an approval row that vanished is not an approval", async () => {
    const g = gateway(shop());
    const call = g.call(refund(900));
    while (!pending()) await new Promise((r) => setTimeout(r, 5));
    store.getApproval = () => null;
    expect((await call).isError).toBe(true);
    expect(sent).toEqual([]);
  });

  test("the agent cancels a held call: the approval is closed and nothing is forwarded later", async () => {
    const g = gateway(shop());
    const abort = new AbortController();
    const call = g.call(refund(900), { signal: abort.signal });
    while (!pending()) await new Promise((r) => setTimeout(r, 5));
    const id = pending()!.id;
    abort.abort();
    expect(text(await call)).toContain("the request was cancelled while it waited for approval");
    expect(() => store.decideApproval(id, { approve: true })).toThrow(/already cancelled/);
    expect(sent).toEqual([]);
  });

  test("the result cannot be logged after the tool ran: the result is withheld and the agent is told it ran", async () => {
    const g = gateway(shop());
    const update = store.updateCall.bind(store);
    store.updateCall = (id, kind, change) => {
      if (kind === "call_finished") throw new Error("disk is full");
      update(id, kind, change);
    };
    const r = await g.call({ tool: "get_order", args: {} });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/"get_order" ran, but checkpost could not log its result/);
    expect(sent.length).toBe(1);
  });
});
