import { describe, expect, test } from "vitest";
import { join } from "node:path";
import { PolicyError, loadPolicyFile, parsePolicy, parsePolicyText, patternMatches } from "../src/index.ts";
import { ROOT } from "./helpers.ts";

const base = () => ({
  version: 1,
  agents: { bot: { tools: ["get_*", "pay"] } },
  tools: { get_order: { effect: "read" }, pay: { effect: "irreversible", rules: [{ when: { field: "amount", op: "lte", value: 5 }, then: "allow" }] } },
});

/** Parse and return the "path: message" lines of every problem. */
function errors(policy: unknown): string[] {
  const r = parsePolicy(policy);
  return r.ok ? [] : r.errors.map((e) => `${e.path}: ${e.message}`);
}

describe("policy shape", () => {
  test("a minimal policy is valid and gets its defaults", () => {
    const r = parsePolicy(base());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.policy.mode).toBe("enforce");
    expect(r.policy.approval.timeout_s).toBe(120);
    expect(r.policy.limits).toEqual({});
    expect(r.policy.tools.pay!.cost).toBe(0);
    expect(r.policy.tools.get_order!.rules).toEqual([]);
    expect(r.policy.budgets).toEqual([]);
  });

  test("`when` may be one condition or a list; it is stored as a list", () => {
    const r = parsePolicy(base());
    expect(r.ok && r.policy.tools.pay!.rules[0]!.when).toEqual([{ field: "amount", op: "lte", value: 5 }]);
    const list = parsePolicy({ ...base(), tools: { x: { effect: "read", rules: [{ when: [{ field: "a", op: "eq", value: 1 }, { field: "b", op: "eq", value: 2 }], then: "deny" }] } } });
    expect(list.ok && list.policy.tools.x!.rules[0]!.when.length).toBe(2);
  });

  test("limits of 1 are the smallest allowed, and an agent may have no tools", () => {
    expect(parsePolicy({ ...base(), limits: { max_steps: 1, max_repeat: 1, max_spend: 0 }, agents: { idle: { tools: [] } } }).ok).toBe(true);
  });

  test("timezone is optional, defaults to UTC, and takes an IANA name", () => {
    const plain = parsePolicy(base());
    expect(plain.ok && plain.policy.timezone).toBe("UTC");
    const india = parsePolicy({ ...base(), timezone: "Asia/Kolkata" });
    expect(india.ok && india.policy.timezone).toBe("Asia/Kolkata");
  });

  test("both shipped customer policies are valid", () => {
    expect(loadPolicyFile(join(ROOT, "config/peepal-cart.yaml")).policy.customer).toBe("peepal-cart");
    expect(loadPolicyFile(join(ROOT, "config/neem-pharmacy.yaml")).policy.customer).toBe("neem-pharmacy");
  });

  test.each([
    ["wrong version", { ...base(), version: 2 }, "version"],
    ["missing agents", { version: 1, tools: {} }, "agents"],
    ["unknown top-level key", { ...base(), limts: {} }, "limts"],
    ["unknown mode", { ...base(), mode: "audit" }, "mode"],
    ["tool without effect", { ...base(), tools: { x: {} } }, "tools.x.effect"],
    ["unknown effect", { ...base(), tools: { x: { effect: "danger" } } }, "tools.x.effect"],
    ["negative cost", { ...base(), tools: { x: { effect: "read", cost: -1 } } }, "tools.x.cost"],
    ["fractional max_steps", { ...base(), limits: { max_steps: 2.5 } }, "limits.max_steps"],
    ["max_steps: 0", { ...base(), limits: { max_steps: 0 } }, "limits.max_steps"],
    ["max_repeat: 0", { ...base(), limits: { max_repeat: 0 } }, "limits.max_repeat"],
    ["negative max_spend", { ...base(), limits: { max_spend: -1 } }, "limits.max_spend"],
    ["a regex that only compiles without the u flag", { ...base(), tools: { x: { effect: "read", rules: [{ when: { field: "a", op: "matches", value: "\\@evil" }, then: "deny" }] } } }, "tools.x.rules[0].when[0].value"],
    ["zero approval timeout", { ...base(), approval: { timeout_s: 0 } }, "approval.timeout_s"],
    ["a time zone the runtime does not know", { ...base(), timezone: "Mars/Olympus_Mons" }, "timezone"],
    ["a time zone that is not text", { ...base(), timezone: 5.5 }, "timezone"],
    ["agent tools not a list", { ...base(), agents: { bot: { tools: "get_*" } } }, "agents.bot.tools"],
    ["unknown op", { ...base(), tools: { x: { effect: "read", rules: [{ when: { field: "a", op: "like", value: "b" }, then: "deny" }] } } }, "tools.x.rules[0].when[0].op"],
    ["unknown then", { ...base(), tools: { x: { effect: "read", rules: [{ when: { field: "a", op: "eq", value: "b" }, then: "block" }] } } }, "tools.x.rules[0].then"],
    ["rule without when", { ...base(), tools: { x: { effect: "read", rules: [{ then: "deny" }] } } }, "tools.x.rules[0].when"],
    ["empty when list", { ...base(), tools: { x: { effect: "read", rules: [{ when: [], then: "deny" }] } } }, "tools.x.rules[0].when"],
    ["typo in a condition key", { ...base(), tools: { x: { effect: "read", rules: [{ when: { field: "a", op: "eq", value: 1, optionl: true }, then: "deny" }] } } }, "tools.x.rules[0].when[0].optionl"],
    ["gt with a string value", { ...base(), tools: { x: { effect: "read", rules: [{ when: { field: "a", op: "gt", value: "5" }, then: "deny" }] } } }, "tools.x.rules[0].when[0].value"],
    ["in with a scalar", { ...base(), tools: { x: { effect: "read", rules: [{ when: { field: "a", op: "in", value: "a" }, then: "deny" }] } } }, "tools.x.rules[0].when[0].value"],
    ["in with a mixed list", { ...base(), tools: { x: { effect: "read", rules: [{ when: { field: "a", op: "in", value: ["a", 1] }, then: "deny" }] } } }, "tools.x.rules[0].when[0].value"],
    ["in with an empty list", { ...base(), tools: { x: { effect: "read", rules: [{ when: { field: "a", op: "in", value: [] }, then: "deny" }] } } }, "tools.x.rules[0].when[0].value"],
    ["contains with a number", { ...base(), tools: { x: { effect: "read", rules: [{ when: { field: "a", op: "contains", value: 5 }, then: "deny" }] } } }, "tools.x.rules[0].when[0].value"],
    ["read_only_sql without a boolean", { ...base(), tools: { x: { effect: "read", rules: [{ when: { field: "a", op: "read_only_sql", value: "yes" }, then: "deny" }] } } }, "tools.x.rules[0].when[0].value"],
    ["eq without a value", { ...base(), tools: { x: { effect: "read", rules: [{ when: { field: "a", op: "eq" }, then: "deny" }] } } }, "tools.x.rules[0].when[0].value"],
    ["a regex that does not compile", { ...base(), tools: { x: { effect: "read", rules: [{ when: [{ field: "a", op: "eq", value: 1 }, { field: "b", op: "matches", value: "(" }], then: "deny" }] } } }, "tools.x.rules[0].when[1].value"],
    ["budget with a bad period", { ...base(), budgets: [{ name: "b", tool: "pay", field: "amount", max: 5, per: "week" }] }, "budgets[0].per"],
    ["budget without a field", { ...base(), budgets: [{ name: "b", tool: "pay", max: 5, per: "day" }] }, "budgets[0].field"],
  ])("rejects %s and names the path", (_name, policy, path) => {
    const found = errors(policy);
    expect(found.length).toBeGreaterThan(0);
    expect(found.some((e) => e.startsWith(path))).toBe(true);
  });

  test("every problem is listed, not just the first", () => {
    const found = errors({ version: 3, agents: {}, tools: { x: { effect: "nope" } }, mode: "maybe" });
    expect(found.length).toBe(3);
  });
});

describe("cross references", () => {
  test("a budget naming an unknown tool is an error", () => {
    expect(errors({ ...base(), budgets: [{ name: "b", tool: "refund", field: "amount", max: 5, per: "day" }] })).toEqual(['budgets[0].tool: unknown tool "refund"']);
  });

  test("two budgets with one name is an error", () => {
    const b = { name: "b", tool: "pay", field: "amount", max: 5, per: "day" };
    expect(errors({ ...base(), budgets: [b, b] })).toEqual(['budgets[1].name: duplicate budget name "b"']);
  });

  test("a redact pattern that does not compile, or matches nothing at all, is an error", () => {
    expect(errors({ ...base(), redact: [{ name: "x", pattern: "[" }] })[0]).toMatch(/^redact\[0\]\.pattern: regular expression does not compile/);
    expect(errors({ ...base(), redact: [{ name: "x", pattern: "\\d*" }] })).toEqual(["redact[0].pattern: pattern matches the empty string"]);
  });

  test("an agent pattern that matches no tool, and a tool nobody may use, are warnings", () => {
    const r = parsePolicy({ ...base(), agents: { bot: { tools: ["get_*", "send_*"] } } });
    expect(r.ok && r.warnings.map((w) => w.path)).toEqual(["agents.bot.tools[1]", "tools.pay"]);
  });
});

describe("loading", () => {
  test("broken YAML is a policy error, not a crash", () => {
    expect(() => parsePolicyText("version: 1\nagents: [oops")).toThrow(PolicyError);
  });

  test("a duplicate key in YAML is refused instead of silently keeping one", () => {
    expect(() => parsePolicyText("version: 1\nagents: {}\ntools: {}\nmode: shadow\nmode: enforce")).toThrow(PolicyError);
  });

  test("a missing file says which file", () => {
    expect(() => loadPolicyFile("/nonexistent/checkpost.yaml")).toThrow(/cannot read \/nonexistent\/checkpost.yaml/);
  });

  test("the error message lists the path of each problem", () => {
    try {
      parsePolicyText("version: 1\nagents: {}\ntools:\n  x: { effect: oops }\nbudgets: [{ name: b, tool: y, field: f, max: 1, per: year }]", "bad.yaml");
      expect.unreachable();
    } catch (e) {
      expect((e as Error).message).toMatch(/^bad.yaml is not valid:\n {2}tools\.x\.effect: .*\n {2}budgets\[0\]\.per: /);
    }
  });
});

describe("tool patterns", () => {
  test.each([
    ["get_*", "get_order", true],
    ["get_*", "get_", true],
    ["get_*", "forget_order", false],
    ["*", "anything", true],
    ["*_order", "get_order", true],
    ["g*_o*r", "get_order", true],
    ["get_order", "get_order", true],
    ["get_order", "get_orders", false],
    ["get.order", "get_order", false],
    ["get_order", "GET_ORDER", false],
    ["a+b", "aab", false],
  ])("%s vs %s -> %s", (pattern, name, expected) => {
    expect(patternMatches(pattern, name)).toBe(expected);
  });
});
