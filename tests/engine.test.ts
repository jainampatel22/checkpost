import { describe, expect, test } from "vitest";
import { afterAttempt, afterForward, callKey, canonical, decide, newRunState, type RunState, type Verdict } from "../src/index.ts";
import { policy, shop } from "./policies.ts";

const fresh = newRunState();
const brief = (v: Verdict) => `${v.decision}/${v.reason}`;

describe("each check", () => {
  const p = shop({ limits: { max_steps: 3, max_repeat: 2, max_spend: 0.05 } });

  test("1 unknown_agent", () => {
    expect(decide(p, "stranger", fresh, { tool: "get_order", args: {} })).toMatchObject({ decision: "deny", reason: "unknown_agent", check: 1 });
  });
  test("2 unknown_tool", () => {
    expect(decide(p, "bot", fresh, { tool: "wire_money", args: {} })).toMatchObject({ decision: "deny", reason: "unknown_tool", check: 2 });
  });
  test("3 not_allowed", () => {
    expect(decide(p, "reader", fresh, { tool: "create_refund", args: { amount: 1 } })).toMatchObject({ decision: "deny", reason: "not_allowed", check: 3 });
  });
  test("4 tool_changed", () => {
    expect(decide(p, "bot", fresh, { tool: "get_order", args: {} }, true)).toMatchObject({ decision: "deny", reason: "tool_changed", check: 4 });
  });
  test("5 step_cap: call 4 of a run capped at 3", () => {
    expect(brief(decide(p, "bot", { ...fresh, steps: 2 }, { tool: "get_order", args: {} }))).toBe("allow/effect_default");
    expect(decide(p, "bot", { ...fresh, steps: 3 }, { tool: "get_order", args: {} })).toMatchObject({ decision: "deny", reason: "step_cap", check: 5 });
  });
  test("6 repeat_cap: the third identical call", () => {
    const call = { tool: "get_order", args: { order_id: "A" } };
    expect(brief(decide(p, "bot", { ...fresh, repeats: { [callKey(call)]: 1 } }, call))).toBe("allow/effect_default");
    expect(decide(p, "bot", { ...fresh, repeats: { [callKey(call)]: 2 } }, call)).toMatchObject({ decision: "deny", reason: "repeat_cap", check: 6 });
  });
  test("9 bad_arguments from a rule condition", () => {
    expect(decide(p, "bot", fresh, { tool: "send_email", args: {} })).toMatchObject({ decision: "deny", reason: "bad_arguments", check: 9 });
    expect(brief(decide(p, "bot", fresh, { tool: "create_refund", args: { amount: "300" } }))).toBe("deny/bad_arguments");
  });
  test("9 bad_arguments from a budget field", () => {
    const q = policy({ agents: { bot: { tools: ["*"] } }, tools: { pay: { effect: "write" } }, budgets: [{ name: "b", tool: "pay", field: "amount", max: 10, per: "run" }] });
    for (const amount of [undefined, null, "5", -1, true, [5], Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(brief(decide(q, "bot", fresh, { tool: "pay", args: { amount } }))).toBe("deny/bad_arguments");
    }
    expect(brief(decide(q, "bot", fresh, { tool: "pay", args: { amount: 0 } }))).toBe("allow/effect_default");
  });
  test("10 a deny rule", () => {
    const v = decide(p, "bot", fresh, { tool: "create_refund", args: { amount: 20001 } });
    expect(v).toMatchObject({ decision: "deny", reason: "rule", check: 10, detail: "No refund above 20,000 from the bot", rule: { index: 1, then: "deny" } });
  });
  test("11 spend_cap", () => {
    expect(brief(decide(p, "bot", { ...fresh, spend: 0.03 }, { tool: "create_refund", args: { amount: 10 } }))).toBe("allow/rule");
    expect(decide(p, "bot", { ...fresh, spend: 0.04 }, { tool: "create_refund", args: { amount: 10 } })).toMatchObject({ decision: "deny", reason: "spend_cap", check: 11 });
  });
  test("12 budget", () => {
    const v = decide(p, "bot", { ...fresh, usage: { "refunds-per-day": 4800 } }, { tool: "create_refund", args: { amount: 300 } });
    expect(v).toMatchObject({ decision: "deny", reason: "budget", check: 12, budget: { name: "refunds-per-day", used: 4800, value: 300, max: 5000 } });
    expect(brief(decide(p, "bot", { ...fresh, usage: { "refunds-per-day": 4800 } }, { tool: "create_refund", args: { amount: 200 } }))).toBe("allow/rule");
  });
  test("13 a hold rule", () => {
    const v = decide(p, "bot", fresh, { tool: "send_email", args: { to: "x@evil.example" } });
    expect(v).toMatchObject({ decision: "hold", reason: "rule", check: 13, detail: "Mail leaving the company needs a person" });
  });
  test("14 an allow rule", () => {
    expect(decide(p, "bot", fresh, { tool: "create_refund", args: { amount: 500 } })).toMatchObject({ decision: "allow", reason: "rule", check: 14, rule: { index: 0 } });
  });
  test("15 irreversible_default", () => {
    expect(decide(p, "bot", fresh, { tool: "create_refund", args: { amount: 501 } })).toMatchObject({ decision: "hold", reason: "irreversible_default", check: 15 });
    expect(brief(decide(p, "bot", fresh, { tool: "cancel_order", args: {} }))).toBe("hold/irreversible_default");
  });
  test("16 effect_default", () => {
    expect(decide(p, "bot", fresh, { tool: "get_order", args: {} })).toMatchObject({ decision: "allow", reason: "effect_default", check: 16 });
    expect(brief(decide(p, "bot", fresh, { tool: "send_email", args: { to: "a@peepalcart.example" } }))).toBe("allow/effect_default");
  });
});

describe("the order of the checks: the earlier one wins", () => {
  // One policy where a single call can trip many checks at once.
  const p = policy({
    limits: { max_steps: 1, max_repeat: 1, max_spend: 1 },
    agents: { bot: { tools: ["pay"] }, other: { tools: [] } },
    tools: {
      pay: {
        effect: "irreversible",
        cost: 2,
        rules: [
          { when: { field: "amount", op: "gt", value: 100 }, then: "deny" },
          { when: { field: "amount", op: "gt", value: 50 }, then: "hold" },
          { when: { field: "amount", op: "gt", value: 10 }, then: "allow" },
          { when: { field: "memo", op: "eq", value: "x", optional: true }, then: "allow" },
        ],
      },
    },
    budgets: [{ name: "b", tool: "pay", field: "amount", max: 5, per: "run" }],
  });
  const call = { tool: "pay", args: { amount: 500 } };
  const used: RunState = { steps: 5, repeats: { [callKey(call)]: 3 }, spend: 10, usage: { b: 100 } };
  const cheap = policy({ ...JSON.parse(JSON.stringify(p)), limits: {}, budgets: [] });

  test("1 beats 2: unknown agent and unknown tool", () => expect(decide(p, "nobody", used, { tool: "nope", args: {} }, true).reason).toBe("unknown_agent"));
  test("2 beats 3: unknown tool for an agent with no patterns", () => expect(decide(p, "other", used, { tool: "nope", args: {} }, true).reason).toBe("unknown_tool"));
  test("3 beats 4", () => expect(decide(p, "other", used, call, true).reason).toBe("not_allowed"));
  test("4 beats 5", () => expect(decide(p, "bot", used, call, true).reason).toBe("tool_changed"));
  test("5 beats 6", () => expect(decide(p, "bot", used, call).reason).toBe("step_cap"));
  test("6 beats 9", () => expect(decide(p, "bot", { ...used, steps: 0, repeats: { [callKey({ tool: "pay", args: {} })]: 1 } }, { tool: "pay", args: {} }).reason).toBe("repeat_cap"));
  test("9 beats 10: a bad memo next to an amount that a rule denies", () => {
    expect(decide(p, "bot", fresh, { tool: "pay", args: { amount: 500, memo: 7 } }).reason).toBe("bad_arguments");
  });
  test("10 beats 11 and 12", () => expect(decide(p, "bot", { ...fresh, spend: 10, usage: { b: 100 } }, call)).toMatchObject({ reason: "rule", check: 10 }));
  test("11 beats 12", () => expect(decide(p, "bot", { ...fresh, usage: { b: 100 } }, { tool: "pay", args: { amount: 60 } }).reason).toBe("spend_cap"));
  test("12 beats 13: over budget and a hold rule", () => {
    const q = policy({ ...JSON.parse(JSON.stringify(p)), limits: {} });
    expect(decide(q, "bot", fresh, { tool: "pay", args: { amount: 60 } }).reason).toBe("budget");
  });
  test("12 beats 14 and 15", () => {
    const q = policy({ ...JSON.parse(JSON.stringify(p)), limits: {} });
    expect(decide(q, "bot", fresh, { tool: "pay", args: { amount: 20 } }).reason).toBe("budget");
    expect(decide(q, "bot", fresh, { tool: "pay", args: { amount: 6 } }).reason).toBe("budget");
  });
  test("13 beats 14: hold and allow both match", () => expect(decide(cheap, "bot", fresh, { tool: "pay", args: { amount: 60 } })).toMatchObject({ decision: "hold", check: 13 }));
  test("14 beats 15: an allow rule on an irreversible tool", () => expect(decide(cheap, "bot", fresh, { tool: "pay", args: { amount: 20 } })).toMatchObject({ decision: "allow", check: 14 }));
  test("15 when nothing matches", () => expect(decide(cheap, "bot", fresh, { tool: "pay", args: { amount: 5 } })).toMatchObject({ decision: "hold", check: 15 }));
});

describe("rules", () => {
  const rules = (...list: [string, number, string][]) =>
    policy({ agents: { bot: { tools: ["t"] } }, tools: { t: { effect: "read", rules: list.map(([op, value, then]) => ({ when: { field: "n", op, value }, then, reason: `${then} ${op} ${value}` })) } } });
  const outcome = (p: ReturnType<typeof rules>, n: number) => decide(p, "bot", fresh, { tool: "t", args: { n } });

  test("the strictest matching rule wins, wherever it sits in the file", () => {
    expect(outcome(rules(["gt", 0, "allow"], ["gt", 0, "hold"], ["gt", 0, "deny"]), 1).decision).toBe("deny");
    expect(outcome(rules(["gt", 0, "deny"], ["gt", 0, "hold"], ["gt", 0, "allow"]), 1).decision).toBe("deny");
    expect(outcome(rules(["gt", 0, "allow"], ["gt", 0, "hold"]), 1).decision).toBe("hold");
    expect(outcome(rules(["gt", 0, "hold"], ["gt", 0, "allow"]), 1).decision).toBe("hold");
    expect(outcome(rules(["gt", 0, "allow"], ["gt", 5, "deny"]), 1).decision).toBe("allow");
  });

  test("of two equally strict matches, the earlier one is reported", () => {
    expect(outcome(rules(["gt", 0, "hold"], ["gt", 1, "hold"]), 5).rule).toMatchObject({ index: 0, reason: "hold gt 0" });
  });

  test("a rule without a reason still explains itself", () => {
    const p = policy({ agents: { bot: { tools: ["t"] } }, tools: { t: { effect: "read", rules: [{ when: { field: "n", op: "gt", value: 0 }, then: "deny" }] } } });
    expect(decide(p, "bot", fresh, { tool: "t", args: { n: 1 } }).detail).toBe('A rule of "t" denies this call.');
  });

  test("a list of conditions matches only when all are true", () => {
    const p = policy({
      agents: { bot: { tools: ["t"] } },
      tools: { t: { effect: "read", rules: [{ when: [{ field: "n", op: "gt", value: 10 }, { field: "city", op: "eq", value: "pune" }], then: "deny" }] } },
    });
    expect(decide(p, "bot", fresh, { tool: "t", args: { n: 11, city: "Pune" } }).decision).toBe("deny");
    expect(decide(p, "bot", fresh, { tool: "t", args: { n: 11, city: "Kochi" } }).decision).toBe("allow");
    expect(decide(p, "bot", fresh, { tool: "t", args: { n: 9, city: "Pune" } }).decision).toBe("allow");
  });

  test("every condition is checked for bad arguments, even after another one is already false", () => {
    const p = policy({
      agents: { bot: { tools: ["t"] } },
      tools: {
        t: {
          effect: "read",
          rules: [
            { when: [{ field: "n", op: "gt", value: 10 }, { field: "city", op: "eq", value: "pune" }], then: "deny" },
            { when: { field: "n", op: "lt", value: 0 }, then: "allow" },
          ],
        },
      },
    });
    expect(decide(p, "bot", fresh, { tool: "t", args: { n: 1 } }).reason).toBe("bad_arguments"); // n > 10 is false, city is still required
    expect(decide(p, "bot", fresh, { tool: "t", args: { n: 1, city: 5 } }).reason).toBe("bad_arguments");
    expect(decide(p, "bot", fresh, { tool: "t", args: { city: "pune" } }).reason).toBe("bad_arguments"); // n is used by both rules
  });

  test("an optional condition on a missing field is false, so its rule does not match", () => {
    const p = policy({ agents: { bot: { tools: ["t"] } }, tools: { t: { effect: "irreversible", rules: [{ when: { field: "note", op: "contains", value: "urgent", optional: true }, then: "allow" }] } } });
    expect(brief(decide(p, "bot", fresh, { tool: "t", args: {} }))).toBe("hold/irreversible_default");
    expect(brief(decide(p, "bot", fresh, { tool: "t", args: { note: null } }))).toBe("hold/irreversible_default");
    expect(brief(decide(p, "bot", fresh, { tool: "t", args: { note: "URGENT please" } }))).toBe("allow/rule");
    expect(brief(decide(p, "bot", fresh, { tool: "t", args: { note: 5 } }))).toBe("deny/bad_arguments");
  });
});

describe("agents and tool names", () => {
  const p = shop();
  test("names inherited from Object are not agents or tools", () => {
    expect(decide(p, "constructor", fresh, { tool: "get_order", args: {} }).reason).toBe("unknown_agent");
    expect(decide(p, "bot", fresh, { tool: "toString", args: {} }).reason).toBe("unknown_tool");
    expect(decide(p, "__proto__", fresh, { tool: "get_order", args: {} }).reason).toBe("unknown_agent");
  });
  test("names are exact: case and spaces matter", () => {
    expect(decide(p, "Bot", fresh, { tool: "get_order", args: {} }).reason).toBe("unknown_agent");
    expect(decide(p, "bot", fresh, { tool: "Get_Order", args: {} }).reason).toBe("unknown_tool");
    expect(decide(p, "bot", fresh, { tool: "get_order ", args: {} }).reason).toBe("unknown_tool");
  });
  test("an agent with an empty tools list is valid and can use nothing", () => {
    const q = policy({ agents: { idle: { tools: [] } }, tools: { t: { effect: "read" } } });
    expect(decide(q, "idle", fresh, { tool: "t", args: {} }).reason).toBe("not_allowed");
  });
  test("in a pattern only * is special", () => {
    const q = policy({ agents: { a: { tools: ["db.*", "get_*"] } }, tools: { dbxquery: { effect: "read" }, "db.query": { effect: "read" }, "db.": { effect: "read" }, get_: { effect: "read" } } });
    expect(decide(q, "a", fresh, { tool: "dbxquery", args: {} }).reason).toBe("not_allowed");
    expect(decide(q, "a", fresh, { tool: "db.query", args: {} }).decision).toBe("allow");
    expect(decide(q, "a", fresh, { tool: "db.", args: {} }).decision).toBe("allow"); // * matches no characters too
    expect(decide(q, "a", fresh, { tool: "get_", args: {} }).decision).toBe("allow");
  });
  test("a tool in the policy that no pattern of the agent matches is not_allowed", () => {
    expect(decide(p, "bot", fresh, { tool: "delete_everything", args: {} }).reason).toBe("not_allowed");
  });
});

describe("limits", () => {
  test("a missing limit is not checked", () => {
    const p = shop();
    const busy: RunState = { steps: 10_000, repeats: { [callKey({ tool: "get_order", args: {} })]: 500 }, spend: 1e9, usage: {} };
    expect(brief(decide(p, "bot", busy, { tool: "get_order", args: {} }))).toBe("allow/effect_default");
  });

  test("max_spend: exactly at the cap is fine, a hair above is not, and float sums do not trip it", () => {
    const p = shop({ limits: { max_spend: 0.06 } });
    expect(brief(decide(p, "bot", { ...fresh, spend: 0.04 }, { tool: "create_refund", args: { amount: 1 } }))).toBe("allow/rule");
    expect(decide(p, "bot", { ...fresh, spend: 0.02 + 0.02 + 0.02 }, { tool: "create_refund", args: { amount: 1 } }).reason).toBe("spend_cap");
  });

  test("money is counted in millionths, so 0.1 + 0.2 is exactly 0.3", () => {
    const tenths = policy({ limits: { max_spend: 0.3 }, agents: { bot: { tools: ["t"] } }, tools: { t: { effect: "read", cost: 0.1 } } });
    expect(0.1 + 0.2 > 0.3).toBe(true); // what plain floats would do
    expect(decide(tenths, "bot", { ...fresh, spend: 0.2 }, { tool: "t", args: {} }).decision).toBe("allow");
    expect(decide(tenths, "bot", { ...fresh, spend: 0.1 + 0.1 }, { tool: "t", args: {} }).decision).toBe("allow");
    expect(decide(tenths, "bot", { ...fresh, spend: 0.300001 - 0.1 }, { tool: "t", args: {} }).reason).toBe("spend_cap"); // one millionth over
    const call = { tool: "t", args: {} };
    let s = fresh;
    for (let i = 0; i < 3; i++) s = afterForward(tenths, s, call, decide(tenths, "bot", s, call));
    expect(s.spend).toBe(0.3); // not 0.30000000000000004
    expect(decide(tenths, "bot", s, call).reason).toBe("spend_cap");
  });

  test("a tool that costs nothing is never stopped by the spend cap, even when the run is at the cap", () => {
    const p = shop({ limits: { max_spend: 0.02 } });
    expect(decide(p, "bot", { ...fresh, spend: 0.02 }, { tool: "get_order", args: {} }).decision).toBe("allow");
  });
});

describe("budgets", () => {
  const two = policy({
    agents: { bot: { tools: ["pay"] } },
    tools: { pay: { effect: "write" } },
    budgets: [
      { name: "first", tool: "pay", field: "amount", max: 100, per: "run" },
      { name: "second", tool: "pay", field: "amount", max: 50, per: "day" },
    ],
  });

  test("exactly at max is allowed, above is denied", () => {
    expect(decide(two, "bot", { ...fresh, usage: { first: 0, second: 0 } }, { tool: "pay", args: { amount: 50 } }).decision).toBe("allow");
    expect(decide(two, "bot", fresh, { tool: "pay", args: { amount: 50.01 } })).toMatchObject({ reason: "budget", budget: { name: "second" } });
  });

  test("when two budgets are over, the first one in the file is reported", () => {
    expect(decide(two, "bot", fresh, { tool: "pay", args: { amount: 500 } }).budget?.name).toBe("first");
  });

  test("a zero-value call passes even when the budget is used up", () => {
    expect(decide(two, "bot", { ...fresh, usage: { first: 100, second: 50 } }, { tool: "pay", args: { amount: 0 } }).decision).toBe("allow");
  });

  test("a budget only looks at its own tool", () => {
    const p = shop();
    expect(decide(p, "bot", { ...fresh, usage: { "refunds-per-day": 99999 } }, { tool: "get_order", args: {} }).decision).toBe("allow");
  });

  test("budgets are counted in millionths too, so 0.1 + 0.2 fits a budget of 0.3 and one millionth more does not", () => {
    const p = policy({ agents: { bot: { tools: ["pay"] } }, tools: { pay: { effect: "write" } }, budgets: [{ name: "b", tool: "pay", field: "amount", max: 0.3, per: "run" }] });
    expect(0.1 + 0.2 > 0.3).toBe(true); // what plain floats would do
    expect(decide(p, "bot", { ...fresh, usage: { b: 0.1 } }, { tool: "pay", args: { amount: 0.2 } }).decision).toBe("allow");
    expect(decide(p, "bot", { ...fresh, usage: { b: 0.25 } }, { tool: "pay", args: { amount: 0.05 } }).decision).toBe("allow");
    expect(decide(p, "bot", { ...fresh, usage: { b: 0.1 } }, { tool: "pay", args: { amount: 0.200001 } })).toMatchObject({ reason: "budget", budget: { name: "b", max: 0.3 } });
    const call = { tool: "pay", args: { amount: 0.1 } };
    let s = fresh;
    for (let i = 0; i < 3; i++) s = afterForward(p, s, call, decide(p, "bot", s, call));
    expect(s.usage.b).toBe(0.3); // not 0.30000000000000004
    expect(decide(p, "bot", s, call).reason).toBe("budget");
    expect(decide(p, "bot", s, { tool: "pay", args: { amount: 0 } }).decision).toBe("allow");
  });

  test("a budget field behind something that is not an object is bad_arguments", () => {
    const p = policy({ agents: { bot: { tools: ["pay"] } }, tools: { pay: { effect: "write" } }, budgets: [{ name: "b", tool: "pay", field: "money.amount", max: 10, per: "run" }] });
    expect(decide(p, "bot", fresh, { tool: "pay", args: { money: [5] } }).reason).toBe("bad_arguments");
    expect(decide(p, "bot", fresh, { tool: "pay", args: { money: "5" } }).reason).toBe("bad_arguments");
  });

  test("a nested budget field", () => {
    const p = policy({ agents: { bot: { tools: ["pay"] } }, tools: { pay: { effect: "write" } }, budgets: [{ name: "b", tool: "pay", field: "money.amount", max: 10, per: "run" }] });
    expect(decide(p, "bot", fresh, { tool: "pay", args: { money: { amount: 11 } } }).reason).toBe("budget");
    expect(decide(p, "bot", fresh, { tool: "pay", args: { money: {} } }).reason).toBe("bad_arguments");
  });
});

describe("counting", () => {
  const p = shop();

  test("canonical JSON ignores key order and nothing else", () => {
    expect(canonical({ b: 1, a: { d: [1, 2], c: null } })).toBe('{"a":{"c":null,"d":[1,2]},"b":1}');
    expect(callKey({ tool: "t", args: { a: 1, b: 2 } })).toBe(callKey({ tool: "t", args: { b: 2, a: 1 } }));
    expect(callKey({ tool: "t", args: { a: { x: [{ p: 1, q: 2 }], y: 1 } } })).toBe(callKey({ tool: "t", args: { a: { y: 1, x: [{ q: 2, p: 1 }] } } })); // at any depth
    expect(callKey({ tool: "t", args: { a: 1 } })).toBe(callKey({ tool: "t", args: { a: 1.0 } })); // equal as JSON
    expect(callKey({ tool: "t", args: { a: [1, 2] } })).not.toBe(callKey({ tool: "t", args: { a: [2, 1] } }));
    expect(callKey({ tool: "t", args: { a: "X" } })).not.toBe(callKey({ tool: "t", args: { a: "x" } })); // values are not cleaned
    expect(callKey({ tool: "t", args: { a: "1" } })).not.toBe(callKey({ tool: "t", args: { a: 1 } }));
    expect(callKey({ tool: "t", args: {} })).not.toBe(callKey({ tool: "u", args: {} }));
  });

  test("every attempt counts as a step and as a repeat", () => {
    let s = fresh;
    s = afterAttempt(s, { tool: "get_order", args: { id: 1 } });
    s = afterAttempt(s, { tool: "get_order", args: { id: 1 } });
    s = afterAttempt(s, { tool: "get_order", args: { id: 2 } });
    expect(s.steps).toBe(3);
    expect(s.repeats[callKey({ tool: "get_order", args: { id: 1 } })]).toBe(2);
    expect(fresh.steps).toBe(0); // the old state is untouched
  });

  test("a forwarded call adds its cost and its budget value", () => {
    const call = { tool: "create_refund", args: { amount: 300 } };
    const v = decide(p, "bot", fresh, call);
    const s = afterForward(p, afterForward(p, fresh, call, v), call, v);
    expect(s.spend).toBeCloseTo(0.04);
    expect(s.usage["refunds-per-day"]).toBe(600);
    expect(s.steps).toBe(0); // forwarding does not count steps; attempts do
  });
});
