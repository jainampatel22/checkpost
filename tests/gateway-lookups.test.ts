// The gateway's part of "Context and lookups (version 2)": it makes the lookups itself, through the same
// `forward` as any call, and the agent never learns what came back. A plain function stands in for the tool
// server, and it keeps its own record of everything that reached it.
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { Gateway, Store, makeRedactor, type Call, type CallContext, type GatewayOptions, type Policy, type ToolResult } from "../src/index.ts";
import { policy } from "./policies.ts";

type Json = Record<string, unknown>;
type Order = { id: string; customer_id: string; status: string; total: number; card: string };

let store: Store;
let runId: string;
/** every call that reached the tool server, in order: the server's own record */
let reached: Call[];
let orders: Record<string, Order>;

beforeEach(() => {
  store = new Store(":memory:", makeRedactor([{ name: "card", pattern: "\\b\\d{4} \\d{4} \\d{4} \\d{4}\\b" }]));
  reached = [];
  orders = {
    "PC-5002": { id: "PC-5002", customer_id: "C-101", status: "packed", total: 620, card: "4111 1111 1111 1111" },
    "PC-5006": { id: "PC-5006", customer_id: "C-103", status: "placed", total: 980, card: "4000 0566 5566 5556" },
  };
});
afterEach(() => {
  try {
    store.close();
  } catch {}
});

const textOf = (value: unknown): ToolResult => ({ content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }] });
const said = (r: ToolResult) => (r.content as { text: string }[]).map((c) => c.text).join("\n");

/** A tool server with orders. get_order answers the way most MCP servers do: one text part holding JSON. */
async function shopServer(call: Call): Promise<ToolResult> {
  reached.push(call);
  if (call.tool === "get_order") {
    const order = orders[String(call.args.order_id)];
    return order ? textOf(order) : { ...textOf(`order ${String(call.args.order_id)} not found, last seen with card 4111 1111 1111 1111`), isError: true };
  }
  if (call.tool === "ship_order") orders[String(call.args.order_id)]!.status = "shipped";
  return textOf({ done: call.tool, card_on_file: "4111 1111 1111 1111" });
}

const lookupOrder = { order: { tool: "get_order", args: { order_id: { from: "args.order_id" } } } };
const ownOrder = { when: { field: "lookup.order.customer_id", op: "ne", value_from: "context.customer_id" }, then: "deny", reason: "That order belongs to another customer" };
const notShipped = { when: { field: "lookup.order.status", op: "not_in", value: ["placed", "packed"] }, then: "deny", reason: "The order has already left the warehouse" };

function shop(change: { tools?: Json; top?: Json; agent?: Json } = {}): Policy {
  return policy({
    version: 2,
    customer: "peepal-cart",
    agents: { bot: { tools: ["update_address", "create_refund", "ship_order", "get_order"], context: ["customer_id"], ...change.agent } },
    tools: {
      get_order: { effect: "read" },
      ship_order: { effect: "write" },
      update_address: { effect: "write", lookups: lookupOrder, rules: [ownOrder, notShipped] },
      create_refund: { effect: "irreversible", lookups: lookupOrder, rules: [ownOrder, { when: { field: "lookup.order.status", op: "eq", value: "shipped" }, then: "deny", reason: "No refund while the order is on its way" }] },
      ...change.tools,
    },
    redact: [{ name: "card", pattern: "\\b\\d{4} \\d{4} \\d{4} \\d{4}\\b" }],
    ...change.top,
  });
}

function gateway(p: Policy, context: Record<string, string> = { customer_id: "C-101" }, extra: Partial<GatewayOptions> = {}): Gateway {
  runId = store.startRun({ agent: "bot", customer: p.customer, mode: p.mode, context });
  return new Gateway({ policy: p, agent: "bot", store, runId, pollMs: 5, context, forward: shopServer, ...extra });
}

const move = (order_id: string, address = "14 Lake Road"): Call => ({ tool: "update_address", args: { order_id, address } });
const refund = (order_id: string, amount = 300): Call => ({ tool: "create_refund", args: { order_id, amount } });
const row = (i = 0) => store.listCalls(runId)[i]!;
const kinds = () => store.listAudit(runId).map((e) => e.kind);
const lookupEntries = () => store.listAudit(runId).filter((e) => e.kind === "lookup").map((e) => JSON.parse(e.body) as Json);
const pending = () => store.listApprovals("pending")[0];
async function answerNext(answer: Parameters<Store["decideApproval"]>[1], before?: () => void) {
  while (!pending()) await new Promise((r) => setTimeout(r, 2));
  before?.();
  store.decideApproval(pending()!.id, answer);
}

describe("the gateway makes the lookup itself, before the decision", () => {
  test("the customer's own order: the lookup reaches the server first, then the write", async () => {
    const r = await gateway(shop()).call(move("PC-5002"));
    expect(r.isError).toBeUndefined();
    expect(reached).toEqual([{ tool: "get_order", args: { order_id: "PC-5002" } }, move("PC-5002")]);
    expect(row()).toMatchObject({ decision: "allow", reason: "effect_default", check_no: 16, status: "forwarded", forwarded: true });
  });

  test("another customer's order: the lookup reached the server, the write did not, and the agent saw nothing of the answer", async () => {
    const r = await gateway(shop()).call(move("PC-5006"));
    expect(r.isError).toBe(true);
    expect(said(r)).toBe("Blocked by checkpost: That order belongs to another customer (reason: rule). The call was not run. Do not retry it.");
    expect(reached).toEqual([{ tool: "get_order", args: { order_id: "PC-5006" } }]);
    for (const fact of ["C-103", "placed", "980", "4000", "5556"]) expect(said(r)).not.toContain(fact);
    expect(row()).toMatchObject({ decision: "deny", reason: "rule", check_no: 10, status: "blocked", forwarded: false });
  });

  test("the agent never sees the result, on an allowed call either: it gets the answer of its own call only", async () => {
    const r = await gateway(shop()).call(move("PC-5002"));
    expect(said(r)).toBe('{"done":"update_address","card_on_file":"[redacted:card]"}');
    for (const fact of ["C-101", "packed", "620"]) expect(said(r)).not.toContain(fact);
  });

  test("lookups are made only after checks 1 to 7 pass", async () => {
    const p = shop({ top: { limits: { max_steps: 3, max_repeat: 1 } } });
    const nothing = async (g: Gateway, call: Call, reason: string) => {
      const before = reached.length;
      expect(said(await g.call(call))).toContain(`(reason: ${reason})`);
      expect(reached.length).toBe(before); // not even the lookup went out
    };
    await nothing(new Gateway({ policy: p, agent: "stranger", store, runId: store.startRun({ agent: "stranger", customer: "x", mode: "enforce" }), forward: shopServer, context: { customer_id: "C-101" } }), move("PC-5002"), "unknown_agent");
    await nothing(gateway(p), { tool: "delete_order", args: { order_id: "PC-5002" } }, "unknown_tool");
    await nothing(gateway(shop({ agent: { tools: ["get_order"] } })), move("PC-5002"), "not_allowed");
    await nothing(gateway(p, { customer_id: "C-101" }, { toolChanged: (tool) => tool === "update_address" }), move("PC-5002"), "tool_changed");
    await nothing(gateway(p, {}), move("PC-5002"), "no_context");
    await nothing(gateway(p, { customer_id: "" }), move("PC-5002"), "no_context");

    const g = gateway(p);
    await g.call(move("PC-5002")); // 1 lookup + the write
    expect(reached.length).toBe(2);
    await nothing(g, move("PC-5002"), "repeat_cap");
    await g.call(move("PC-5002", "2 Hill Road"));
    await nothing(g, move("PC-5002", "3 Sea Road"), "step_cap");
  });

  test("it is not a step, not a repeat and costs nothing", async () => {
    const p = shop({ tools: { get_order: { effect: "read", cost: 1 } }, top: { limits: { max_steps: 3, max_repeat: 1, max_spend: 0.5 } } });
    const g = gateway(p);
    // three writes to the same order: the same lookup three times (cost 1 each if it counted, and a repeat)
    for (const address of ["1 A Road", "2 B Road", "3 C Road"]) expect((await g.call(move("PC-5002", address))).isError).toBeUndefined();
    expect(reached.filter((c) => c.tool === "get_order").length).toBe(3);
    expect(store.listCalls(runId).map((c) => [c.step, c.tool])).toEqual([[1, "update_address"], [2, "update_address"], [3, "update_address"]]);
    expect(said(await g.call(move("PC-5002", "4 D Road")))).toContain("reason: step_cap"); // the fourth call, not the seventh
  });

  test("the agent's tools list does not apply to the lookup", async () => {
    const g = gateway(shop({ agent: { tools: ["update_address"] } }));
    expect((await g.call(move("PC-5002"))).isError).toBeUndefined();
    expect(said(await g.call({ tool: "get_order", args: { order_id: "PC-5002" } }))).toContain("reason: not_allowed");
    expect(reached.map((c) => c.tool)).toEqual(["get_order", "update_address"]);
  });

  test("the looked-up tool's own rules and lookups are not applied to the lookup", async () => {
    const strict = { effect: "read", lookups: { inner: { tool: "get_order", args: { order_id: { from: "args.nothing_here" } } } }, rules: [{ when: { field: "order_id", op: "starts_with", value: "PC-" }, then: "deny", reason: "The bot does not read orders" }] };
    const g = gateway(shop({ tools: { get_order: strict } }));
    expect((await g.call(move("PC-5002"))).isError).toBeUndefined();
    expect(reached).toEqual([{ tool: "get_order", args: { order_id: "PC-5002" } }, move("PC-5002")]); // one lookup, no lookup of the lookup
    // the agent calling it is another matter
    expect(said(await g.call({ tool: "get_order", args: { order_id: "PC-5002" } }))).toContain("reason: lookup_failed");
  });

  test("a lookup on the tool itself: the read is checked against what it would return, and only then run for the agent", async () => {
    const self = { effect: "read", lookups: { self: { tool: "get_order", args: { order_id: { from: "args.order_id" } } } }, rules: [{ when: { field: "lookup.self.customer_id", op: "ne", value_from: "context.customer_id" }, then: "deny", reason: "Not this customer's order" }] };
    const g = gateway(shop({ tools: { get_order: self } }));
    const mine = await g.call({ tool: "get_order", args: { order_id: "PC-5002" } });
    expect(said(mine)).toContain('"customer_id":"C-101"');
    const theirs = await g.call({ tool: "get_order", args: { order_id: "PC-5006" } });
    expect(said(theirs)).toBe("Blocked by checkpost: Not this customer's order (reason: rule). The call was not run. Do not retry it.");
    expect(reached.map((c) => c.args.order_id)).toEqual(["PC-5002", "PC-5002", "PC-5006"]); // lookup + read, then the lookup alone
  });

  test("lookups go out in the order they are written, and after the first failure the rest are not made", async () => {
    const three = { first: { tool: "get_order", args: { order_id: { value: "PC-5002" } } }, second: { tool: "get_order", args: { order_id: { from: "args.order_id" } } }, third: { tool: "get_order", args: { order_id: { value: "PC-5006" } } } };
    const g = gateway(shop({ tools: { update_address: { effect: "write", lookups: three } } }));
    expect((await g.call(move("PC-5006"))).isError).toBeUndefined();
    expect(reached.map((c) => `${c.tool} ${String(c.args.order_id)}`)).toEqual(["get_order PC-5002", "get_order PC-5006", "get_order PC-5006", "update_address PC-5006"]);
    reached = [];
    expect(said(await g.call(move("PC-9999")))).toContain('Lookup "second" (get_order) failed: the tool answered with an error (reason: lookup_failed)');
    expect(reached.map((c) => String(c.args.order_id))).toEqual(["PC-5002", "PC-9999"]); // `third` was not made, and neither was the write
    expect(row(1).lookups!.map((l) => [l.name, l.ok])).toEqual([["first", true], ["second", false]]);
  });

  test("nothing is kept from one call to the next: the same lookup is made again, and a fact that changed decides", async () => {
    const g = gateway(shop());
    expect((await g.call(move("PC-5002", "1 A Road"))).isError).toBeUndefined();
    await g.call({ tool: "ship_order", args: { order_id: "PC-5002" } });
    expect(said(await g.call(move("PC-5002", "2 B Road")))).toContain("The order has already left the warehouse");
    expect(reached.map((c) => c.tool)).toEqual(["get_order", "update_address", "ship_order", "get_order"]);
  });

  test("a version 1 policy: no lookup is ever made and nothing is recorded about lookups", async () => {
    const v1 = policy({ agents: { bot: { tools: ["*"] } }, tools: { update_address: { effect: "write" } } });
    await gateway(v1, {}).call(move("PC-5006"));
    expect(reached).toEqual([move("PC-5006")]);
    expect(row().lookups).toBeNull();
    expect(kinds()).toEqual(["run_started", "call_decided", "call_forwarded", "call_finished"]);
  });
});

describe("a lookup that fails denies the call", () => {
  /** Run one update_address with get_order answering in some broken way. */
  async function broken(answer: (call: Call, ctx: CallContext) => Promise<ToolResult> | ToolResult, top: Json = {}) {
    const g = gateway(shop({ top }), { customer_id: "C-101" }, {
      forward: async (call, ctx) => {
        reached.push(call);
        return call.tool === "get_order" ? answer(call, ctx) : textOf({ done: call.tool });
      },
    });
    const r = await g.call(move("PC-5002"));
    expect(r.isError).toBe(true);
    expect(said(r)).toContain("(reason: lookup_failed)");
    expect(reached.map((c) => c.tool)).toEqual(["get_order"]); // the write never went out
    expect(row()).toMatchObject({ decision: "deny", reason: "lookup_failed", check_no: 8, status: "blocked", forwarded: false });
    expect(row().lookups).toMatchObject([{ name: "order", tool: "get_order", args: { order_id: "PC-5002" }, ok: false, at: "decision" }]);
    return { text: said(r), lookup: row().lookups![0]! };
  }

  test("the tool answers with an error; the agent is not shown what the error said", async () => {
    const r = await broken(() => ({ ...textOf("order PC-5002 belongs to C-101, card 4111 1111 1111 1111"), isError: true }));
    expect(r.text).toBe('Blocked by checkpost: Lookup "order" (get_order) failed: the tool answered with an error (reason: lookup_failed). The call was not run. Do not retry it.');
    expect(JSON.stringify(r.lookup.result)).toContain("belongs to C-101, card [redacted:card]"); // the log has it, redacted
  });

  test("the call to the tool throws", async () => {
    const r = await broken(() => Promise.reject(new Error("connection reset while reading C-101")));
    expect(r.text).toContain("failed: the call to the tool failed");
    expect(r.text).not.toContain("C-101");
    expect(r.lookup.result).toEqual({ error: "connection reset while reading C-101" });
  });

  test("it does not answer within limits.lookup_timeout_s, and the lookup is told to stop", async () => {
    let signal: AbortSignal | undefined;
    const started = Date.now();
    const r = await broken((_call, ctx) => {
      signal = ctx.signal;
      return new Promise<ToolResult>(() => {}); // never answers
    }, { limits: { lookup_timeout_s: 1 } });
    expect(Date.now() - started).toBeGreaterThanOrEqual(950);
    expect(Date.now() - started).toBeLessThan(3000);
    expect(r.text).toContain('"get_order" did not answer within 1 seconds');
    expect(signal?.aborted).toBe(true);
  });

  test("an answer that comes after the timeout is dropped, and so is an error", async () => {
    for (const late of [() => textOf(orders["PC-5002"]), () => Promise.reject(new Error("too late"))]) {
      reached = [];
      const r = await broken(() => new Promise<ToolResult>((resolve) => setTimeout(resolve, 1200)).then(late), { limits: { lookup_timeout_s: 1 } });
      expect(r.text).toContain("did not answer within 1 seconds");
      await new Promise((resolve) => setTimeout(resolve, 300)); // let the late answer arrive: nothing may change
      expect(reached.map((c) => c.tool)).toEqual(["get_order"]);
      expect(store.listCalls(runId).length).toBe(1);
    }
  });

  test("the answer is not one JSON object: a list, a bare value, text, two text parts, no part, a picture", async () => {
    const one = orders["PC-5002"];
    const answers: ToolResult[] = [
      textOf([one]),
      textOf('"packed"'),
      textOf("42"),
      textOf("null"),
      textOf("order PC-5002 is packed"),
      { content: [{ type: "text", text: JSON.stringify(one) }, { type: "text", text: JSON.stringify(one) }] },
      { content: [] },
      { content: [{ type: "image", data: "aGk=", mimeType: "image/png" }] },
      { structuredContent: [one] as never, content: [{ type: "text", text: JSON.stringify(one) }] },
    ];
    for (const answer of answers) {
      reached = [];
      expect((await broken(() => answer)).text).toContain("the answer is not one JSON object");
    }
  });

  test("structured content is read when the result has one", async () => {
    const g = gateway(shop(), { customer_id: "C-101" }, {
      forward: async (call) => {
        reached.push(call);
        return call.tool === "get_order" ? { structuredContent: orders["PC-5006"], content: [{ type: "text", text: JSON.stringify(orders["PC-5002"]) }] } : textOf("done");
      },
    });
    // the structured content says C-103's order; the text part says C-101's. The structured content decides.
    expect(said(await g.call(move("PC-5002")))).toContain("That order belongs to another customer");
  });

  test("a from path that is missing, null or not a string, number or boolean: the lookup is not even sent", async () => {
    for (const order_id of [undefined, null, ["PC-5002"], { id: "PC-5002" }]) {
      reached = [];
      const g = gateway(shop());
      const r = await g.call({ tool: "update_address", args: { order_id, address: "x" } });
      expect(said(r)).toContain("(reason: lookup_failed)");
      expect(reached).toEqual([]);
      expect(row().lookups).toMatchObject([{ name: "order", tool: "get_order", ok: false, at: "decision" }]);
      expect(row().lookups![0]!.args).toBeUndefined();
    }
  });

  test("the looked-up tool's definition changed since it was pinned: its answer is not trusted", async () => {
    const g = gateway(shop(), { customer_id: "C-101" }, { toolChanged: (tool) => tool === "get_order" });
    const r = await g.call(move("PC-5002"));
    expect(said(r)).toContain('Lookup "order" (get_order) failed: the definition of "get_order" changed since it was pinned (reason: lookup_failed)');
    expect(reached).toEqual([]);
  });

  test("the tool server is gone: the lookup fails and the call is denied", async () => {
    const g = gateway(shop(), { customer_id: "C-101" }, { forward: () => Promise.reject(new Error("Not connected")) });
    expect(said(await g.call(move("PC-5002")))).toContain("(reason: lookup_failed)");
  });

  test("fail closed: when the lookup cannot be written to the log, nothing more is sent", async () => {
    const g = gateway(shop(), { customer_id: "C-101" }, {
      forward: async (call) => {
        reached.push(call);
        if (call.tool === "get_order") store.close(); // the log goes away while the lookup is out
        return textOf(orders["PC-5002"]);
      },
    });
    const r = await g.call(move("PC-5002"));
    expect(said(r)).toContain('checkpost did not run "update_address" because it could not write its log');
    expect(reached.map((c) => c.tool)).toEqual(["get_order"]);
  });
});

describe("every lookup is written to the log and kept on the call", () => {
  test("a lookup entry: tool, arguments, ok, and the result after redaction; rules read it as the tool returned it", async () => {
    const cardRule = { when: { field: "lookup.order.card", op: "eq", value: "4111 1111 1111 1111" }, then: "hold", reason: "Card on file needs a second look" };
    const g = gateway(shop({ tools: { update_address: { effect: "write", lookups: lookupOrder, rules: [cardRule] } } }));
    const call = g.call(move("PC-5002"));
    await answerNext({ approve: false });
    await call;
    // the rule matched on the real card number, so it read the unredacted result
    expect(row()).toMatchObject({ decision: "hold", reason: "rule", detail: "Card on file needs a second look" });
    // the log never holds it
    expect(lookupEntries()).toEqual([
      { call: row().id, step: 1, name: "order", tool: "get_order", args: { order_id: "PC-5002" }, ok: true, result: { id: "PC-5002", customer_id: "C-101", status: "packed", total: 620, card: "[redacted:card]" }, at: "decision" },
    ]);
    expect(row().lookups).toEqual([{ name: "order", tool: "get_order", args: { order_id: "PC-5002" }, ok: true, result: { id: "PC-5002", customer_id: "C-101", status: "packed", total: 620, card: "[redacted:card]" }, at: "decision" }]);
    expect(JSON.stringify(store.listAudit())).not.toContain("4111 1111");
    expect(JSON.stringify(store.listCalls(runId))).not.toContain("4111 1111");
  });

  test("the lookup entry comes before the decision it fed, and the chain still verifies", async () => {
    const g = gateway(shop());
    await g.call(move("PC-5002"));
    await g.call(move("PC-5006"));
    expect(kinds()).toEqual(["run_started", "lookup", "call_decided", "call_forwarded", "call_finished", "lookup", "call_decided"]);
    expect(lookupEntries().map((e) => [e.step, e.ok, (e.args as Json).order_id])).toEqual([[1, true, "PC-5002"], [2, true, "PC-5006"]]);
    expect(store.verifyChain().ok).toBe(true);
  });

  test("a failed lookup is logged with why", async () => {
    await gateway(shop()).call(move("PC-9999"));
    expect(lookupEntries()).toMatchObject([{ name: "order", tool: "get_order", args: { order_id: "PC-9999" }, ok: false, why: "the tool answered with an error", at: "decision" }]);
    expect(JSON.stringify(lookupEntries()[0]!.result)).toContain("[redacted:card]");
  });

  test("the run keeps its context, and the log has it from the first entry", async () => {
    gateway(shop(), { customer_id: "C-101", ticket_id: "T-77", card: "4111 1111 1111 1111" });
    expect(store.getRun(runId)!.context).toEqual({ customer_id: "C-101", ticket_id: "T-77", card: "[redacted:card]" });
    expect(JSON.parse(store.listAudit(runId)[0]!.body)).toEqual({ agent: "bot", customer: "peepal-cart", mode: "enforce", context: { customer_id: "C-101", ticket_id: "T-77", card: "[redacted:card]" } });
  });
});

describe("shadow mode still makes lookups", () => {
  test("they are reads: the lookup goes out, the verdict is logged, and the call is forwarded anyway", async () => {
    const g = gateway(shop({ top: { mode: "shadow" } }));
    expect((await g.call(move("PC-5006"))).isError).toBeUndefined();
    expect((await g.call(move("PC-9999"))).isError).toBeUndefined();
    expect(reached.map((c) => c.tool)).toEqual(["get_order", "update_address", "get_order", "update_address"]);
    expect(store.listCalls(runId).map((c) => `${c.decision}/${c.reason}/${c.status}`)).toEqual(["deny/rule/forwarded", "deny/lookup_failed/forwarded"]);
    expect(row().lookups).toMatchObject([{ name: "order", ok: true }]);
  });
});

describe("a held call: the lookups are made again when a person approves", () => {
  test("nothing changed: two lookups, one at the decision and one at approval, then the refund", async () => {
    const g = gateway(shop());
    const call = g.call(refund("PC-5002"));
    await answerNext({ approve: true, by: "meera" });
    expect((await call).isError).toBeUndefined();
    expect(reached.map((c) => c.tool)).toEqual(["get_order", "get_order", "create_refund"]);
    expect(row().lookups!.map((l) => [l.name, l.at, l.ok])).toEqual([["order", "decision", true], ["order", "approval", true]]);
    expect(kinds()).toEqual(["run_started", "lookup", "call_decided", "approval_requested", "approval_approved", "lookup", "call_forwarded", "call_finished"]);
  });

  test("the order ships while the refund waits: approved, but not forwarded", async () => {
    const g = gateway(shop());
    const call = g.call(refund("PC-5002"));
    await answerNext({ approve: true, by: "meera" }, () => (orders["PC-5002"]!.status = "shipped"));
    const r = await call;
    expect(said(r)).toBe('Blocked by checkpost: "create_refund" was approved, but it can no longer go through: No refund while the order is on its way (reason: rule). The call was not run. Do not retry it.');
    expect(reached.map((c) => c.tool)).toEqual(["get_order", "get_order"]); // no refund reached the server
    expect(row()).toMatchObject({ decision: "hold", status: "refused", forwarded: false });
    expect(row().lookups!.map((l) => [l.at, (l.result as Order).status])).toEqual([["decision", "packed"], ["approval", "shipped"]]);
  });

  test("the lookup no longer answers at approval: not forwarded", async () => {
    const g = gateway(shop());
    const call = g.call(refund("PC-5002"));
    await answerNext({ approve: true }, () => delete orders["PC-5002"]);
    expect(said(await call)).toContain("it can no longer go through: Lookup \"order\" (get_order) failed: the tool answered with an error (reason: lookup_failed)");
    expect(reached.map((c) => c.tool)).toEqual(["get_order", "get_order"]);
    expect(row()).toMatchObject({ status: "refused", forwarded: false });
  });

  test("rejected or timed out: no second lookup, nothing forwarded", async () => {
    const g = gateway(shop({ top: { approval: { timeout_s: 0.05 } } }));
    const rejected = g.call(refund("PC-5002"));
    await answerNext({ approve: false });
    await rejected;
    await g.call(refund("PC-5002", 301)); // nobody answers
    expect(reached.map((c) => c.tool)).toEqual(["get_order", "get_order"]); // one lookup per decision, none at approval
    expect(store.listCalls(runId).map((c) => c.status)).toEqual(["rejected", "timeout"]);
  });

  test("edited arguments pointing at another customer's order: the lookup is made for the new order, and the edit is refused", async () => {
    const g = gateway(shop());
    const call = g.call(refund("PC-5002"));
    await answerNext({ approve: true, by: "meera", edit: { order_id: "PC-5006" } });
    const r = await call;
    expect(said(r)).toContain("it can no longer go through: That order belongs to another customer (reason: rule)");
    expect(reached).toEqual([{ tool: "get_order", args: { order_id: "PC-5002" } }, { tool: "get_order", args: { order_id: "PC-5006" } }]);
    expect(row()).toMatchObject({ status: "refused", forwarded: false });
    expect(row().lookups!.map((l) => [l.at, l.args!.order_id])).toEqual([["decision", "PC-5002"], ["approval", "PC-5006"]]);
  });

  test("a harmless edit: the lookup is made again and the edited call goes out", async () => {
    const g = gateway(shop());
    const call = g.call(refund("PC-5002", 300));
    await answerNext({ approve: true, edit: { amount: 120 } });
    expect((await call).isError).toBeUndefined();
    expect(reached.at(-1)).toEqual({ tool: "create_refund", args: { order_id: "PC-5002", amount: 120 } });
    expect(reached.map((c) => c.tool)).toEqual(["get_order", "get_order", "create_refund"]);
  });

  test("an edit that removes what the lookup needs: no lookup can be made, so nothing is forwarded", async () => {
    const g = gateway(shop());
    const call = g.call(refund("PC-5002"));
    await answerNext({ approve: true, edit: { order_id: null } });
    expect(said(await call)).toContain("(reason: lookup_failed)");
    expect(reached.map((c) => c.tool)).toEqual(["get_order"]);
  });
});

describe("calls that arrive while a lookup is out", () => {
  test("each call keeps the step it arrived with, and the step cap counts calls, not lookups", async () => {
    const slow = async (call: Call): Promise<ToolResult> => {
      if (call.tool === "get_order") await new Promise((r) => setTimeout(r, call.args.order_id === "PC-5002" ? 60 : 5));
      return shopServer(call);
    };
    const g = gateway(shop({ top: { limits: { max_steps: 2 } } }), { customer_id: "C-101" }, { forward: slow });
    // the first call's lookup is slow, so the second and third are decided while it is still out
    const results = await Promise.all([g.call(move("PC-5002")), g.call(move("PC-5006")), g.call(move("PC-5002", "9 Late Road"))]);
    expect(results.map((r) => (r.isError ? said(r).match(/reason: (\w+)/)![1] : "ok"))).toEqual(["ok", "rule", "step_cap"]);
    expect(store.listCalls(runId).map((c) => [c.step, c.reason])).toEqual([[1, "effect_default"], [2, "rule"], [3, "step_cap"]]);
  });
});

describe("a tool with no lookups", () => {
  test("is decided before call() gives control back, as it was before there were lookups", async () => {
    const g = gateway(shop({ tools: { cancel_order: { effect: "irreversible" } }, agent: { tools: ["cancel_order", "ship_order"] } }));
    const waiting = g.call({ tool: "cancel_order", args: { order_id: "PC-5002" } });
    // no await yet: the call is already on record and already in the approval queue
    expect(store.listCalls(runId).map((c) => [c.tool, c.decision, c.lookups])).toEqual([["cancel_order", "hold", null]]);
    const [approval] = store.listApprovals("pending");
    expect(approval).toMatchObject({ tool: "cancel_order" });
    store.decideApproval(approval!.id, { approve: false, by: "meera" });
    expect((await waiting).isError).toBe(true);
    expect(reached).toEqual([]); // nothing was looked up and nothing was sent
  });

  test("a version 1 policy never sends a call of its own to the tool server", async () => {
    const p = policy({ agents: { bot: { tools: ["*"] } }, tools: { get_order: { effect: "read" }, ship_order: { effect: "write" } } });
    const g = gateway(p, {});
    await g.call({ tool: "ship_order", args: { order_id: "PC-5002" } });
    await g.call({ tool: "get_order", args: { order_id: "PC-5002" } });
    expect(reached.map((c) => c.tool)).toEqual(["ship_order", "get_order"]);
    expect(kinds()).not.toContain("lookup");
  });
});
