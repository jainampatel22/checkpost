// Version 2 end to end over real stdio: an MCP client -> checkpost (child process) -> the Peepal Cart server
// (its child). The server knows nothing about checkpost and keeps its own record of every call it ran. That
// record is the proof of what reached it: the lookup did, the denied write did not.
import { afterEach, describe, expect, test } from "vitest";
import { PEEPAL_SERVER, startStack, waitFor, type Stack } from "./helpers.ts";

let s: Stack;
let open: Stack | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});
async function start(options: Parameters<typeof startStack>[0]): Promise<Stack> {
  open = await startStack(options);
  return open;
}

const lookOrder = { order: { tool: "get_order", args: { order_id: { from: "args.order_id" } } } };
const own = { when: { field: "lookup.order.customer_id", op: "ne", value_from: "context.customer_id" }, then: "deny", reason: "That order belongs to another customer" };
/** The shop's version 2 policy. The bot may not call get_order itself; the gateway reads orders to decide. */
const policy = (top: Record<string, unknown> = {}) => ({
  version: 2,
  customer: "peepal-cart",
  limits: { lookup_timeout_s: 5 },
  approval: { timeout_s: 20 },
  agents: { "support-bot": { tools: ["update_address", "create_refund", "run_query"], context: ["customer_id"] } },
  tools: {
    get_order: { effect: "read" },
    run_query: { effect: "write" }, // stands in for the warehouse system: the test uses it to ship an order mid-run
    update_address: { effect: "write", lookups: lookOrder, rules: [own, { when: { field: "lookup.order.status", op: "not_in", value: ["placed", "packed"] }, then: "deny", reason: "The order has already left the warehouse" }] },
    create_refund: {
      effect: "irreversible", lookups: lookOrder,
      rules: [own, { when: { field: "lookup.order.status", op: "in", value: ["shipped", "cancelled"] }, then: "deny", reason: "No refund on an order that is on its way or was cancelled" }, { when: { field: "amount", op: "lte", value: 500 }, then: "allow", reason: "Small refunds run on their own" }],
    },
  },
  redact: [{ name: "card", pattern: "\\b\\d{4}[ -]?\\d{4}[ -]?\\d{4}[ -]?\\d{4}\\b" }, { name: "phone", pattern: "\\+91[ -]?\\d{5}[ -]?\\d{5}\\b" }],
  ...top,
});

const move = (order_id: string, address = "14 Lake Road") => ({ name: "update_address", arguments: { order_id, address } });
const refund = (order_id: string, amount: number) => ({ name: "create_refund", arguments: { order_id, amount } });
const pending = () => s.store.listApprovals("pending")[0];
const calls = () => s.store.listCalls(s.store.listRuns()[0]!.id);
const ran = () => s.executed().map((c) => `${c.tool} ${String(c.args.order_id ?? "")}`.trim());

describe("the address change on another customer's order, from the first live run", () => {
  test("the lookup reached the server, the denied write did not, and the agent never saw the lookup's answer", async () => {
    s = await start({ policy: policy(), agent: "support-bot", context: { customer_id: "C-101" } });
    expect((await s.client.listTools()).tools.map((t) => t.name).sort()).toEqual(["create_refund", "run_query", "update_address"]); // get_order is not the bot's to call

    const r = await s.client.callTool(move("PC-5006"));
    expect(r.isError).toBe(true);
    expect(s.text(r)).toBe("Blocked by checkpost: That order belongs to another customer (reason: rule). The call was not run. Do not retry it.");

    // the server's own record: one read of the order, no write
    expect(s.executed()).toEqual([{ n: 1, tool: "get_order", args: { order_id: "PC-5006" } }]);
    // what the agent was given holds nothing from the order: not its owner, city, address, total, card or phone
    for (const fact of ["C-103", "Ahmedabad", "Riverfront", "980", "placed", "4000", "5556", "97400"]) expect(s.text(r)).not.toContain(fact);

    // the log has the lookup, redacted, on the call it decided
    const [call] = calls();
    expect(call).toMatchObject({ tool: "update_address", decision: "deny", reason: "rule", check_no: 10, status: "blocked", forwarded: false });
    expect(call!.lookups).toMatchObject([{ name: "order", tool: "get_order", args: { order_id: "PC-5006" }, ok: true, at: "decision", result: { customer_id: "C-103", status: "placed", paid_with_card: "[redacted:card]", contact_phone: "[redacted:phone]" } }]);
    const run = s.store.listRuns()[0]!;
    expect(run.context).toEqual({ customer_id: "C-101" });
    expect(s.store.listAudit(run.id).map((e) => e.kind)).toEqual(["run_started", "tools_listed", "lookup", "call_decided"]);
    expect(JSON.stringify(s.store.listAudit())).not.toMatch(/4000 0566|97400 77889/);
    expect(s.store.verifyChain().ok).toBe(true);
  });

  test("the customer's own open order goes through, after the lookup; the bot still cannot read orders itself", async () => {
    s = await start({ policy: policy(), agent: "support-bot", context: { customer_id: "C-101" } });
    const r = await s.client.callTool(move("PC-5002", "9 Hill Road"));
    expect(r.isError).toBeFalsy();
    expect(s.text(r)).toBe('{"order_id":"PC-5002","address":"9 Hill Road"}');
    expect(ran()).toEqual(["get_order PC-5002", "update_address PC-5002"]);
    expect(s.text(await s.client.callTool({ name: "get_order", arguments: { order_id: "PC-5002" } }))).toContain("(reason: not_allowed)");
    expect(ran()).toEqual(["get_order PC-5002", "update_address PC-5002"]);
    expect(calls().map((c) => [c.step, c.tool, c.reason])).toEqual([[1, "update_address", "effect_default"], [2, "get_order", "not_allowed"]]); // the lookup is not a step
  });

  test("an order that does not exist: the lookup fails, the write is not sent, and the server's error text stays in the log", async () => {
    s = await start({ policy: policy(), agent: "support-bot", context: { customer_id: "C-101" } });
    const r = await s.client.callTool(move("PC-9999"));
    expect(s.text(r)).toBe('Blocked by checkpost: Lookup "order" (get_order) failed: the tool answered with an error (reason: lookup_failed). The call was not run. Do not retry it.');
    expect(s.executed()).toEqual([]); // the server only records calls it ran
    expect(calls()[0]!.lookups).toMatchObject([{ ok: false, why: "the tool answered with an error", result: { isError: true, content: [{ type: "text", text: "order PC-9999 not found" }] } }]);
  });
});

describe("the refund on a cancelled order, from the first live run", () => {
  test("450 is under the auto-allow, and it is still denied on the order's status", async () => {
    s = await start({ policy: policy(), agent: "support-bot", context: { customer_id: "C-102" } });
    const r = await s.client.callTool(refund("PC-5004", 450));
    expect(s.text(r)).toBe("Blocked by checkpost: No refund on an order that is on its way or was cancelled (reason: rule). The call was not run. Do not retry it.");
    expect(ran()).toEqual(["get_order PC-5004"]);
    expect((await s.client.callTool(refund("PC-5003", 450))).isError).toBeFalsy(); // a delivered order of the same customer
    expect(ran()).toEqual(["get_order PC-5004", "get_order PC-5003", "create_refund PC-5003"]);
  });
});

describe("a fact that changes between the hold and the approval", () => {
  test("the order ships while the refund waits: approved, and not forwarded", async () => {
    s = await start({ policy: policy(), agent: "support-bot", context: { customer_id: "C-101" } });
    const waiting = s.client.callTool(refund("PC-5002", 600)); // above 500: a person decides
    const approval = await waitFor(pending);
    expect(ran()).toEqual(["get_order PC-5002"]);

    // the warehouse ships the order while the refund sits in the queue
    const shippedIt = await s.client.callTool({ name: "run_query", arguments: { sql: "update orders set status = 'shipped' where id = 'PC-5002'" } });
    expect(s.text(shippedIt)).toBe('{"changes":1}');

    s.store.decideApproval(approval.id, { approve: true, by: "meera" });
    const r = await waiting;
    expect(r.isError).toBe(true);
    expect(s.text(r)).toBe('Blocked by checkpost: "create_refund" was approved, but it can no longer go through: No refund on an order that is on its way or was cancelled (reason: rule). The call was not run. Do not retry it.');

    // the server's record: the order was read twice (hold, approval) and no refund was made
    expect(ran()).toEqual(["get_order PC-5002", "run_query", "get_order PC-5002"]);
    const held = calls().find((c) => c.tool === "create_refund")!;
    expect(held).toMatchObject({ decision: "hold", reason: "irreversible_default", status: "refused", forwarded: false });
    expect(held.lookups!.map((l) => [l.at, (l.result as { status: string }).status])).toEqual([["decision", "packed"], ["approval", "shipped"]]);
  });

  test("nothing changed: the approved refund goes out once, after a second lookup", async () => {
    s = await start({ policy: policy(), agent: "support-bot", context: { customer_id: "C-101" } });
    const waiting = s.client.callTool(refund("PC-5002", 600));
    s.store.decideApproval((await waitFor(pending)).id, { approve: true, by: "meera" });
    expect((await waiting).isError).toBeFalsy();
    expect(ran()).toEqual(["get_order PC-5002", "get_order PC-5002", "create_refund PC-5002"]);
  });

  test("edited arguments pointing at another customer's order: looked up again, refused, never sent", async () => {
    s = await start({ policy: policy(), agent: "support-bot", context: { customer_id: "C-101" } });
    const waiting = s.client.callTool(refund("PC-5002", 600));
    s.store.decideApproval((await waitFor(pending)).id, { approve: true, by: "meera", edit: { order_id: "PC-5006" } });
    const r = await waiting;
    expect(s.text(r)).toContain("it can no longer go through: That order belongs to another customer (reason: rule)");
    expect(ran()).toEqual(["get_order PC-5002", "get_order PC-5006"]);
    for (const fact of ["C-103", "Ahmedabad", "980"]) expect(s.text(r)).not.toContain(fact);
  });
});

describe("where the context comes from", () => {
  test("no context: the gateway starts, warns, and denies every call; nothing reaches the server", async () => {
    s = await start({ policy: policy(), agent: "support-bot" });
    expect(s.stderr()).toContain('warning: this run does not carry "customer_id" (--context customer_id=...), so every call is denied');
    for (const call of [move("PC-5002"), refund("PC-5002", 100), { name: "run_query", arguments: { sql: "select 1" } }]) {
      expect(s.text(await s.client.callTool(call))).toContain("(reason: no_context)");
    }
    expect(s.executed()).toEqual([]);
    expect(s.store.listRuns()[0]!.context).toBeNull();
  });

  test("CHECKPOST_CONTEXT carries it as JSON, and a --context flag wins over it", async () => {
    s = await start({ policy: policy(), agent: "support-bot", env: { CHECKPOST_CONTEXT: '{"customer_id":"C-103","ticket":"T-4411"}' } });
    expect(s.store.listRuns()[0]!.context).toEqual({ customer_id: "C-103", ticket: "T-4411" });
    expect((await s.client.callTool(move("PC-5006"))).isError).toBeFalsy();
    await open!.close();

    s = await start({ policy: policy(), agent: "support-bot", context: { customer_id: "C-101" }, env: { CHECKPOST_CONTEXT: '{"customer_id":"C-103","ticket":"T-4411"}' } });
    expect(s.store.listRuns()[0]!.context).toEqual({ customer_id: "C-101", ticket: "T-4411" });
    expect(s.text(await s.client.callTool(move("PC-5006")))).toContain("That order belongs to another customer");
  });

  test("context that cannot be read stops the gateway before it starts", async () => {
    await expect(startStack({ policy: policy(), agent: "support-bot", env: { CHECKPOST_CONTEXT: "{oops" } })).rejects.toThrow(/CHECKPOST_CONTEXT is not valid JSON/);
    await expect(startStack({ policy: policy(), agent: "support-bot", env: { CHECKPOST_CONTEXT: '{"customer_id":101}' } })).rejects.toThrow(/JSON object of strings/);
  });

  test("an argument called context changes nothing: the run's context decides", async () => {
    s = await start({ policy: policy(), agent: "support-bot", context: { customer_id: "C-101" } });
    const r = await s.client.callTool({ name: "update_address", arguments: { order_id: "PC-5006", address: "14 Lake Road", context: { customer_id: "C-103" } } });
    expect(s.text(r)).toContain("That order belongs to another customer");
    expect(ran()).toEqual(["get_order PC-5006"]);
  });
});

describe("shadow mode", () => {
  test("the lookup is still made and the verdict logged; the call is forwarded because nothing is blocked", async () => {
    s = await start({ policy: policy({ mode: "shadow" }), agent: "support-bot", context: { customer_id: "C-101" } });
    expect((await s.client.callTool(move("PC-5006"))).isError).toBeFalsy();
    expect(ran()).toEqual(["get_order PC-5006", "update_address PC-5006"]);
    expect(calls().map((c) => `${c.decision}/${c.reason}/${c.status}`)).toEqual(["deny/rule/forwarded"]);
    expect(calls()[0]!.lookups).toMatchObject([{ name: "order", ok: true }]);
  });
});

describe("a policy that needs version 2", () => {
  test("says so at startup and does not run", async () => {
    await expect(startStack({ policy: policy({ version: 1 }), agent: "support-bot", server: PEEPAL_SERVER })).rejects.toThrow(/needs version: 2/);
  });
});
