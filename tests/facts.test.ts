// "Context and lookups (version 2)" in docs/POLICY.md, sentence by sentence, against the pure engine. The
// gateway's part (making the lookups, the timeout, the log) is in gateway-lookups.test.ts.
import { describe, expect, test } from "vitest";
import {
  beforeLookups, callKey, checkArguments, decide, evaluate, lookupFacts, missingContext, newRunState, onApproval, planLookups, simulate,
  type Call, type Condition, type Facts, type LookupOutcome, type Policy, type Verdict,
} from "../src/index.ts";
import { policy } from "./policies.ts";

type Json = Record<string, unknown>;
const fresh = newRunState();
const brief = (v: Verdict) => `${v.decision}/${v.reason}`;
const ok = (result: Json): LookupOutcome => ({ ok: true, result });
const failed: LookupOutcome = { ok: false, why: "the tool answered with an error" };

const ORDER = { id: "PC-5006", customer_id: "C-103", status: "placed", total: 980, tags: ["fragile", "gift"], address: { city: "Ahmedabad" } };
const MINE: Json = { customer_id: "C-103" };
const move: Call = { tool: "update_address", args: { order_id: "PC-5006", address: "14 Lake Road" } };

/** The page's example, plus whatever a test needs. */
function page(change: { tool?: Json; tools?: Json; top?: Json; agent?: Json } = {}): Policy {
  return policy({
    version: 2,
    agents: { "support-bot": { tools: ["get_order", "update_address"], context: ["customer_id"], ...change.agent } },
    tools: {
      get_order: { effect: "read" },
      update_address: {
        effect: "write",
        lookups: { order: { tool: "get_order", args: { order_id: { from: "args.order_id" } } } },
        rules: [
          { when: { field: "lookup.order.customer_id", op: "ne", value_from: "context.customer_id" }, then: "deny", reason: "That order belongs to another customer" },
          { when: { field: "lookup.order.status", op: "not_in", value: ["placed", "packed"] }, then: "deny", reason: "The order has already left the warehouse" },
        ],
        ...change.tool,
      },
      ...change.tools,
    },
    ...change.top,
  });
}
const facts = (order: Json | LookupOutcome = ORDER, context: Json = MINE): Facts => ({ context, lookups: { order: "ok" in order && typeof order.ok === "boolean" ? (order as LookupOutcome) : ok(order as Json) } });
const judge = (p: Policy, call: Call, f: Facts) => decide(p, "support-bot", fresh, call, false, f);

/** One tool whose single rule is the condition under test: deny when it is true. */
function one(cond: Json, lookups: Json = { order: { tool: "get_order" } }): Policy {
  return policy({
    version: 2,
    agents: { bot: { tools: ["*"] } },
    tools: { get_order: { effect: "read" }, act: { effect: "write", lookups, rules: [{ when: cond, then: "deny", reason: "matched" }] } },
  });
}
/** "true", "false" or "bad" for one condition, given arguments, context and the result of lookup `order`. */
function outcome(cond: Json, args: Json = {}, context: Json = {}, order: Json = ORDER): string {
  const v = decide(one(cond), "bot", fresh, { tool: "act", args }, false, { context, lookups: { order: ok(order) } });
  return v.reason === "bad_arguments" ? "bad" : v.reason === "rule" ? "true" : v.reason === "effect_default" ? "false" : brief(v);
}

describe("the page's example", () => {
  const p = page();
  test("the customer's own open order: allowed", () => {
    expect(judge(p, move, facts())).toMatchObject({ decision: "allow", reason: "effect_default", check: 16 });
  });
  test("another customer's order: denied by the first rule", () => {
    expect(judge(p, move, facts(ORDER, { customer_id: "C-101" }))).toMatchObject({ decision: "deny", reason: "rule", check: 10, detail: "That order belongs to another customer", rule: { index: 0 } });
  });
  test("an order that already left: denied by the second rule", () => {
    expect(judge(p, move, facts({ ...ORDER, status: "shipped" }))).toMatchObject({ decision: "deny", reason: "rule", check: 10, detail: "The order has already left the warehouse" });
  });
});

describe("context: what the run is about", () => {
  const p = page();

  test("a key the agent must carry is not set: every call of the run is denied (no_context)", () => {
    for (const context of [{}, undefined, { ticket: "T-1" }]) {
      expect(judge(p, move, { context, lookups: { order: ok(ORDER) } })).toMatchObject({ decision: "deny", reason: "no_context", check: 7 });
      expect(judge(p, { tool: "get_order", args: { order_id: "PC-5006" } }, { context })).toMatchObject({ decision: "deny", reason: "no_context", check: 7 });
    }
    expect(missingContext(p, "support-bot", {})).toEqual(["customer_id"]);
    expect(missingContext(p, "support-bot", MINE)).toEqual([]);
  });

  test("the whole run: every call is denied, and each one still counts as a step", () => {
    const steps = simulate(p, "support-bot", [{ tool: "get_order", args: { order_id: "A" } }, { ...move, lookups: { order: ORDER } }, { tool: "get_order", args: { order_id: "B" } }], {}, {});
    expect(steps.map((s) => brief(s.verdict))).toEqual(["deny/no_context", "deny/no_context", "deny/no_context"]);
    expect(steps.map((s) => s.forwarded)).toEqual([false, false, false]);
    expect(steps.at(-1)!.state.steps).toBe(3);
  });

  test("a key with an empty value counts as not set", () => {
    for (const customer_id of ["", "   ", "\t\n", "\u3000"]) expect(brief(judge(p, move, facts(ORDER, { customer_id })))).toBe("deny/no_context");
  });

  test("context is named strings: a value that is not a string counts as not set", () => {
    for (const customer_id of [103, true, null, ["C-103"], { id: "C-103" }]) expect(brief(judge(p, move, facts(ORDER, { customer_id })))).toBe("deny/no_context");
  });

  test("every key in the list is needed, and the message names the ones that are missing", () => {
    const two = page({ agent: { context: ["customer_id", "ticket_id"] } });
    const v = judge(two, move, facts(ORDER, { customer_id: "C-103" }));
    expect(v).toMatchObject({ reason: "no_context", check: 7 });
    expect(v.detail).toContain('"ticket_id"');
    expect(v.detail).not.toContain('"customer_id"');
    expect(brief(judge(two, move, facts(ORDER, { customer_id: "C-103", ticket_id: "T-9" })))).toBe("allow/effect_default");
  });

  test("an agent with no context list, or an empty one, needs nothing", () => {
    for (const context of [undefined, []]) {
      const q = page({ agent: { context }, tool: { rules: [] } });
      expect(brief(judge(q, move, facts(ORDER, {})))).toBe("allow/effect_default");
    }
  });

  test("a run may carry keys the agent does not list, and rules can read them", () => {
    const q = page({ tool: { rules: [{ when: { field: "context.channel", op: "eq", value: "phone" }, then: "hold", reason: "Phone tickets get a second look" }] } });
    expect(judge(q, move, facts(ORDER, { ...MINE, channel: "Phone " }))).toMatchObject({ decision: "hold", reason: "rule", check: 13 });
    expect(brief(judge(q, move, facts(ORDER, { ...MINE, channel: "chat" })))).toBe("allow/effect_default");
    // an unlisted key that is not set is a missing field, not no_context
    expect(brief(judge(q, move, facts(ORDER, MINE)))).toBe("deny/bad_arguments");
  });

  test("no tool call can change it: an argument called context is not the run's context", () => {
    const smuggle: Call = { tool: "update_address", args: { ...move.args, context: { customer_id: "C-101" } } };
    expect(brief(judge(p, smuggle, facts(ORDER, { customer_id: "C-101" })))).toBe("deny/rule"); // the run is C-101's, the order is C-103's
    expect(brief(judge(p, smuggle, facts(ORDER, MINE)))).toBe("allow/effect_default"); // the run is C-103's, whatever the argument says
    expect(brief(judge(p, smuggle, facts(ORDER, {})))).toBe("deny/no_context");
  });

  test("the order of the checks: 1 to 6 come before no_context, and no_context before lookups and arguments", () => {
    const q = page({ top: { limits: { max_steps: 1, max_repeat: 1 } } });
    const none: Facts = { context: {}, lookups: { order: failed } };
    expect(decide(q, "nobody", fresh, move, false, none).reason).toBe("unknown_agent");
    expect(decide(q, "support-bot", fresh, { tool: "nope", args: {} }, false, none).reason).toBe("unknown_tool");
    expect(decide(page({ agent: { tools: ["get_order"] } }), "support-bot", fresh, move, false, none).reason).toBe("not_allowed");
    expect(decide(q, "support-bot", fresh, move, true, none).reason).toBe("tool_changed");
    expect(decide(q, "support-bot", { ...fresh, steps: 1 }, move, false, none).reason).toBe("step_cap");
    expect(decide(q, "support-bot", { ...fresh, repeats: { [callKey(move)]: 1 } }, move, false, none).reason).toBe("repeat_cap");
    expect(decide(q, "support-bot", fresh, move, false, none)).toMatchObject({ reason: "no_context", check: 7 }); // 7 beats 8
    expect(decide(q, "support-bot", fresh, { tool: "update_address", args: {} }, false, { context: {} }).reason).toBe("no_context"); // 7 beats 8 and 9
  });

  test("beforeLookups is checks 1 to 7 and nothing else", () => {
    expect(beforeLookups(p, "support-bot", fresh, move, false, {})).toMatchObject({ reason: "no_context", check: 7 });
    expect(beforeLookups(p, "support-bot", fresh, move, false, MINE)).toBeNull();
    expect(beforeLookups(p, "support-bot", fresh, { tool: "update_address", args: {} }, false, MINE)).toBeNull(); // a missing argument is not its business
  });
});

describe("lookups: facts fetched before the decision", () => {
  const p = page();

  test("each one names a tool and its arguments: from the call, from the context, or a fixed value", () => {
    const q = page({
      tool: {
        lookups: {
          order: { tool: "get_order", args: { order_id: { from: "args.order_id" }, deep: { from: "args.where.city" }, who: { from: "context.customer_id" }, fields: { value: "status" }, limit: { value: 1 }, strict: { value: true } } },
        },
        rules: [],
      },
    });
    const call: Call = { tool: "update_address", args: { order_id: "PC-5006", where: { city: "Pune" } } };
    expect(planLookups(q, call, MINE)).toEqual([{ name: "order", tool: "get_order", ok: true, args: { order_id: "PC-5006", deep: "Pune", who: "C-103", fields: "status", limit: 1, strict: true } }]);
  });

  test("the argument is sent as it is: not trimmed, not lower-cased, numbers and booleans kept", () => {
    const q = page({ tool: { lookups: { order: { tool: "get_order", args: { a: { from: "args.a" }, b: { from: "args.b" }, c: { from: "args.c" } } } }, rules: [] } });
    expect(planLookups(q, { tool: "update_address", args: { a: " PC-5006 ", b: 0, c: false } }, MINE)[0]).toMatchObject({ ok: true, args: { a: " PC-5006 ", b: 0, c: false } });
  });

  test("in the order they are written", () => {
    const q = page({ tool: { lookups: { second: { tool: "get_order" }, first: { tool: "get_order" }, order: { tool: "get_order" } }, rules: [] } });
    expect(planLookups(q, move, MINE).map((l) => l.name)).toEqual(["second", "first", "order"]);
  });

  test("a tool with no lookups, an unknown tool, a version 1 policy: nothing to look up", () => {
    expect(planLookups(p, { tool: "get_order", args: {} }, MINE)).toEqual([]);
    expect(planLookups(p, { tool: "nope", args: {} }, MINE)).toEqual([]);
    expect(planLookups(policy({ agents: { bot: { tools: ["*"] } }, tools: { x: { effect: "read" } } }), { tool: "x", args: {} })).toEqual([]);
  });

  test("a lookup fails when a from path is missing, null, or not a string, number or boolean", () => {
    for (const order_id of [undefined, null, ["PC-5006"], { id: "PC-5006" }, [], {}]) {
      const call: Call = { tool: "update_address", args: { order_id, address: "x" } };
      expect(planLookups(p, call, MINE)[0]).toMatchObject({ name: "order", tool: "get_order", ok: false });
      // even when a result is on the table, the call is denied: the lookup could not have been made
      expect(judge(p, call, facts())).toMatchObject({ decision: "deny", reason: "lookup_failed", check: 8 });
    }
    for (const order_id of ["PC-5006", 5006, 0, true, false]) expect(planLookups(p, { tool: "update_address", args: { order_id } }, MINE)[0]!.ok).toBe(true);
    // an empty string is a string, but nothing can be looked up by it: read the strict way (see "open points" below)
    expect(planLookups(p, { tool: "update_address", args: { order_id: "" } }, MINE)[0]!.ok).toBe(false);
  });

  test("a from path through something that is not an object, or into context that is not set, fails too", () => {
    const q = page({ tool: { lookups: { order: { tool: "get_order", args: { a: { from: "args.order.id" } } } }, rules: [] } });
    expect(planLookups(q, { tool: "update_address", args: { order: "PC-5006" } }, MINE)[0]!.ok).toBe(false);
    expect(planLookups(q, { tool: "update_address", args: { order: { id: "PC-5006" } } }, MINE)[0]!.ok).toBe(true);
    const c = page({ agent: { context: [] }, tool: { lookups: { order: { tool: "get_order", args: { who: { from: "context.customer_id" } } } }, rules: [] } });
    for (const context of [{}, { customer_id: "" }, { customer_id: 7 }]) {
      expect(planLookups(c, move, context)[0]!.ok).toBe(false);
      expect(brief(decide(c, "support-bot", fresh, move, false, { context, lookups: { order: ok(ORDER) } }))).toBe("deny/lookup_failed");
    }
  });

  test("the tool answers with an error, does not answer in time, or the answer is not one JSON object: lookup_failed", () => {
    expect(judge(p, move, facts(failed))).toMatchObject({ decision: "deny", reason: "lookup_failed", check: 8 });
    expect(judge(p, move, facts({ ok: false, why: '"get_order" did not answer within 5 seconds' })).detail).toBe('Lookup "order" (get_order) failed: "get_order" did not answer within 5 seconds.');
    for (const result of [[ORDER], "placed", 7, null]) {
      expect(brief(judge(p, move, { context: MINE, lookups: { order: { ok: true, result: result as never } } }))).toBe("deny/lookup_failed");
    }
  });

  test("a lookup the tool defines that was not made counts as failed", () => {
    expect(brief(judge(p, move, { context: MINE }))).toBe("deny/lookup_failed");
    expect(brief(judge(p, move, { context: MINE, lookups: {} }))).toBe("deny/lookup_failed");
    expect(brief(judge(p, move, { context: MINE, lookups: { other: ok(ORDER) } }))).toBe("deny/lookup_failed");
  });

  test("when one lookup fails the call is denied, and the first failure is the one reported", () => {
    const q = page({ tool: { lookups: { order: { tool: "get_order", args: { order_id: { from: "args.order_id" } } }, customer: { tool: "get_order", args: { id: { from: "context.customer_id" } } } }, rules: [] } });
    const both = { order: ok(ORDER), customer: ok({ tier: "gold" }) };
    expect(brief(judge(q, move, { context: MINE, lookups: both }))).toBe("allow/effect_default");
    expect(judge(q, move, { context: MINE, lookups: { ...both, customer: failed } }).detail).toContain('Lookup "customer"');
    expect(judge(q, move, { context: MINE, lookups: { order: failed, customer: failed } }).detail).toContain('Lookup "order"');
    expect(judge(q, move, { context: MINE, lookups: { order: failed } }).detail).toContain('Lookup "order"');
    // lookupFacts stops at the first failure, as the gateway does: the remaining lookups are not made
    expect(Object.keys(lookupFacts(q, move, { order: null, customer: { tier: "gold" } }, MINE))).toEqual(["order"]);
    expect(Object.keys(lookupFacts(q, move, { order: ORDER, customer: { tier: "gold" } }, MINE))).toEqual(["order", "customer"]);
  });

  test("a failed lookup denies even when no rule reads it", () => {
    const q = page({ tool: { rules: [] } });
    expect(brief(judge(q, move, facts(failed)))).toBe("deny/lookup_failed");
    expect(brief(judge(q, move, facts()))).toBe("allow/effect_default");
  });

  test("lookup_failed comes before bad_arguments, a deny rule, the spend cap and the budgets", () => {
    const q = page({
      tool: { cost: 5, rules: [{ when: { field: "address", op: "contains", value: "lake" }, then: "deny" }, { when: { field: "missing", op: "eq", value: "x" }, then: "deny" }] },
      top: { limits: { max_spend: 1 }, budgets: [{ name: "b", tool: "update_address", field: "amount", max: 1, per: "run" }] },
    });
    expect(judge(q, move, facts(failed))).toMatchObject({ reason: "lookup_failed", check: 8 });
    expect(judge(q, move, facts())).toMatchObject({ reason: "bad_arguments", check: 9 });
  });

  test("the agent's tools list does not apply to a lookup", () => {
    const q = page({ agent: { tools: ["update_address"] } });
    expect(brief(judge(q, move, facts()))).toBe("allow/effect_default");
    expect(brief(judge(q, { tool: "get_order", args: { order_id: "PC-5006" } }, facts()))).toBe("deny/not_allowed");
  });

  test("the looked-up tool's own rules and lookups are not applied", () => {
    const q = page({
      tools: {
        get_order: {
          effect: "read",
          lookups: { inner: { tool: "get_order", args: { order_id: { from: "args.nothing" } } } },
          rules: [{ when: { field: "order_id", op: "starts_with", value: "PC-" }, then: "deny", reason: "Never read PC orders" }, { when: { field: "must_have", op: "eq", value: "x" }, then: "deny" }],
        },
      },
    });
    // the write is judged on the looked-up fact alone; the read tool's deny rule, bad arguments and failing lookup play no part
    expect(planLookups(q, move, MINE)).toEqual([{ name: "order", tool: "get_order", ok: true, args: { order_id: "PC-5006" } }]);
    expect(brief(judge(q, move, facts()))).toBe("allow/effect_default");
    // the agent calling the read tool itself is judged by those rules as usual
    expect(brief(judge(q, { tool: "get_order", args: { order_id: "PC-5006" } }, { context: MINE }))).toBe("deny/lookup_failed");
  });

  test("it may be the same tool the lookup is defined on", () => {
    const q = policy({
      version: 2,
      agents: { bot: { tools: ["get_order"] } },
      tools: { get_order: { effect: "read", lookups: { self: { tool: "get_order", args: { order_id: { from: "args.order_id" } } } }, rules: [{ when: { field: "lookup.self.customer_id", op: "ne", value_from: "context.customer_id" }, then: "deny", reason: "Not this customer's order" }] } },
    });
    const call: Call = { tool: "get_order", args: { order_id: "PC-5006" } };
    expect(planLookups(q, call, MINE)).toEqual([{ name: "self", tool: "get_order", ok: true, args: { order_id: "PC-5006" } }]);
    expect(brief(decide(q, "bot", fresh, call, false, { context: MINE, lookups: { self: ok(ORDER) } }))).toBe("allow/effect_default");
    expect(brief(decide(q, "bot", fresh, call, false, { context: { customer_id: "C-101" }, lookups: { self: ok(ORDER) } }))).toBe("deny/rule");
  });

  test("it is not a step, not a repeat and costs nothing", () => {
    const q = page({ tools: { get_order: { effect: "read", cost: 1 } }, tool: { cost: 0.25, rules: [] }, top: { limits: { max_steps: 3, max_repeat: 1, max_spend: 0.5 } } });
    const call = { ...move, lookups: { order: ORDER } };
    const other = { tool: "update_address", args: { order_id: "PC-5006", address: "9 Hill Road" }, lookups: { order: ORDER } };
    const steps = simulate(q, "support-bot", [call, other, { tool: "get_order", args: { order_id: "PC-5006" } }], {}, MINE);
    // two writes, each with a lookup of get_order (cost 1, the same arguments both times): 2 steps, spend 0.5, no repeat
    expect(steps.map((s) => brief(s.verdict))).toEqual(["allow/effect_default", "allow/effect_default", "deny/spend_cap"]);
    expect(steps[1]!.state).toMatchObject({ steps: 2, spend: 0.5 });
    expect(Object.keys(steps[1]!.state.repeats)).toEqual([callKey(move), callKey(other)]);
  });

  test("nothing is kept from one call to the next: each call is decided on its own lookup", () => {
    const steps = simulate(p, "support-bot", [
      { ...move, lookups: { order: ORDER } },
      { tool: "update_address", args: { order_id: "PC-5006", address: "9 Hill Road" }, lookups: { order: { ...ORDER, status: "shipped" } } },
      { tool: "update_address", args: { order_id: "PC-5006", address: "1 New Road" }, lookups: {} },
    ], {}, MINE);
    expect(steps.map((s) => brief(s.verdict))).toEqual(["allow/effect_default", "deny/rule", "deny/lookup_failed"]);
  });

  test("rules read the result as the tool returned it: nested values, numbers, lists", () => {
    expect(outcome({ field: "lookup.order.address.city", op: "eq", value: "ahmedabad" })).toBe("true");
    expect(outcome({ field: "lookup.order.total", op: "gt", value: 500 })).toBe("true");
    expect(outcome({ field: "lookup.order.total", op: "eq", value: "980" })).toBe("bad"); // nothing is converted
    expect(outcome({ field: "lookup.order.tags", op: "eq", value: "gift" })).toBe("true"); // a list: true for at least one item
    expect(outcome({ field: "lookup.order.tags", op: "eq", value: "frozen" })).toBe("false");
    expect(outcome({ field: "lookup.order.address", op: "eq", value: "x" })).toBe("bad"); // an object is not a string
    expect(outcome({ field: "lookup.order.status.code", op: "eq", value: "x" })).toBe("bad"); // a path through a string
  });

  test("in shadow mode the verdict is the same and the call is forwarded anyway", () => {
    const q = page({ top: { mode: "shadow" } });
    const steps = simulate(q, "support-bot", [{ ...move, lookups: { order: { ...ORDER, status: "shipped" } } }, { ...move, lookups: { order: null } }, { ...move, lookups: { order: ORDER } }], {}, MINE);
    expect(steps.map((s) => `${brief(s.verdict)}/${s.forwarded}`)).toEqual(["deny/rule/true", "deny/lookup_failed/true", "allow/effect_default/true"]);
  });
});

describe("paths", () => {
  test("a path with no prefix is an argument path, and args. says the same thing", () => {
    expect(outcome({ field: "amount", op: "gt", value: 10 }, { amount: 11 })).toBe("true");
    expect(outcome({ field: "args.amount", op: "gt", value: 10 }, { amount: 11 })).toBe("true");
    expect(outcome({ field: "args.customer.email", op: "ends_with", value: "@evil.example" }, { customer: { email: "X@EVIL.example " } })).toBe("true");
    expect(outcome({ field: "args.amount", op: "gt", value: 10 }, {})).toBe("bad");
  });

  test("an argument that is itself called context is written args.context; context. is the run's context", () => {
    const args = { context: { customer_id: "C-101" } };
    expect(outcome({ field: "args.context.customer_id", op: "eq", value: "C-101" }, args, { customer_id: "C-103" })).toBe("true");
    expect(outcome({ field: "context.customer_id", op: "eq", value: "C-101" }, args, { customer_id: "C-103" })).toBe("false");
    expect(outcome({ field: "context.customer_id", op: "eq", value: "C-103" }, args, { customer_id: "C-103" })).toBe("true");
    expect(outcome({ field: "context.customer_id", op: "eq", value: "C-101" }, args, {})).toBe("bad"); // not set in the run; the argument does not fill in
    // the bare word is an argument path, since it has none of the prefixes in front
    expect(outcome({ field: "context", op: "eq", value: "vip" }, { context: "VIP" }, { customer_id: "C-103" })).toBe("true");
    expect(outcome({ field: "args.context", op: "eq", value: "vip" }, { context: "VIP" })).toBe("true");
  });

  test("an argument called args or lookup is reached the same way", () => {
    expect(outcome({ field: "args.args.x", op: "eq", value: "1" }, { args: { x: "1" } })).toBe("true");
    expect(outcome({ field: "args.lookup.order.status", op: "eq", value: "shipped" }, { lookup: { order: { status: "shipped" } } })).toBe("true");
    expect(outcome({ field: "lookup.order.status", op: "eq", value: "shipped" }, { lookup: { order: { status: "shipped" } } })).toBe("false"); // the real lookup says placed
  });

  test("a field under context. or lookup. that is missing or null is bad_arguments, unless the condition is optional", () => {
    for (const field of ["context.tier", "lookup.order.shipped_on"]) {
      expect(outcome({ field, op: "eq", value: "x" }, {}, {}, { ...ORDER, shipped_on: null })).toBe("bad");
      expect(outcome({ field, op: "eq", value: "x", optional: true }, {}, {}, { ...ORDER, shipped_on: null })).toBe("false");
    }
    expect(outcome({ field: "context.tier", op: "eq", value: "x", optional: true }, {}, { tier: "" })).toBe("false"); // empty counts as not set
    expect(outcome({ field: "context.tier", op: "eq", value: "x" }, {}, { tier: "" })).toBe("bad");
  });

  test("a wrong type under context. or lookup. is bad_arguments, with or without optional", () => {
    for (const optional of [false, true]) {
      expect(outcome({ field: "context.tier", op: "gt", value: 1, optional }, {}, { tier: "3" })).toBe("bad"); // context is strings
      expect(outcome({ field: "lookup.order.total", op: "contains", value: "9", optional })).toBe("bad");
      expect(outcome({ field: "context.tier.level", op: "eq", value: "x", optional }, {}, { tier: "gold" })).toBe("bad"); // a path through a string
    }
  });

  test("a version 1 policy reads none of the prefixes: the same words are argument paths, exactly as before", () => {
    const v1 = policy({ agents: { bot: { tools: ["*"] } }, tools: { act: { effect: "write", rules: [{ when: { field: "context.customer_id", op: "eq", value: "C-101" }, then: "deny" }, { when: { field: "args.x", op: "eq", value: "1", optional: true }, then: "deny" }] } } });
    const run = (args: Json, context: Json = {}) => brief(decide(v1, "bot", fresh, { tool: "act", args }, false, { context }));
    expect(run({ context: { customer_id: "C-101" } })).toBe("deny/rule");
    expect(run({ context: { customer_id: "C-999" } }, { customer_id: "C-101" })).toBe("allow/effect_default"); // the run's context is not read
    expect(run({}, { customer_id: "C-101" })).toBe("deny/bad_arguments");
    expect(run({ context: { customer_id: "x" }, args: { x: "1" } })).toBe("deny/rule");
    expect(run({ context: { customer_id: "x" }, x: "1" })).toBe("allow/effect_default");
  });

  test("a budget field is an argument path, with or without args. in front", () => {
    for (const field of ["amount", "args.amount"]) {
      const q = policy({ version: 2, agents: { bot: { tools: ["*"] } }, tools: { pay: { effect: "write" } }, budgets: [{ name: "b", tool: "pay", field, max: 100, per: "run" }] });
      const steps = simulate(q, "bot", [{ tool: "pay", args: { amount: 60 } }, { tool: "pay", args: { amount: 50 } }, { tool: "pay", args: {} }]);
      expect(steps.map((s) => brief(s.verdict))).toEqual(["allow/effect_default", "deny/budget", "deny/bad_arguments"]);
    }
  });
});

describe("value_from", () => {
  const from = (op: string, value_from: string, extra: Json = {}) => ({ field: "x", op, value_from, ...extra });

  test("the value found there is used as if it had been written in the file", () => {
    expect(outcome(from("eq", "context.customer_id"), { x: "C-103" }, MINE)).toBe("true");
    expect(outcome(from("ne", "context.customer_id"), { x: "C-103" }, MINE)).toBe("false");
    expect(outcome(from("eq", "args.y"), { x: 5, y: 5 })).toBe("true");
    expect(outcome(from("eq", "args.y"), { x: true, y: false })).toBe("false");
    expect(outcome(from("gt", "lookup.order.total"), { x: 981 })).toBe("true");
    expect(outcome(from("lte", "lookup.order.total"), { x: 980 })).toBe("true");
    expect(outcome(from("in", "lookup.order.tags"), { x: "GIFT" })).toBe("true");
    expect(outcome(from("not_in", "lookup.order.tags"), { x: "frozen" })).toBe("true");
    expect(outcome(from("in", "args.allowed"), { x: 3, allowed: [1, 2, 3] })).toBe("true");
    expect(outcome(from("contains", "lookup.order.address.city"), { x: "Deliver to AHMEDABAD east" })).toBe("true");
    expect(outcome(from("starts_with", "context.prefix"), { x: "PC-5006" }, { prefix: "pc-" })).toBe("true");
    expect(outcome(from("not_ends_with", "context.domain"), { x: "a@evil.example" }, { domain: "@peepalcart.example" })).toBe("true");
  });

  test("strings are cleaned on both sides before comparing, as always", () => {
    expect(outcome({ field: "lookup.order.customer_id", op: "eq", value_from: "context.customer_id" }, {}, { customer_id: "  c-103 " })).toBe("true");
    expect(outcome({ field: "lookup.order.customer_id", op: "ne", value_from: "context.customer_id" }, {}, { customer_id: "Ｃ-１０３" })).toBe("false"); // full-width, NFKC
    expect(outcome({ field: "lookup.order.customer_id", op: "eq", value_from: "context.customer_id" }, {}, { customer_id: "c-103" }, { ...ORDER, customer_id: " C-103\n" })).toBe("true");
    expect(outcome(from("in", "lookup.order.tags"), { x: " Fragile " })).toBe("true");
  });

  test("it must fit the op: a string, number or boolean for eq and ne", () => {
    for (const y of ["a", 1, true]) expect(outcome(from("eq", "args.y"), { x: y, y })).toBe("true");
    for (const y of [["a"], { a: 1 }, []]) expect(outcome(from("eq", "args.y"), { x: "a", y })).toBe("bad");
    for (const y of [["a"], { a: 1 }]) expect(outcome(from("ne", "args.y"), { x: "a", y })).toBe("bad");
  });

  test("it must fit the op: a number for the comparisons", () => {
    for (const op of ["gt", "gte", "lt", "lte"]) {
      expect(outcome(from(op, "args.y"), { x: 1, y: 1 })).toBe(op === "gte" || op === "lte" ? "true" : "false");
      for (const y of ["1", true, [1], { n: 1 }]) expect(outcome(from(op, "args.y"), { x: 1, y })).toBe("bad");
    }
    expect(outcome(from("gt", "context.limit"), { x: 9 }, { limit: "5" })).toBe("bad"); // context is strings, and nothing is converted
  });

  test("it must fit the op: a string for the text ops", () => {
    for (const op of ["contains", "not_contains", "starts_with", "not_starts_with", "ends_with", "not_ends_with"]) {
      expect(["true", "false"]).toContain(outcome(from(op, "args.y"), { x: "abc", y: "b" }));
      for (const y of [1, true, ["b"], { s: "b" }]) expect(outcome(from(op, "args.y"), { x: "abc", y })).toBe("bad");
    }
  });

  test("it must fit the op: a non-empty list of all strings or all numbers for in and not_in", () => {
    for (const op of ["in", "not_in"]) {
      expect(["true", "false"]).toContain(outcome(from(op, "args.y"), { x: "a", y: ["a", "b"] }));
      expect(["true", "false"]).toContain(outcome(from(op, "args.y"), { x: 1, y: [1, 2] }));
      for (const y of [[], ["a", 1], [true], [["a"]], "a", 1, { a: 1 }, [null]]) expect(outcome(from(op, "args.y"), { x: "a", y })).toBe("bad");
    }
    expect(outcome(from("in", "context.allowed"), { x: "a" }, { allowed: "a" })).toBe("bad"); // one string is not a list
  });

  test("the field still has to be of the value's type", () => {
    expect(outcome(from("eq", "lookup.order.total"), { x: "980" })).toBe("bad");
    expect(outcome(from("eq", "lookup.order.total"), { x: 980 })).toBe("true");
    expect(outcome(from("in", "lookup.order.tags"), { x: 1 })).toBe("bad");
  });

  test("a value_from that is missing, null or of the wrong type is bad_arguments, with or without optional", () => {
    for (const optional of [false, true]) {
      expect(outcome(from("eq", "context.customer_id", { optional }), { x: "C-103" }, {})).toBe("bad");
      expect(outcome(from("eq", "context.customer_id", { optional }), { x: "C-103" }, { customer_id: "" })).toBe("bad");
      expect(outcome(from("eq", "args.y", { optional }), { x: "a", y: null })).toBe("bad");
      expect(outcome(from("eq", "args.y", { optional }), { x: "a" })).toBe("bad");
      expect(outcome(from("eq", "lookup.order.shipped_on", { optional }), { x: "a" })).toBe("bad");
      expect(outcome(from("gt", "lookup.order.status", { optional }), { x: 1 })).toBe("bad");
      expect(outcome(from("eq", "args.y.z", { optional }), { x: "a", y: "not an object" })).toBe("bad");
    }
  });

  test("optional is about the field side only", () => {
    // field missing, value there: optional makes it false; without optional it is bad
    expect(outcome(from("eq", "context.customer_id", { optional: true }), {}, MINE)).toBe("false");
    expect(outcome(from("eq", "context.customer_id"), {}, MINE)).toBe("bad");
    // field missing AND value missing: the value side still stops the call
    expect(outcome(from("eq", "context.customer_id", { optional: true }), {}, {})).toBe("bad");
    // field there, value missing
    expect(outcome(from("eq", "context.customer_id", { optional: true }), { x: "C-103" }, {})).toBe("bad");
  });

  test("checked for every condition of every rule, even when another condition in the same rule is already false", () => {
    const cond = [{ field: "x", op: "eq", value: "never" }, { field: "x", op: "eq", value_from: "context.gone" }];
    expect(outcome(cond as never, { x: "a" }, {})).toBe("bad");
  });

  test("evaluate, on its own: the same answers without a policy around it", () => {
    const cond = { field: "lookup.order.customer_id", op: "ne", value_from: "context.customer_id" } as Condition;
    const scope = (customer_id: string) => ({ version: 2, context: { customer_id }, lookup: { order: ORDER } });
    expect(evaluate(cond, {}, scope("C-101"))).toEqual({ ok: true, result: true });
    expect(evaluate(cond, {}, scope("c-103"))).toEqual({ ok: true, result: false });
    expect(evaluate(cond, {}, { version: 2, lookup: { order: ORDER } })).toEqual({ ok: false, problem: 'value_from "context.customer_id" is missing' });
    expect(evaluate(cond, {}, { version: 2, context: { customer_id: "C-103" } })).toEqual({ ok: false, problem: '"lookup.order.customer_id" is missing' });
  });
});

describe("a held call: the world may have moved while it waited", () => {
  const refunds = page({
    agent: { tools: ["get_order", "create_refund"] },
    tools: {
      create_refund: {
        effect: "irreversible",
        lookups: { order: { tool: "get_order", args: { order_id: { from: "args.order_id" } } } },
        rules: [
          { when: { field: "lookup.order.customer_id", op: "ne", value_from: "context.customer_id" }, then: "deny", reason: "That order belongs to another customer" },
          { when: { field: "lookup.order.status", op: "eq", value: "shipped" }, then: "deny", reason: "No refund while the order is on its way" },
          { when: { field: "amount", op: "gt", value_from: "lookup.order.total" }, then: "deny", reason: "A refund cannot be more than the order" },
        ],
      },
    },
    top: { budgets: [{ name: "refunds", tool: "create_refund", field: "amount", max: 1000, per: "run" }] },
  });
  const refund: Call = { tool: "create_refund", args: { order_id: "PC-5006", amount: 600 } };
  const shipped = { ...ORDER, status: "shipped" };

  test("held, then approved with the same facts: forwarded", () => {
    expect(brief(judge(refunds, refund, facts()))).toBe("hold/irreversible_default");
    expect(onApproval(refunds, fresh, refund, undefined, facts())).toEqual({ ok: true, call: refund });
  });

  test("the order ships while the refund waits: checks 8 to 12 run again on the new facts and it is not forwarded", () => {
    const answer = onApproval(refunds, fresh, refund, undefined, facts(shipped));
    expect(answer).toMatchObject({ ok: false, verdict: { decision: "deny", reason: "rule", check: 10, detail: "No refund while the order is on its way" } });
    const [step] = simulate(refunds, "support-bot", [{ ...refund, approval: "approved", lookups: { order: ORDER }, lookups_at_approval: { order: shipped } }], {}, MINE);
    expect(step).toMatchObject({ verdict: { decision: "hold", reason: "irreversible_default" }, forwarded: false, refused: { reason: "rule", check: 10 } });
  });

  test("each of checks 8 to 12 can stop it at approval", () => {
    const refused = (f: Facts, state = fresh, call = refund) => {
      const a = onApproval(refunds, state, call, undefined, f);
      return a.ok ? "forwarded" : `${a.verdict.check} ${a.verdict.reason}`;
    };
    expect(refused(facts(failed))).toBe("8 lookup_failed"); // the lookup no longer answers
    expect(refused({ context: MINE })).toBe("8 lookup_failed"); // it was not made again at all
    expect(refused(facts({ ...ORDER, total: "980" }))).toBe("9 bad_arguments"); // the fact changed type
    expect(refused(facts({ ...ORDER, customer_id: "C-101" }))).toBe("10 rule"); // the order was moved to another customer
    expect(refused(facts({ ...ORDER, total: 500 }))).toBe("10 rule"); // the order was partly refunded meanwhile
    expect(refused(facts(), { ...fresh, usage: { refunds: 500 } })).toBe("12 budget"); // another call used the budget
    const capped = policy({ ...JSON.parse(JSON.stringify(refunds)), limits: { max_spend: 1 }, tools: { ...JSON.parse(JSON.stringify(refunds.tools)), create_refund: { ...JSON.parse(JSON.stringify(refunds.tools.create_refund)), cost: 1 } } });
    expect(onApproval(capped, { ...fresh, spend: 0.5 }, refund, undefined, facts())).toMatchObject({ ok: false, verdict: { check: 11, reason: "spend_cap" } });
  });

  test("lookups_at_approval is the same as lookups when the case does not say", () => {
    const run = (extra: Json) => simulate(refunds, "support-bot", [{ ...refund, approval: "approved", ...extra }], {}, MINE)[0]!.forwarded;
    expect(run({ lookups: { order: ORDER } })).toBe(true);
    expect(run({ lookups: { order: ORDER }, lookups_at_approval: { order: ORDER } })).toBe(true);
    expect(run({ lookups: { order: ORDER }, lookups_at_approval: { order: null } })).toBe(false);
    expect(run({ lookups: { order: ORDER }, lookups_at_approval: {} })).toBe(false);
  });

  test("rejected, or nobody answers: not forwarded, and no second lookup matters", () => {
    for (const approval of ["rejected", "timeout", undefined] as const) {
      const [step] = simulate(refunds, "support-bot", [{ ...refund, approval, lookups: { order: ORDER } }], {}, MINE);
      expect(step).toMatchObject({ verdict: { decision: "hold" }, forwarded: false });
    }
  });

  test("edited arguments go through checks 8 to 12 again, with the lookups made again for the new arguments", () => {
    const other = { id: "PC-5003", customer_id: "C-102", status: "delivered", total: 2310 };
    // the reviewer points the refund at another order: the lookup is planned for that order, and it is another customer's
    const edit = { order_id: "PC-5003" };
    expect(planLookups(refunds, { tool: "create_refund", args: { ...refund.args, ...edit } }, MINE)[0]).toMatchObject({ args: { order_id: "PC-5003" } });
    expect(onApproval(refunds, fresh, refund, edit, facts(other))).toMatchObject({ ok: false, verdict: { reason: "rule", check: 10, detail: "That order belongs to another customer" } });
    // a harmless edit goes through, with the edited arguments
    expect(onApproval(refunds, fresh, refund, { amount: 300 }, facts())).toEqual({ ok: true, call: { tool: "create_refund", args: { order_id: "PC-5006", amount: 300 } } });
    // an edit that asks for more than the order is worth is refused on the looked-up total
    expect(onApproval(refunds, fresh, refund, { amount: 981 }, facts())).toMatchObject({ ok: false, verdict: { reason: "rule", detail: "A refund cannot be more than the order" } });
    // an edit that removes what the lookup needs: the lookup cannot be made
    expect(onApproval(refunds, fresh, refund, { order_id: null }, facts())).toMatchObject({ ok: false, verdict: { reason: "lookup_failed", check: 8 } });
    // an edit over the budget
    expect(onApproval(refunds, fresh, refund, { amount: 980 }, facts())).toMatchObject({ ok: true });
    expect(onApproval(refunds, { ...fresh, usage: { refunds: 100 } }, refund, { amount: 980 }, facts())).toMatchObject({ ok: false, verdict: { reason: "budget", check: 12 } });
  });

  test("simulate: an edit to another customer's order is refused, and the budget is not charged", () => {
    const other = { id: "PC-5003", customer_id: "C-102", status: "delivered", total: 2310 };
    const steps = simulate(refunds, "support-bot", [
      { ...refund, approval: "approved", edit: { order_id: "PC-5003" }, lookups: { order: ORDER }, lookups_at_approval: { order: other } },
      { ...refund, approval: "approved", edit: { amount: 400 }, lookups: { order: ORDER } },
    ], {}, MINE);
    expect(steps.map((s) => s.forwarded)).toEqual([false, true]);
    expect(steps[0]!.refused).toMatchObject({ reason: "rule" });
    expect(steps[1]).toMatchObject({ args: { order_id: "PC-5006", amount: 400 }, state: { usage: { refunds: 400 } } });
  });

  test("checkArguments is checks 8 to 12 and nothing else", () => {
    expect(checkArguments(refunds, fresh, refund, facts())).toBeNull();
    expect(checkArguments(refunds, { ...fresh, steps: 99, repeats: { [callKey(refund)]: 99 } }, refund, facts())).toBeNull(); // steps and repeats are not its business
    expect(checkArguments(refunds, fresh, refund, facts(ORDER, {}))).toMatchObject({ reason: "bad_arguments", check: 9 }); // nor is no_context: the rule simply cannot read it
  });
});

describe("a version 1 policy gets the same answers as before", () => {
  const v1 = policy({
    limits: { max_spend: 1 },
    agents: { bot: { tools: ["*"] } },
    tools: { pay: { effect: "irreversible", cost: 0.5, rules: [{ when: { field: "amount", op: "gt", value: 100 }, then: "deny" }] }, read: { effect: "read" } },
    budgets: [{ name: "b", tool: "pay", field: "amount", max: 100, per: "run" }],
  });
  test("facts make no difference to it", () => {
    const loud: Facts = { context: { customer_id: "C-1" }, lookups: { order: ok(ORDER), other: failed } };
    for (const args of [{ amount: 50 }, { amount: 500 }, {}, { amount: "50" }]) {
      expect(decide(v1, "bot", fresh, { tool: "pay", args }, false, loud)).toEqual(decide(v1, "bot", fresh, { tool: "pay", args }));
    }
    expect(decide(v1, "bot", fresh, { tool: "read", args: {} })).toMatchObject({ decision: "allow", reason: "effect_default", check: 16 });
    expect(decide(v1, "bot", fresh, { tool: "pay", args: { amount: 50 } })).toMatchObject({ decision: "hold", reason: "irreversible_default", check: 15 });
  });
  test("checks 7 and 8 never fire", () => {
    expect(missingContext(v1, "bot", {})).toEqual([]);
    expect(beforeLookups(v1, "bot", fresh, { tool: "pay", args: {} })).toBeNull();
    expect(planLookups(v1, { tool: "pay", args: {} })).toEqual([]);
  });
});

// Points the page leaves open, each settled the strict way. They are listed as questions in the phase report.
describe("open points, read the strict way", () => {
  const stock = { stock: { tool: "get_order", args: { order_id: { from: "args.order_id" } } } };
  const reads = (cond: Json) => policy({
    version: 2,
    agents: { "support-bot": { tools: ["*"] } },
    tools: { get_order: { effect: "read" }, reserve: { effect: "write", lookups: stock, rules: [{ when: cond, then: "deny", reason: "held back" }] } },
  });
  const reserve = (args: Json = { order_id: "PC-5006", path: "/tenants/acc-310/a.txt" }): Call => ({ tool: "reserve", args });
  const withStock = (result: Json): Facts => ({ lookups: { stock: ok(result) } });

  test("a looked-up path that has to step into a null is bad_arguments, with or without optional", () => {
    for (const optional of [false, true]) {
      const p = reads({ field: "lookup.stock.hold.reason", op: "eq", value: "recall", optional });
      expect(brief(judge(p, reserve(), withStock({ hold: null })))).toBe("deny/bad_arguments");
      expect(judge(p, reserve(), withStock({ hold: null })).detail).toContain("cannot be reached");
    }
  });
  test("the last key being null or absent is still just missing: optional makes the condition false", () => {
    const p = reads({ field: "lookup.stock.hold.reason", op: "eq", value: "recall", optional: true });
    expect(brief(judge(p, reserve(), withStock({ hold: { reason: null } })))).toBe("allow/effect_default");
    expect(brief(judge(p, reserve(), withStock({ hold: {} })))).toBe("allow/effect_default");
    expect(brief(judge(p, reserve(), withStock({})))).toBe("allow/effect_default");
    const must = reads({ field: "lookup.stock.hold.reason", op: "eq", value: "recall" });
    expect(brief(judge(must, reserve(), withStock({ hold: {} })))).toBe("deny/bad_arguments");
  });
  test("an argument path keeps what version 1 does: a null on the way is missing", () => {
    const p = reads({ field: "args.hold.reason", op: "eq", value: "recall", optional: true });
    expect(brief(judge(p, reserve({ order_id: "PC-5006", hold: null }), withStock({})))).toBe("allow/effect_default");
  });
  test("a value_from that points through a null in a lookup is bad_arguments too", () => {
    const p = reads({ field: "args.path", op: "eq", value_from: "lookup.stock.hold.reason" });
    expect(brief(judge(p, reserve(), withStock({ hold: null })))).toBe("deny/bad_arguments");
  });

  test("an empty value_from cannot be used with the text ops: every text starts with nothing", () => {
    for (const op of ["starts_with", "not_starts_with", "ends_with", "not_ends_with", "contains", "not_contains"]) {
      for (const empty of ["", "   ", "\u3000"]) {
        const p = reads({ field: "args.path", op, value_from: "lookup.stock.root" });
        const v = judge(p, reserve(), withStock({ root: empty }));
        expect(brief(v), `${op} ${JSON.stringify(empty)}`).toBe("deny/bad_arguments");
        expect(v.detail).toContain('value_from "lookup.stock.root" is empty');
      }
    }
    const allow = policy({
      version: 2, agents: { "support-bot": { tools: ["*"] } },
      tools: { get_order: { effect: "read" }, reserve: { effect: "irreversible", lookups: stock, rules: [{ when: { field: "args.path", op: "starts_with", value_from: "lookup.stock.root" }, then: "allow" }] } },
    });
    expect(brief(judge(allow, reserve(), withStock({ root: "" })))).toBe("deny/bad_arguments"); // not allow/rule
    expect(brief(judge(allow, reserve(), withStock({ root: "/tenants/acc-310/" })))).toBe("allow/rule");
  });
  test("an empty string is still a value for eq, ne, in and not_in", () => {
    const eq = reads({ field: "args.path", op: "eq", value_from: "lookup.stock.root" });
    expect(brief(judge(eq, reserve({ order_id: "PC-5006", path: "" }), withStock({ root: " " })))).toBe("deny/rule");
    expect(brief(judge(eq, reserve(), withStock({ root: "" })))).toBe("allow/effect_default");
    const among = reads({ field: "args.path", op: "in", value_from: "lookup.stock.roots" });
    expect(brief(judge(among, reserve({ order_id: "PC-5006", path: "" }), withStock({ roots: ["", "/a"] })))).toBe("deny/rule");
  });
  test("a value written in the file is not touched by this: version 1 files keep their meaning", () => {
    const p = policy({ agents: { "support-bot": { tools: ["*"] } }, tools: { reserve: { effect: "write", rules: [{ when: { field: "path", op: "starts_with", value: "" }, then: "deny" }] } } });
    expect(brief(decide(p, "support-bot", fresh, reserve()))).toBe("deny/rule");
  });

  test("a from value that is an empty string, or only spaces, cannot be looked up", () => {
    const p = reads({ field: "lookup.stock.count", op: "lt", value: 1 });
    for (const id of ["", "  ", "\u3000"]) {
      const [plan] = planLookups(p, reserve({ order_id: id }));
      expect(plan).toEqual({ name: "stock", tool: "get_order", ok: false, why: 'its argument "order_id" comes from args.order_id, which is empty' });
      expect(brief(simulate(p, "support-bot", [{ ...reserve({ order_id: id }), lookups: { stock: { count: 5 } } }])[0]!.verdict)).toBe("deny/lookup_failed");
    }
    expect(planLookups(p, reserve({ order_id: " PC-5006 " }))[0]).toMatchObject({ ok: true, args: { order_id: " PC-5006 " } }); // sent as given
    expect(planLookups(p, reserve({ order_id: 0 }))[0]).toMatchObject({ ok: true, args: { order_id: 0 } });
    expect(planLookups(p, reserve({ order_id: false }))[0]).toMatchObject({ ok: true, args: { order_id: false } });
  });
});
