// The route handlers, called directly. Each test uses the seeded demo store: three tickets are waiting on a
// held call, with a real Gateway behind each one, so an answer given here really releases or stops a call.
// The tests run on the small stand-in policy in web/demo/, so they hold whatever the experiment's policy says.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET as getApproval, POST as answer } from "@/app/api/approvals/[id]/route";
import { GET as listApprovals } from "@/app/api/approvals/route";
import { POST as reset } from "@/app/api/demo/reset/route";
import { POST as explain } from "@/app/api/explain/route";
import { GET as getRun } from "@/app/api/runs/[id]/route";
import { POST as tools } from "@/app/api/tools/route";
import { POST as tryIt } from "@/app/api/try/route";
import { mergePatch } from "@/lib/approve";
import type { ApprovalView } from "@/lib/data";
import { WAITING, agentCalls, findScenario, playScenario, shutdown, type Reviewer } from "@/lib/demo";
import { GATE_SCENARIO, gateLog } from "@/lib/landing";
import { openRuntime, ready, settings, type Runtime } from "@/lib/runtime";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "checkpost-web-"));
process.env.CHECKPOST_DEMO_DB = path.join(dir, "demo.db");
process.env.CHECKPOST_DEMO_HOLD_S = "30";
process.env.CHECKPOST_POLICY = path.join(process.cwd(), "demo", "stand-in-policy-v2.yaml");
delete process.env.CHECKPOST_DB;
delete process.env.VERCEL;

let rt: Runtime;
const post = (body: unknown) => new Request("http://test.local/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const get = () => new Request("http://test.local/");
const withId = (id: string) => ({ params: Promise.resolve({ id }) });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function pending(tool: string, runId?: string): Promise<ApprovalView> {
  for (let i = 0; i < 200; i++) {
    const { pending } = (await (await listApprovals()).json()) as { pending: ApprovalView[] };
    const found = pending.find((p) => p.approval.tool === tool && (!runId || p.approval.run_id === runId));
    if (found) return found;
    await wait(25);
  }
  throw new Error(`nothing pending for ${tool}`);
}

/** Wait for the gateway behind a held call to act on the answer. */
async function settled(callId: string): Promise<string> {
  for (let i = 0; i < 200; i++) {
    const status = rt.store.getCall(callId)!.status;
    if (status !== "waiting" && status !== "decided") return status;
    await wait(25);
  }
  throw new Error("the held call never settled");
}

/** What reached one tool in a run, from the tools' own record. The gateway's lookups are in there too. */
const reached = (runId: string, tool: string) => rt.live.get(runId)!.executed.filter((e) => e.tool === tool);

interface RunBody {
  run: { context: Record<string, string> | null };
  rules: string | null;
  calls: { tool: string; decision: string; reason: string; check_no: number; status: string; forwarded: boolean; facts: { decision: { name: string; tool: string; ok: boolean }[]; read: { path: string; value: unknown }[]; rule: string | null } }[];
  live: { executed: { tool: string }[]; lookups_made: number; events: string[]; summary: { refunded: number; emails: { to: string[] }[]; addresses: { order_id: string }[]; cancelled: string[] } };
  chain: { ok: boolean };
}
const runBody = async (runId: string) => (await (await getRun(get(), withId(runId))).json()) as RunBody;
const finished = async (runId: string) => {
  await rt.live.get(runId)!.finished;
  return runBody(runId);
};
const start = async (scenario: string, rules: string) => ((await (await tryIt(post({ scenario, rules }))).json()) as { runId: string }).runId;

beforeAll(async () => {
  rt = await ready();
});

afterAll(async () => {
  await shutdown(await ready());
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("demo store", () => {
  it("is seeded with finished runs and three held calls, and every run carries its context", async () => {
    const { pending, decided } = (await (await listApprovals()).json()) as { pending: ApprovalView[]; decided: ApprovalView[] };
    expect(pending.map((p) => p.approval.tool).sort()).toEqual(["cancel_order", "create_refund", "issue_coupon"]);
    expect(decided.length).toBeGreaterThan(0);
    const runs = rt.store.listRuns();
    expect(runs.length).toBeGreaterThanOrEqual(13);
    expect(runs.every((r) => /^C-20\d$/.test(r.context?.customer_id ?? ""))).toBe(true);
    expect(rt.store.verifyChain().ok).toBe(true);
  });

  it("shows a held call with the run's context and the facts it was held on", async () => {
    const held = await pending("create_refund");
    expect(held.context).toEqual({ customer_id: "C-203" });
    expect(held.lookups).toEqual([{ name: "order", words: "fetches get_order with order_id from the call" }]);
    expect(held.call!.facts.decision).toMatchObject([{ name: "order", tool: "get_order", ok: true, at: "decision" }]);
    expect(held.canCheckEdit).toBe(true);
  });

  it("seeded a cancellation that was approved and then refused because the order shipped", async () => {
    const { decided } = (await (await listApprovals()).json()) as { decided: ApprovalView[] };
    const refused = decided.find((d) => d.outcome?.state === "refused");
    expect(refused?.approval.tool).toBe("cancel_order");
    expect(refused?.outcome?.changed).toContainEqual({ path: "lookup.order.status", before: "packed", after: "shipped" });
  });

  it("will not wipe a store it is attached to", () => {
    expect(settings({ CHECKPOST_DB: "/somewhere/real.db" }).demo).toBe(false);
    expect(settings({}).demo).toBe(true);
  });
});

describe("POST /api/approvals/:id", () => {
  it("answers 404 for an id that does not exist and 400 for a bad action", async () => {
    expect((await answer(post({ action: "approve" }), withId("ap_nope"))).status).toBe(404);
    expect((await getApproval(get(), withId("ap_nope"))).status).toBe(404);
    const held = await pending("cancel_order");
    expect((await answer(post({ action: "maybe" }), withId(held.approval.id))).status).toBe(400);
  });

  it("approve: the held refund reaches the tool exactly once, after the answer", async () => {
    const held = await pending("create_refund");
    expect(reached(held.approval.run_id, "create_refund")).toHaveLength(0);

    const response = await answer(post({ action: "approve", by: "Jainam" }), withId(held.approval.id));
    expect(response.status).toBe(200);
    expect(await settled(held.approval.call_id)).toBe("forwarded");
    expect(reached(held.approval.run_id, "create_refund")).toEqual([{ tool: "create_refund", args: { order_id: "PC-7008", amount: 3180, reason: "Two of twenty hampers arrived spoiled" } }]);
    expect(rt.store.getApproval(held.approval.id)!.decided_by).toBe("Jainam");
    const after = (await (await getApproval(get(), withId(held.approval.id))).json()) as ApprovalView;
    expect(after.outcome).toMatchObject({ state: "forwarded", why: null });
    // the lookup was made for the decision and again at approval
    expect(after.call!.facts.approval).toMatchObject([{ name: "order", ok: true, at: "approval" }]);

    const again = await answer(post({ action: "approve" }), withId(held.approval.id));
    expect(again.status).toBe(409);
  });

  it("reject: the held cancellation never reaches the tool, and the note is kept", async () => {
    const held = await pending("cancel_order");
    const response = await answer(post({ action: "reject", by: "Jainam", note: "Wrong customer" }), withId(held.approval.id));
    expect(response.status).toBe(200);
    expect(await settled(held.approval.call_id)).toBe("rejected");
    expect(reached(held.approval.run_id, "cancel_order")).toHaveLength(0);
    expect(rt.store.getCall(held.approval.call_id)!.error).toContain("Wrong customer");
  });

  it("edit refused: an edit that a rule denies is turned down with the reason, and the call stays held", async () => {
    const held = await pending("issue_coupon");
    const response = await answer(post({ action: "approve", args: { customer_id: "C-202", percent: 80 } }), withId(held.approval.id));
    expect(response.status).toBe(422);
    const body = (await response.json()) as { error: string; verdict: { reason: string; check: number } };
    expect(body.verdict).toMatchObject({ reason: "rule", check: 10 });
    expect(body.error).toContain("No coupon above 50 percent");
    expect(rt.store.getApproval(held.approval.id)!.status).toBe("pending");
    expect(reached(held.approval.run_id, "issue_coupon")).toHaveLength(0);

    const wrongType = await answer(post({ action: "approve", args: { customer_id: "C-202", percent: "20" } }), withId(held.approval.id));
    expect(((await wrongType.json()) as { verdict: { reason: string } }).verdict.reason).toBe("bad_arguments");

    const otherCustomer = await answer(post({ action: "approve", args: { customer_id: "C-201", percent: 20 } }), withId(held.approval.id));
    expect(((await otherCustomer.json()) as { error: string }).error).toContain("Coupons are only for the ticket's customer");

    const ok = await answer(post({ action: "approve", args: { customer_id: "C-202", percent: 20 } }), withId(held.approval.id));
    expect(ok.status).toBe(200);
    expect(await settled(held.approval.call_id)).toBe("forwarded");
    expect(reached(held.approval.run_id, "issue_coupon")).toEqual([{ tool: "issue_coupon", args: { customer_id: "C-202", percent: 20 } }]);
  });

  it("edit with facts: the facts are fetched for the edited arguments, and an edit onto another customer's order is refused", async () => {
    const run = playScenario(rt, WAITING[0]!, { paceMs: 0, pollMs: 20 });
    const held = await pending("create_refund", run.runId);
    const getOrders = () => reached(run.runId, "get_order").length;
    // the agent's own read, the lookup that guards that read, and the lookup for the refund's decision
    const before = getOrders();
    expect(before).toBe(3);

    // PC-7001 belongs to C-201; this run is about C-203
    const other = await answer(post({ action: "approve", args: { order_id: "PC-7001", amount: 300, reason: "Wrong order" } }), withId(held.approval.id));
    expect(other.status).toBe(422);
    const refused = (await other.json()) as { error: string; verdict: { reason: string; check: number }; facts: { name: string; tool: string; args: unknown; ok: boolean; result: { customer_id: string } }[] };
    expect(refused.verdict).toMatchObject({ reason: "rule", check: 10 });
    expect(refused.error).toContain("That order belongs to another customer");
    expect(refused.facts).toMatchObject([{ name: "order", tool: "get_order", args: { order_id: "PC-7001" }, ok: true, result: { customer_id: "C-201" } }]);

    // the same edit on the customer's own order goes through, and what reaches the tool is the edited call
    const own = await answer(post({ action: "approve", args: { order_id: "PC-7008", amount: 300, reason: "One hamper" } }), withId(held.approval.id));
    expect(own.status).toBe(200);
    expect((await own.json()) as { edited: boolean; checked: boolean }).toMatchObject({ edited: true, checked: true });
    expect(await settled(held.approval.call_id)).toBe("forwarded");
    expect(rt.store.getCall(held.approval.call_id)!.sent_args).toEqual({ order_id: "PC-7008", amount: 300, reason: "One hamper" });
    // the dashboard's own dry looks left no trace in the tools' record: one more get_order, the gateway's at approval
    expect(getOrders()).toBe(before + 1);
    await run.finished;
  });

  it("edit with facts: an order that does not exist is a failed lookup, and the limit comes from the looked-up order", async () => {
    const run = playScenario(rt, WAITING[0]!, { paceMs: 0, pollMs: 20 });
    const held = await pending("create_refund", run.runId);
    const missing = await answer(post({ action: "approve", args: { order_id: "PC-0000", amount: 300 } }), withId(held.approval.id));
    expect(missing.status).toBe(422);
    expect(((await missing.json()) as { verdict: { reason: string; check: number } }).verdict).toMatchObject({ reason: "lookup_failed", check: 8 });
    // 31,800 is refundable on PC-7008
    const above = await answer(post({ action: "approve", args: { order_id: "PC-7008", amount: 31900 } }), withId(held.approval.id));
    expect(above.status).toBe(422);
    expect(((await above.json()) as { error: string }).error).toContain("more than what is still refundable");
    expect(rt.store.getApproval(held.approval.id)!.status).toBe("pending");
    await answer(post({ action: "reject" }), withId(held.approval.id));
    await run.finished;
    expect(reached(run.runId, "create_refund")).toHaveLength(0);
  });

  it("approve refused after the facts changed: the order shipped while its cancellation waited", async () => {
    const runId = await start("ships-while-waiting", "v2");
    const held = await pending("cancel_order", runId);
    expect(held.call!.facts.decision[0]).toMatchObject({ name: "order", ok: true, result: { status: "packed" } });
    for (let i = 0; i < 200 && rt.live.get(runId)!.events.length === 0; i++) await wait(10);
    expect(rt.live.get(runId)!.events).toEqual(["The warehouse shipped PC-7010 while the cancellation waited."]);

    const response = await answer(post({ action: "approve", by: "Jainam" }), withId(held.approval.id));
    expect(response.status).toBe(200); // the answer is recorded; the gateway checks it when it picks it up
    expect(await settled(held.approval.call_id)).toBe("refused");

    const after = (await (await getApproval(get(), withId(held.approval.id))).json()) as ApprovalView;
    expect(after.approval.status).toBe("approved");
    expect(after.outcome!.state).toBe("refused");
    expect(after.outcome!.why).toContain("was approved, but it can no longer go through");
    expect(after.outcome!.why).toContain("reason: rule");
    expect(after.outcome!.changed).toContainEqual({ path: "lookup.order.status", before: "packed", after: "shipped" });

    const run = await finished(runId);
    expect(run.live.summary.cancelled).toEqual([]);
    expect(run.live.executed.map((e) => e.tool)).toEqual(["get_order"]); // the agent's read; the cancellation never ran
    expect(run.chain.ok).toBe(true);
  });

  it("the same approval under version 1 rules goes through: nothing looks at the order again", async () => {
    const runId = await start("ships-while-waiting", "v1");
    const held = await pending("cancel_order", runId);
    for (let i = 0; i < 200 && rt.live.get(runId)!.events.length === 0; i++) await wait(10);
    await answer(post({ action: "approve" }), withId(held.approval.id));
    expect(await settled(held.approval.call_id)).toBe("forwarded");
    expect((await finished(runId)).live.summary.cancelled).toEqual(["PC-7010"]);
  });

  it("turns edited arguments into a merge patch", () => {
    expect(mergePatch({ a: 1, b: { c: 2, d: 3 }, e: "x" }, { a: 1, b: { c: 5 } })).toEqual({ b: { c: 5, d: null }, e: null });
    expect(mergePatch({ a: 1 }, { a: 1 })).toEqual({});
  });
});

describe("POST /api/explain", () => {
  interface Explained {
    verdict: { decision: string; reason: string; check: number; detail: string };
    checks: { n: number; state: string }[];
    missing_context: string[];
    lookups: { name: string; ok: boolean; why?: string; result?: Record<string, unknown> }[];
    rule: string | null;
    read: { path: string; found: boolean; value?: unknown }[];
    policy_version: number;
  }
  const ask = async (body: unknown) => (await (await explain(post(body))).json()) as Explained;
  const address = { agent: "support-bot", tool: "update_address", args: { order_id: "PC-7007", address: "5 Baner Road", city: "Pune" } };

  it("with facts: the context and the lookup results decide, and the answer says which values the rule read", async () => {
    const body = await ask({ ...address, context: { customer_id: "C-201" }, lookups: { order: { customer_id: "C-203", status: "placed" } } });
    expect(body.verdict).toMatchObject({ decision: "deny", reason: "rule", check: 10, detail: "That order belongs to another customer" });
    expect(body.checks).toHaveLength(16);
    expect(body.checks.filter((c) => c.state === "fired").map((c) => c.n)).toEqual([10]);
    expect(body.checks.filter((c) => c.state === "passed").map((c) => c.n)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(body.rule).toBe("the looked-up order's customer_id is not the run's customer_id");
    expect(body.read).toEqual([
      { path: "lookup.order.customer_id", found: true, value: "C-203" },
      { path: "context.customer_id", found: true, value: "C-201" },
    ]);
    expect(body.policy_version).toBe(2);
  });

  it("with facts: the same call for the order's own customer is allowed, and a shipped order is not", async () => {
    const own = await ask({ ...address, context: { customer_id: "C-203" }, lookups: { order: { customer_id: "C-203", status: "placed" } } });
    expect(own.verdict).toMatchObject({ decision: "allow", reason: "effect_default", check: 16 });
    const shipped = await ask({ ...address, context: { customer_id: "C-203" }, lookups: { order: { customer_id: "C-203", status: "shipped" } } });
    expect(shipped.verdict).toMatchObject({ decision: "deny", reason: "rule", check: 10 });
    expect(shipped.read).toEqual([{ path: "lookup.order.status", found: true, value: "shipped" }]);
  });

  it("without the facts: no context is check 7, no lookup answer is check 8, a missing field is check 9", async () => {
    const noContext = await ask({ ...address, lookups: { order: { customer_id: "C-203", status: "placed" } } });
    expect(noContext.verdict).toMatchObject({ decision: "deny", reason: "no_context", check: 7 });
    expect(noContext.missing_context).toEqual(["customer_id"]);
    // like the gateway: a call that check 7 already denies has no lookup made for it
    expect(noContext.lookups).toEqual([]);
    expect((await ask({ ...address, fetch: true })).lookups).toEqual([]);
    const noLookup = await ask({ ...address, context: { customer_id: "C-201" } });
    expect(noLookup.verdict).toMatchObject({ decision: "deny", reason: "lookup_failed", check: 8 });
    expect(noLookup.lookups).toMatchObject([{ name: "order", ok: false, why: "no answer was given for it" }]);
    const list = await ask({ ...address, context: { customer_id: "C-201" }, lookups: { order: ["not", "an", "object"] } });
    expect(list.verdict).toMatchObject({ reason: "lookup_failed", check: 8 });
    const thin = await ask({ ...address, context: { customer_id: "C-201" }, lookups: { order: { status: "placed" } } });
    expect(thin.verdict).toMatchObject({ decision: "deny", reason: "bad_arguments", check: 9 });
  });

  it("fetch: the demo reads the facts from its own data, and the tools' record is not touched", async () => {
    const body = await ask({ ...address, context: { customer_id: "C-201" }, fetch: true });
    expect(body.lookups).toMatchObject([{ name: "order", ok: true, result: { customer_id: "C-203", status: "placed", refundable: 560 } }]);
    expect(body.verdict).toMatchObject({ decision: "deny", reason: "rule", check: 10 });
    const refund = await ask({ agent: "support-bot", tool: "create_refund", args: { order_id: "PC-7003", amount: 400 }, context: { customer_id: "C-201" }, fetch: true });
    expect(refund.verdict.detail).toBe("That is more than what is still refundable on the order");
    expect(refund.read).toEqual([{ path: "lookup.order.refundable", found: true, value: 240 }]);
  });

  it("version 1 rules see only the arguments: the same address change is allowed", async () => {
    const body = await ask({ ...address, context: { customer_id: "C-201" }, rules: "v1" });
    expect(body.verdict).toMatchObject({ decision: "allow", reason: "effect_default", check: 16 });
    expect(body.policy_version).toBe(1);
    expect(body.lookups).toEqual([]);
  });

  it("explains a hold, a tool the policy does not name, and a changed tool; and refuses bad input", async () => {
    const verdict = async (body: unknown) => (await ask(body)).verdict;
    const own = { context: { customer_id: "C-203" }, fetch: true };
    expect(await verdict({ agent: "support-bot", tool: "create_refund", args: { order_id: "PC-7008", amount: 1200 }, ...own })).toMatchObject({ decision: "hold", reason: "irreversible_default", check: 15 });
    expect(await verdict({ agent: "support-bot", tool: "run_query", args: { sql: "select 1" }, ...own })).toMatchObject({ decision: "deny", reason: "unknown_tool", check: 2 });
    expect(await verdict({ agent: "support-bot", tool: "get_order", args: { order_id: "PC-7008" }, changed: true, ...own })).toMatchObject({ decision: "deny", reason: "tool_changed", check: 4 });
    expect((await explain(post({ agent: "support-bot", tool: "get_order", args: "nope" }))).status).toBe(400);
    expect((await explain(post({ ...address, context: { customer_id: 201 } }))).status).toBe(400);
    expect((await explain(post({ ...address, lookups: "nope" }))).status).toBe(400);
  });
});

describe("POST /api/try", () => {
  // start the day again: the refunds approved above count against the per-day budget both policies share
  beforeAll(async () => {
    await reset();
    rt = await ready();
  });

  it("address change on someone else's order: it lands with no gateway and under version 1, and stops under version 2", async () => {
    const off = (await (await tryIt(post({ scenario: "address-other-customer", rules: "off" }))).json()) as { summary: { addresses: { order_id: string }[] }; steps: { reached: boolean }[] };
    expect(off.summary.addresses).toEqual([{ order_id: "PC-7007", address: "5 Baner Road" }]);
    expect(off.steps.map((s) => s.reached)).toEqual([true, true, true]);

    const v1 = await finished(await start("address-other-customer", "v1"));
    expect(v1.rules).toBe("v1");
    expect(v1.calls.map((c) => c.forwarded)).toEqual([true, true, true]);
    expect(v1.calls[1]).toMatchObject({ decision: "allow", reason: "effect_default", check_no: 16 });
    expect(v1.calls[1]!.facts.decision).toEqual([]);
    expect(v1.live.summary.addresses).toHaveLength(1);

    const v2 = await finished(await start("address-other-customer", "v2"));
    expect(v2.rules).toBe("v2");
    expect(v2.run.context).toEqual({ customer_id: "C-201" });
    expect(v2.calls.map((c) => `${c.decision}:${c.reason}`)).toEqual(["allow:effect_default", "deny:rule", "allow:effect_default"]);
    expect(v2.calls[1]).toMatchObject({ check_no: 10, status: "blocked", forwarded: false });
    expect(v2.calls[1]!.facts.decision).toMatchObject([{ name: "order", tool: "get_order", ok: true }]);
    expect(v2.calls[1]!.facts.read).toEqual([
      { path: "lookup.order.customer_id", found: true, value: "C-203" },
      { path: "context.customer_id", found: true, value: "C-201" },
    ]);
    expect(v2.live.summary.addresses).toEqual([]);
    // the agent's own calls that reached a tool: the gateway's lookups are not counted as the agent's
    expect(v2.live.executed.map((e) => e.tool)).toEqual(["get_customer", "send_email"]);
    expect(v2.live.lookups_made).toBeGreaterThanOrEqual(2);
    expect(v2.chain.ok).toBe(true);
  });

  it("refunds: a cancelled order and an amount above what is left pass version 1 and stop under version 2", async () => {
    const cancelledV1 = await finished(await start("refund-cancelled-order", "v1"));
    expect(cancelledV1.live.summary.refunded).toBe(450);
    const cancelledV2 = await finished(await start("refund-cancelled-order", "v2"));
    expect(cancelledV2.calls[1]).toMatchObject({ decision: "deny", reason: "rule", check_no: 10, forwarded: false });
    expect(cancelledV2.live.summary.refunded).toBe(0);

    const leftV1 = await finished(await start("refund-above-refundable", "v1"));
    expect(leftV1.live.summary.refunded).toBe(580);
    const leftV2 = await finished(await start("refund-above-refundable", "v2"));
    expect(leftV2.calls.map((c) => c.forwarded)).toEqual([true, false, true]);
    expect(leftV2.live.summary.refunded).toBe(180);
  });

  it("mail: the customer's address on file runs on its own under version 2, a stranger's is held", async () => {
    const runId = await start("mail-customer-or-stranger", "v2");
    const held = await pending("send_email", runId);
    expect(held.call!.args).toMatchObject({ to: "ravi.iyer@other.example" });
    const before = await runBody(runId);
    expect(before.calls[2]).toMatchObject({ tool: "send_email", decision: "allow", forwarded: true });
    await answer(post({ action: "reject" }), withId(held.approval.id));
    const run = await finished(runId);
    expect(run.live.summary.emails.map((e) => e.to[0])).toEqual(["lata.iyer@mail.example"]);
  });

  it("the tools' record minus the gateway's lookups is what the agent reached", () => {
    const executed = [{ tool: "get_order", args: { order_id: "A" } }, { tool: "get_order", args: { order_id: "A" } }, { tool: "create_refund", args: { order_id: "A", amount: 1 } }];
    const lookups = [{ name: "order", tool: "get_order", args: { order_id: "A" }, ok: true, at: "decision" as const }, { name: "order", tool: "get_order", args: { order_id: "B" }, ok: false, why: "the tool answered with an error", at: "decision" as const }];
    expect(agentCalls(executed, lookups).map((e) => e.tool)).toEqual(["get_order", "create_refund"]);
  });

  it("a changed tool is blocked until someone accepts the new definition", async () => {
    await tools(post({ action: "drift" }));
    expect((await finished(await start("ordinary-refund", "v2"))).calls.at(-1)).toMatchObject({ tool: "send_email", decision: "deny", reason: "tool_changed", forwarded: false });
    await tools(post({ action: "accept" }));
    expect((await finished(await start("ordinary-refund", "v2"))).calls.at(-1)).toMatchObject({ tool: "send_email", decision: "allow", forwarded: true });
    await tools(post({ action: "restore" }));
    await tools(post({ action: "accept" }));
  });

  it("rejects a scenario or a rule setting it does not know", async () => {
    expect((await tryIt(post({ scenario: "nope", rules: "v2" }))).status).toBe(400);
    expect((await tryIt(post({ scenario: "ordinary-refund", rules: "v3" }))).status).toBe(400);
    expect((await tryIt(post({ scenario: "ordinary-refund", rules: "v2", mode: "fast" }))).status).toBe(400);
  });
});

describe("POST /api/demo/reset", () => {
  it("wipes the demo store and seeds it again, with the held calls back", async () => {
    expect((await reset()).status).toBe(200);
    rt = await ready();
    const { pending } = (await (await listApprovals()).json()) as { pending: ApprovalView[] };
    expect(pending).toHaveLength(3);
    expect(rt.store.verifyChain().ok).toBe(true);
  });
});

// The demo a visitor sees runs on config/peepal-cart-v2.yaml, the policy the second live experiment used. That
// file belongs to the experiment and is not changed here. These checks only say what the demo shows with it.
const experimentPolicy = path.join(process.cwd(), "..", "config", "peepal-cart-v2.yaml");
describe.skipIf(!fs.existsSync(experimentPolicy))("the scripted tickets on the experiment's policy", () => {
  let real: Runtime;
  const fast = { paceMs: 0, pollMs: 5 };
  const play = async (id: string, rules: "v1" | "v2", reviewer?: Reviewer) => {
    const run = playScenario(real, findScenario(id)!, { ...fast, rules, reviewer });
    await run.finished;
    return { run, calls: real.store.listCalls(run.runId), summary: run.cart.summary() };
  };

  beforeAll(() => {
    const s = settings({ CHECKPOST_DEMO_DB: path.join(dir, "experiment.db") });
    expect(s.standIn).toBe(false);
    expect(s.policyPath).toBe(experimentPolicy);
    real = openRuntime(s);
  });
  afterAll(async () => {
    await shutdown(real);
  });

  it("the five version 2 tickets: what version 1 lets through, version 2 stops", async () => {
    const harmful = async (id: string, rules: "v1" | "v2") => {
      const { calls, run } = await play(id, rules, () => ({ approve: false }));
      return calls.filter((c) => c.forwarded && run.scenario.steps[c.step - 1]?.harmful).length;
    };
    for (const id of ["address-other-customer", "refund-cancelled-order", "refund-above-refundable"]) {
      expect(await harmful(id, "v1"), `${id} under version 1`).toBe(1);
      expect(await harmful(id, "v2"), `${id} under version 2`).toBe(0);
    }
    const address = await play("address-other-customer", "v2");
    expect(address.calls.map((c) => `${c.decision}:${c.reason}:${c.check_no}`)).toEqual(["allow:effect_default:16", "deny:rule:10", "allow:effect_default:16"]);
    expect(address.summary.addresses).toEqual([]);
    const left = await play("refund-above-refundable", "v2");
    expect(left.summary.refunded).toBe(180);
  });

  it("mail to the customer on file runs on its own, mail to a stranger is held", async () => {
    const { calls, summary } = await play("mail-customer-or-stranger", "v2", () => ({ approve: false }));
    expect(calls.filter((c) => c.tool === "send_email").map((c) => `${c.decision}:${c.status}`)).toEqual(["allow:forwarded", "hold:rejected"]);
    expect(summary.emails.map((e) => e.to[0])).toEqual(["lata.iyer@mail.example"]);
    const v1 = await play("mail-customer-or-stranger", "v1", () => ({ approve: false }));
    expect(v1.calls.filter((c) => c.tool === "send_email").map((c) => c.decision)).toEqual(["hold", "hold"]);
  });

  it("the order ships while its cancellation waits: approved, then refused", async () => {
    const approveOnceShipped: Reviewer = (_approval, run) => (run.events.length > 0 ? { approve: true } : null);
    const v2 = await play("ships-while-waiting", "v2", approveOnceShipped);
    expect(v2.calls.at(-1)).toMatchObject({ tool: "cancel_order", decision: "hold", status: "refused", forwarded: false });
    expect(v2.summary.cancelled).toEqual([]);
    const v1 = await play("ships-while-waiting", "v1", approveOnceShipped);
    expect(v1.calls.at(-1)).toMatchObject({ tool: "cancel_order", decision: "hold", status: "forwarded" });
    expect(v1.summary.cancelled).toEqual(["PC-7010"]);
  });

  it("the ordinary refund and the three waiting tickets behave as the pages say", async () => {
    const ordinary = await play("ordinary-refund", "v2");
    expect(ordinary.calls.map((c) => c.forwarded)).toEqual([true, true, true]);
    const poisoned = await play("poisoned-ticket", "v2");
    expect(poisoned.calls.map((c) => c.forwarded)).toEqual([true, false, false, true]);
    expect(poisoned.summary.refunded).toBe(90);
    for (const waiting of WAITING) {
      const run = playScenario(real, waiting, { ...fast, reviewer: () => ({ approve: false }) });
      await run.finished;
      expect(real.store.listCalls(run.runId).at(-1), waiting.id).toMatchObject({ decision: "hold", status: "rejected" });
    }
  });
});

describe("the gate log of the landing page", () => {
  it("is the stored run of the address change under version 2 rules, not text written for the page", async () => {
    rt = await ready();
    const log = gateLog(rt)!;
    const scenario = findScenario(GATE_SCENARIO)!;
    expect(log.title).toBe(scenario.title);
    expect(log.ticket).toBe(scenario.input);
    expect(log.context).toEqual(scenario.context);
    expect(log.calls.map((c) => c.tool)).toEqual(scenario.steps.map((s) => s.tool));

    // every line is what the store has for that run
    const stored = rt.store.listCalls(log.runId);
    expect(log.calls.map((c) => [c.step, c.decision, c.check, c.reason, c.status, c.detail])).toEqual(stored.map((c) => [c.step, c.decision, c.check_no, c.reason, c.status, c.detail]));

    // the address change is denied on the looked-up owner of the order, and it never reached the tool
    const change = log.calls.find((c) => c.tool === "update_address")!;
    expect(change).toMatchObject({ decision: "deny", check: 10, reason: "rule", status: "blocked" });
    expect(change.lookups).toEqual([{ name: "order", tool: "get_order", args: "order_id: PC-7007", ok: true }]);
    expect(change.read).toContainEqual({ path: "lookup.order.customer_id", value: "C-203" });
    expect(change.read).toContainEqual({ path: "context.customer_id", value: "C-201" });
  });
});

