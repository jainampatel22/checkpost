// Version 2 of the policy file: context, lookups, value_from and prefixed paths. One test per sentence of
// "Context and lookups (version 2)" in docs/POLICY.md that is about the shape of the file.
import { describe, expect, test } from "vitest";
import { DEFAULT_LOOKUP_TIMEOUT_S, parsePolicy, parsePolicyText, splitPath } from "../src/index.ts";

type Json = Record<string, unknown>;

/** The example from the page, as an object. */
function page(): Json {
  return {
    version: 2,
    limits: { lookup_timeout_s: 5 },
    agents: { "support-bot": { tools: ["get_order", "update_address"], context: ["customer_id"] } },
    tools: {
      get_order: { effect: "read" },
      update_address: {
        effect: "write",
        lookups: { order: { tool: "get_order", args: { order_id: { from: "args.order_id" } } } },
        rules: [
          { when: { field: "lookup.order.customer_id", op: "ne", value_from: "context.customer_id" }, then: "deny", reason: "That order belongs to another customer" },
          { when: { field: "lookup.order.status", op: "not_in", value: ["placed", "packed"] }, then: "deny", reason: "The order has already left the warehouse" },
        ],
      },
    },
  };
}

/** The page's example with one part of `update_address` replaced. */
function withTool(change: Json, top: Json = {}): Json {
  const p = page() as { tools: Record<string, Json> };
  p.tools.update_address = { ...p.tools.update_address, ...change };
  return { ...p, ...top };
}
const withRule = (when: Json, top: Json = {}) => withTool({ rules: [{ when, then: "deny" }] }, top);
const withArg = (arg: unknown) => withTool({ lookups: { order: { tool: "get_order", args: { order_id: arg } } } });

const errors = (input: unknown): string[] => {
  const r = parsePolicy(input);
  return r.ok ? [] : r.errors.map((e) => `${e.path}: ${e.message}`);
};
const valid = (input: unknown) => expect(errors(input)).toEqual([]);
const invalid = (input: unknown, path: string, words?: RegExp) => {
  const found = errors(input).filter((e) => e.startsWith(path));
  expect(found.length, `expected an error at ${path}, got ${JSON.stringify(errors(input))}`).toBeGreaterThan(0);
  if (words) expect(found.join("\n")).toMatch(words);
};

describe("the page's example", () => {
  test("is a valid version 2 policy, as an object and as YAML", () => {
    valid(page());
    const { policy } = parsePolicyText(`
version: 2
limits:
  lookup_timeout_s: 5
agents:
  support-bot:
    tools: ["get_order", "update_address"]
    context: [customer_id]
tools:
  get_order:
    effect: read
  update_address:
    effect: write
    lookups:
      order:
        tool: get_order
        args:
          order_id: { from: args.order_id }
    rules:
      - when: { field: lookup.order.customer_id, op: ne, value_from: context.customer_id }
        then: deny
        reason: That order belongs to another customer
      - when: { field: lookup.order.status, op: not_in, value: [placed, packed] }
        then: deny
        reason: The order has already left the warehouse
`);
    expect(policy.version).toBe(2);
    expect(policy.agents["support-bot"]!.context).toEqual(["customer_id"]);
    expect(policy.tools.update_address!.lookups).toEqual({ order: { tool: "get_order", args: { order_id: { from: "args.order_id" } } } });
    expect(policy.tools.update_address!.rules[0]!.when[0]).toMatchObject({ field: "lookup.order.customer_id", op: "ne", value_from: "context.customer_id" });
  });

  test("version is 1 or 2 and nothing else", () => {
    for (const version of [0, 3, "2", null, 2.5]) invalid({ ...page(), version }, "version");
    invalid((({ version: _drop, ...rest }) => rest)(page() as { version: number }), "version");
  });

  test("lookup_timeout_s is optional, 5 when left out, and at least 1", () => {
    expect(DEFAULT_LOOKUP_TIMEOUT_S).toBe(5);
    const r = parsePolicy({ ...page(), limits: {} });
    expect(r.ok && r.policy.limits.lookup_timeout_s).toBeUndefined();
    valid({ ...page(), limits: { lookup_timeout_s: 1 } });
    valid({ ...page(), limits: { lookup_timeout_s: 2.5 } });
    for (const lookup_timeout_s of [0, 0.5, -1, "5", null]) invalid({ ...page(), limits: { lookup_timeout_s } }, "limits.lookup_timeout_s");
  });
});

describe("a version 1 policy that uses any of it needs version: 2", () => {
  const v1 = (p: Json) => ({ ...p, version: 1 });
  const plain = { version: 1, agents: { bot: { tools: ["*"] } }, tools: { get_order: { effect: "read" }, pay: { effect: "write" } } };

  test("each feature on its own is a policy error that says so", () => {
    invalid({ ...plain, limits: { lookup_timeout_s: 5 } }, "limits.lookup_timeout_s", /needs version: 2/);
    invalid({ ...plain, agents: { bot: { tools: ["*"], context: ["customer_id"] } } }, "agents.bot.context", /needs version: 2/);
    invalid({ ...plain, agents: { bot: { tools: ["*"], context: [] } } }, "agents.bot.context", /needs version: 2/);
    invalid({ ...plain, tools: { ...plain.tools, pay: { effect: "write", lookups: { order: { tool: "get_order" } } } } }, "tools.pay.lookups", /needs version: 2/);
    invalid({ ...plain, tools: { ...plain.tools, pay: { effect: "write", lookups: {} } } }, "tools.pay.lookups", /needs version: 2/);
    invalid({ ...plain, tools: { ...plain.tools, pay: { effect: "write", rules: [{ when: { field: "a", op: "eq", value_from: "args.b" }, then: "deny" }] } } }, "tools.pay.rules[0].when[0].value_from", /needs version: 2/);
  });

  test("the page's example with version: 1 names every use", () => {
    const found = errors(v1(page()));
    expect(found.every((e) => e.includes("needs version: 2"))).toBe(true);
    expect(found.map((e) => e.split(":")[0])).toEqual(["limits.lookup_timeout_s", "agents.support-bot.context", "tools.update_address.lookups", "tools.update_address.rules[0].when[0].value_from"]);
  });

  test("a version 1 field that happens to start with args., context. or lookup. is still an argument path", () => {
    valid({ ...plain, tools: { ...plain.tools, pay: { effect: "write", rules: [{ when: [{ field: "context.customer_id", op: "eq", value: "C-1" }, { field: "lookup.order.status", op: "eq", value: "x" }, { field: "args.a", op: "eq", value: "x" }], then: "deny" }] } } });
    expect(splitPath(1, "context.customer_id")).toEqual({ root: "args", path: "context.customer_id" });
  });
});

describe("agents.<name>.context", () => {
  test("is a list of key names", () => {
    const agents = (context: unknown) => ({ ...page(), agents: { "support-bot": { tools: ["*"], context } } });
    valid(agents([]));
    valid(agents(["customer_id", "ticket_id"]));
    for (const context of ["customer_id", [""], [1], { customer_id: true }, null]) invalid(agents(context), "agents.support-bot.context");
  });
});

describe("tools.<name>.lookups", () => {
  test("the looked-up tool must be in tools with effect: read; anything else is a policy error", () => {
    invalid(withTool({ lookups: { order: { tool: "get_orders" } } }), "tools.update_address.lookups.order.tool", /unknown tool "get_orders"/);
    const tools = (effect: string) => ({ ...withTool({ lookups: { order: { tool: "other" } } }), tools: { ...(withTool({ lookups: { order: { tool: "other" } } }).tools as Json), other: { effect } } });
    valid(tools("read"));
    invalid(tools("write"), "tools.update_address.lookups.order.tool", /effect: read/);
    invalid(tools("irreversible"), "tools.update_address.lookups.order.tool", /effect: read/);
  });

  test("it may be the same tool the lookup is defined on, when that tool is a read", () => {
    const p = page() as { tools: Record<string, Json> };
    p.tools.get_order = { effect: "read", lookups: { self: { tool: "get_order", args: { order_id: { from: "args.order_id" } } } }, rules: [{ when: { field: "lookup.self.status", op: "eq", value: "cancelled" }, then: "deny" }] };
    valid(p);
    invalid(withTool({ lookups: { self: { tool: "update_address" } } }), "tools.update_address.lookups.self.tool", /effect: read/);
  });

  test("an argument is { from: <path> } with args. or context. in front, or { value: <string, number or boolean> }", () => {
    for (const arg of [{ from: "args.order_id" }, { from: "args.order.id" }, { from: "context.customer_id" }, { value: "PC-1" }, { value: 7 }, { value: false }, { value: "" }]) valid(withArg(arg));
    const at = "tools.update_address.lookups.order.args.order_id";
    for (const from of ["order_id", "lookup.order.id", "args.", "context.", "args", "context", ""]) invalid(withArg({ from }), at);
    for (const value of [null, ["a"], { a: 1 }]) invalid(withArg({ value }), at);
    invalid(withArg({ from: "args.order_id", value: "PC-1" }), at, /either/);
    invalid(withArg({}), at, /either/);
    invalid(withArg("args.order_id"), at);
    invalid(withArg({ from: "args.order_id", extra: 1 }), at);
  });

  test("a lookup needs a tool; args may be left out; unknown keys and dotted names are errors", () => {
    valid(withTool({ lookups: { order: { tool: "get_order" } }, rules: [] }));
    invalid(withTool({ lookups: { order: { args: {} } } }), "tools.update_address.lookups.order.tool");
    invalid(withTool({ lookups: { order: { tool: "get_order", cache: true } } }), "tools.update_address.lookups.order.cache", /unknown key/);
    invalid(withTool({ lookups: { "order.v2": { tool: "get_order" } }, rules: [] }), "tools.update_address.lookups.order.v2", /dot/);
    invalid(withTool({ lookups: ["order"] }), "tools.update_address.lookups");
  });

  test("lookups keep the order they are written in", () => {
    const r = parsePolicy(withTool({ lookups: { zebra: { tool: "get_order" }, order: { tool: "get_order" }, apple: { tool: "get_order" } }, rules: [] }));
    expect(r.ok && Object.keys(r.policy.tools.update_address!.lookups!)).toEqual(["zebra", "order", "apple"]);
  });
});

describe("paths and value_from", () => {
  const at = "tools.update_address.rules[0].when[0]";

  test("a field can start with args., context. or lookup.<name>.; with none of these it is an argument path", () => {
    for (const field of ["order_id", "args.order_id", "args.context", "context.customer_id", "context.anything_else", "lookup.order.status", "lookup.order.customer.id", "customer.email", "context", "args", "lookup"]) {
      valid(withRule({ field, op: "eq", value: "x" }));
    }
    expect(splitPath(2, "order_id")).toEqual({ root: "args", path: "order_id" });
    expect(splitPath(2, "args.order_id")).toEqual({ root: "args", path: "order_id" });
    expect(splitPath(2, "args.context")).toEqual({ root: "args", path: "context" });
    expect(splitPath(2, "context.customer_id")).toEqual({ root: "context", path: "customer_id" });
    expect(splitPath(2, "lookup.order.customer.id")).toEqual({ root: "lookup", lookup: "order", path: "customer.id" });
    expect(splitPath(2, "context")).toEqual({ root: "args", path: "context" });
  });

  test("a prefix with nothing behind it is a policy error", () => {
    for (const field of ["args.", "context.", "lookup.", "lookup.order", "lookup.order.", "lookup..status"]) invalid(withRule({ field, op: "eq", value: "x" }), `${at}.field`);
  });

  test("a rule that reads a lookup its tool does not define is a policy error, on either side", () => {
    invalid(withRule({ field: "lookup.customer.tier", op: "eq", value: "gold" }), `${at}.field`, /reads lookup "customer", which "update_address" does not define/);
    invalid(withRule({ field: "tier", op: "eq", value_from: "lookup.customer.tier" }), `${at}.value_from`, /does not define/);
    // a lookup defined on another tool does not count
    const p = page() as { tools: Record<string, Json> };
    p.tools.cancel_order = { effect: "irreversible", rules: [{ when: { field: "lookup.order.status", op: "eq", value: "shipped" }, then: "deny" }] };
    invalid(p, "tools.cancel_order.rules[0].when[0].field", /does not define/);
  });

  test("a condition has either value or value_from, never both, never neither", () => {
    valid(withRule({ field: "lookup.order.customer_id", op: "ne", value_from: "context.customer_id" }));
    invalid(withRule({ field: "order_id", op: "eq", value: "x", value_from: "context.customer_id" }), `${at}.value_from`, /never both/);
    invalid(withRule({ field: "order_id", op: "eq", value: null, value_from: "context.customer_id" }), `${at}.value_from`, /never both/);
    invalid(withRule({ field: "order_id", op: "eq" }), `${at}.value`);
  });

  test("value_from is a path with one of the three prefixes", () => {
    for (const value_from of ["args.other", "context.customer_id", "lookup.order.customer_id"]) valid(withRule({ field: "order_id", op: "eq", value_from }));
    for (const value_from of ["other", "customer.id", "args.", "context.", "lookup.order", "context", ""]) invalid(withRule({ field: "order_id", op: "eq", value_from }), `${at}.value_from`);
    for (const value_from of [7, true, ["args.a"], { from: "args.a" }]) invalid(withRule({ field: "order_id", op: "eq", value_from }), `${at}.value_from`);
  });

  test("value_from cannot be used with matches, not_matches or read_only_sql: a pattern must never come from data", () => {
    for (const op of ["matches", "not_matches", "read_only_sql"]) invalid(withRule({ field: "order_id", op, value_from: "context.pattern" }), `${at}.value_from`, /cannot be used with/);
    for (const op of ["eq", "ne", "in", "not_in", "gt", "gte", "lt", "lte", "contains", "not_contains", "starts_with", "not_starts_with", "ends_with", "not_ends_with"]) {
      valid(withRule({ field: "order_id", op, value_from: "lookup.order.x" }));
    }
  });

  test("a budget field is always an argument path", () => {
    const budget = (field: string) => ({ ...page(), budgets: [{ name: "b", tool: "update_address", field, max: 10, per: "run" }] });
    valid(budget("amount"));
    valid(budget("args.amount"));
    invalid(budget("context.amount"), "budgets[0].field", /always an argument path/);
    invalid(budget("lookup.order.total"), "budgets[0].field", /always an argument path/);
    invalid(budget("args."), "budgets[0].field");
  });
});
