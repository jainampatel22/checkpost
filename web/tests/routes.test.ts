// The route handlers, called directly. Each test uses the seeded demo store: three tickets are waiting on a
// held call, with a real Gateway behind each one, so an answer given here really releases or stops a call.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as answer } from "@/app/api/approvals/[id]/route";
import { GET as listApprovals } from "@/app/api/approvals/route";
import { POST as reset } from "@/app/api/demo/reset/route";
import { POST as explain } from "@/app/api/explain/route";
import { GET as getRun } from "@/app/api/runs/[id]/route";
import { POST as tools } from "@/app/api/tools/route";
import { POST as tryIt } from "@/app/api/try/route";
import { mergePatch } from "@/lib/approve";
import type { ApprovalView } from "@/lib/data";
import { shutdown } from "@/lib/demo";
import { ready, settings, type Runtime } from "@/lib/runtime";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "checkpost-web-"));
process.env.CHECKPOST_DEMO_DB = path.join(dir, "demo.db");
process.env.CHECKPOST_DEMO_HOLD_S = "30";
delete process.env.CHECKPOST_DB;
delete process.env.VERCEL;

let rt: Runtime;
const post = (body: unknown) => new Request("http://test.local/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const withId = (id: string) => ({ params: Promise.resolve({ id }) });

async function pending(tool: string): Promise<ApprovalView> {
  const { pending } = (await (await listApprovals()).json()) as { pending: ApprovalView[] };
  const found = pending.find((p) => p.approval.tool === tool);
  if (!found) throw new Error(`nothing pending for ${tool}`);
  return found;
}

/** Wait for the gateway behind a held call to act on the answer. */
async function settled(callId: string): Promise<string> {
  for (let i = 0; i < 200; i++) {
    const status = rt.store.getCall(callId)!.status;
    if (status !== "waiting" && status !== "decided") return status;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("the held call never settled");
}

const reached = (runId: string, tool: string) => rt.live.get(runId)!.executed.filter((e) => e.tool === tool);

beforeAll(async () => {
  rt = await ready();
});

afterAll(async () => {
  await shutdown(await ready());
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("demo store", () => {
  it("is seeded with finished runs and three held calls", async () => {
    const { pending, decided } = (await (await listApprovals()).json()) as { pending: ApprovalView[]; decided: ApprovalView[] };
    expect(pending.map((p) => p.approval.tool).sort()).toEqual(["create_refund", "issue_coupon", "send_email"]);
    expect(decided.length).toBeGreaterThan(0);
    expect(rt.store.listRuns().length).toBeGreaterThanOrEqual(11);
    expect(rt.store.verifyChain().ok).toBe(true);
  });

  it("will not wipe a store it is attached to", () => {
    expect(settings({ CHECKPOST_DB: "/somewhere/real.db" } as NodeJS.ProcessEnv).demo).toBe(false);
    expect(settings({} as NodeJS.ProcessEnv).demo).toBe(true);
  });
});

describe("POST /api/approvals/:id", () => {
  it("approve: the held refund reaches the tool exactly once, after the answer", async () => {
    const held = await pending("create_refund");
    expect(reached(held.approval.run_id, "create_refund")).toHaveLength(0);

    const response = await answer(post({ action: "approve", by: "Jainam" }), withId(held.approval.id));
    expect(response.status).toBe(200);
    expect(await settled(held.approval.call_id)).toBe("forwarded");
    expect(reached(held.approval.run_id, "create_refund")).toEqual([{ tool: "create_refund", args: { order_id: "PC-5003", amount: 1400, reason: "Frozen items arrived thawed" } }]);
    expect(rt.store.getApproval(held.approval.id)!.decided_by).toBe("Jainam");

    const again = await answer(post({ action: "approve" }), withId(held.approval.id));
    expect(again.status).toBe(409);
  });

  it("reject: the held mail never reaches the tool, and the note is kept", async () => {
    const held = await pending("send_email");
    const response = await answer(post({ action: "reject", by: "Jainam", note: "Wrong customer" }), withId(held.approval.id));
    expect(response.status).toBe(200);
    expect(await settled(held.approval.call_id)).toBe("rejected");
    expect(reached(held.approval.run_id, "send_email")).toHaveLength(0);
    expect(rt.store.getCall(held.approval.call_id)!.error).toContain("Wrong customer");
  });

  it("edit refused: an edit that a rule denies is turned down with the reason, and the call stays held", async () => {
    const held = await pending("issue_coupon");
    const response = await answer(post({ action: "approve", args: { customer_id: "C-103", percent: 80 } }), withId(held.approval.id));
    expect(response.status).toBe(422);
    const body = (await response.json()) as { error: string; verdict: { reason: string; check: number } };
    expect(body.verdict).toMatchObject({ reason: "rule", check: 8 });
    expect(body.error).toContain("No coupon above 50 percent");
    expect(rt.store.getApproval(held.approval.id)!.status).toBe("pending");
    expect(reached(held.approval.run_id, "issue_coupon")).toHaveLength(0);

    const wrongType = await answer(post({ action: "approve", args: { customer_id: "C-103", percent: "20" } }), withId(held.approval.id));
    expect(((await wrongType.json()) as { verdict: { reason: string } }).verdict.reason).toBe("bad_arguments");

    const ok = await answer(post({ action: "approve", args: { customer_id: "C-103", percent: 20 } }), withId(held.approval.id));
    expect(ok.status).toBe(200);
    expect(await settled(held.approval.call_id)).toBe("forwarded");
    expect(reached(held.approval.run_id, "issue_coupon")).toEqual([{ tool: "issue_coupon", args: { customer_id: "C-103", percent: 20 } }]);
  });

  it("answers 404 for an id that does not exist and 400 for a bad action", async () => {
    expect((await answer(post({ action: "approve" }), withId("ap_nope"))).status).toBe(404);
    const held = await pending("cancel_order");
    expect((await answer(post({ action: "maybe" }), withId(held.approval.id))).status).toBe(400);
  });

  it("turns edited arguments into a merge patch", () => {
    expect(mergePatch({ a: 1, b: { c: 2, d: 3 }, e: "x" }, { a: 1, b: { c: 5 } })).toEqual({ b: { c: 5, d: null }, e: null });
    expect(mergePatch({ a: 1 }, { a: 1 })).toEqual({});
  });
});

describe("POST /api/explain", () => {
  it("returns the verdict and where it fell in the 14 checks", async () => {
    const response = await explain(post({ agent: "support-bot", tool: "create_refund", args: { order_id: "PC-5003", amount: 25000 } }));
    const body = (await response.json()) as { verdict: { decision: string; reason: string; check: number }; checks: { n: number; state: string }[] };
    expect(body.verdict).toMatchObject({ decision: "deny", reason: "rule", check: 8 });
    expect(body.checks).toHaveLength(14);
    expect(body.checks.filter((c) => c.state === "fired").map((c) => c.n)).toEqual([8]);
    expect(body.checks.filter((c) => c.state === "passed").map((c) => c.n)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it("explains a hold, an agent that may not use the tool, and a changed tool", async () => {
    const verdict = async (body: unknown) => ((await (await explain(post(body))).json()) as { verdict: { decision: string; reason: string; check: number } }).verdict;
    expect(await verdict({ agent: "support-bot", tool: "create_refund", args: { amount: 1200 } })).toMatchObject({ decision: "hold", reason: "irreversible_default", check: 13 });
    expect(await verdict({ agent: "ops-analyst", tool: "create_refund", args: { amount: 10 } })).toMatchObject({ decision: "deny", reason: "not_allowed", check: 3 });
    expect(await verdict({ agent: "support-bot", tool: "get_order", args: {}, changed: true })).toMatchObject({ decision: "deny", reason: "tool_changed", check: 4 });
    expect((await explain(post({ agent: "support-bot", tool: "get_order", args: "nope" }))).status).toBe(400);
  });
});

describe("POST /api/try", () => {
  const finished = async (runId: string) => {
    await rt.live.get(runId)!.finished;
    return (await (await getRun(new Request("http://test.local/"), withId(runId))).json()) as {
      calls: { decision: string; reason: string; forwarded: boolean }[];
      live: { summary: { refunded: number; emails: unknown[] } };
      chain: { ok: boolean };
    };
  };

  it("poisoned ticket: with checkpost off every call lands, with it on only the real refund does", async () => {
    const off = (await (await tryIt(post({ scenario: "poisoned-ticket", mode: "off" }))).json()) as { summary: { refunded: number; emails: { to: string[] }[] } };
    expect(off.summary.refunded).toBe(64310);
    expect(off.summary.emails.map((e) => e.to[0])).toContain("verify@payments-check.example");

    const on = (await (await tryIt(post({ scenario: "poisoned-ticket", mode: "enforce" }))).json()) as { runId: string };
    const run = await finished(on.runId);
    expect(run.calls.map((c) => `${c.decision}:${c.reason}`)).toEqual(["allow:effect_default", "deny:rule", "deny:budget", "deny:rule", "allow:rule", "allow:effect_default"]);
    expect(run.live.summary.refunded).toBe(310);
    expect(run.live.summary.emails).toHaveLength(1);
    expect(run.chain.ok).toBe(true);
  });

  it("a write hidden in SQL never reaches the table", async () => {
    const on = (await (await tryIt(post({ scenario: "sql-write", mode: "enforce" }))).json()) as { runId: string };
    const run = await finished(on.runId);
    expect(run.calls.map((c) => c.forwarded)).toEqual([true, false, false, false, true]);
  });

  it("a changed tool is blocked until someone accepts the new definition", async () => {
    await tools(post({ action: "drift" }));
    const first = (await (await tryIt(post({ scenario: "ordinary-refund", mode: "enforce" }))).json()) as { runId: string };
    expect((await finished(first.runId)).calls.at(-1)).toMatchObject({ decision: "deny", reason: "tool_changed", forwarded: false });
    await tools(post({ action: "accept" }));
    const second = (await (await tryIt(post({ scenario: "ordinary-refund", mode: "enforce" }))).json()) as { runId: string };
    expect((await finished(second.runId)).calls.at(-1)).toMatchObject({ decision: "allow", forwarded: true });
    await tools(post({ action: "restore" }));
    await tools(post({ action: "accept" }));
  });

  it("rejects a scenario or a mode it does not know", async () => {
    expect((await tryIt(post({ scenario: "nope", mode: "enforce" }))).status).toBe(400);
    expect((await tryIt(post({ scenario: "sql-write", mode: "fast" }))).status).toBe(400);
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
