// The command line for version 2: --context and CHECKPOST_CONTEXT on a run, and `explain` with --context and
// --lookup, so one call can be dry-run without a tool server.
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main, readContext } from "../src/cli.ts";

const PAGE = `
version: 2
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
`;

let dir: string;
let policy: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "checkpost-cli2-"));
  policy = join(dir, "policy.yaml");
  writeFileSync(policy, PAGE);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function run(argv: string[], env: Record<string, string> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(argv, { out: (l) => out.push(l), err: (l) => err.push(l), env: { CHECKPOST_DB: join(dir, "checkpost.db"), ...env } });
  return { code, out: out.join("\n"), err: err.join("\n") };
}
const explain = (extra: string[], env?: Record<string, string>) =>
  run(["explain", "--policy", policy, "--agent", "support-bot", "--tool", "update_address", "--args", '{"order_id":"PC-5006","address":"14 Lake Road"}', ...extra], env);
const ORDER = '{"id":"PC-5006","customer_id":"C-103","status":"placed"}';

describe("reading the context", () => {
  test("--context key=value, repeatable; the value may hold = and spaces", () => {
    expect(readContext(["customer_id=C-101", "ticket=T-9", "note=a=b c"], undefined)).toEqual({ customer_id: "C-101", ticket: "T-9", note: "a=b c" });
    expect(readContext(undefined, undefined)).toEqual({});
    expect(readContext([], "")).toEqual({});
  });
  test("CHECKPOST_CONTEXT is one JSON object of strings, and a --context flag wins over it", () => {
    expect(readContext(undefined, '{"customer_id":"C-101","ticket":"T-9"}')).toEqual({ customer_id: "C-101", ticket: "T-9" });
    expect(readContext(["customer_id=C-103"], '{"customer_id":"C-101","ticket":"T-9"}')).toEqual({ customer_id: "C-103", ticket: "T-9" });
  });
  test("an empty value is kept as given; the engine counts it as not set", () => {
    expect(readContext(["customer_id="], undefined)).toEqual({ customer_id: "" });
  });
  test("anything half understood stops the command", () => {
    expect(() => readContext(["customer_id"], undefined)).toThrow(/--context must be key=value/);
    expect(() => readContext(["=C-101"], undefined)).toThrow(/--context must be key=value/);
    expect(() => readContext(undefined, "{oops")).toThrow(/CHECKPOST_CONTEXT is not valid JSON/);
    expect(() => readContext(undefined, '["customer_id"]')).toThrow(/CHECKPOST_CONTEXT must be a JSON object/);
    expect(() => readContext(undefined, '"C-101"')).toThrow(/CHECKPOST_CONTEXT must be a JSON object/);
    for (const value of ["101", "true", "null", '["C-101"]', '{"id":"C-101"}']) {
      expect(() => readContext(undefined, `{"customer_id":${value}}`)).toThrow(/must be a JSON object of strings \("customer_id" is not a string\)/);
    }
  });
  test("a run does not start on context it cannot read, and no tool server is started", async () => {
    const marker = join(dir, "server-started");
    const server = ["--", process.execPath, "-e", `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "x")`];
    const bad = await run(["--agent", "support-bot", "--policy", policy, "--context", "customer_id", ...server]);
    expect(bad).toMatchObject({ code: 1, err: 'checkpost: --context must be key=value (got "customer_id")' });
    const env = await run(["--agent", "support-bot", "--policy", policy, ...server], { CHECKPOST_CONTEXT: '{"customer_id":101}' });
    expect(env.code).toBe(1);
    expect(env.err).toContain("CHECKPOST_CONTEXT must be a JSON object of strings");
    expect(existsSync(marker)).toBe(false);
  });
});

describe("explain, without a tool server", () => {
  test("no context: check 7", async () => {
    const r = await explain([]);
    expect(r.out).toBe('DENY  reason: no_context  (check 7 of 16)\nThis run does not carry "customer_id", and agent "support-bot" needs it on every run.');
  });

  test("context but no answer for the lookup: check 8, and it says how to give one", async () => {
    const r = await explain(["--context", "customer_id=C-103"]);
    expect(r.out).toBe('DENY  reason: lookup_failed  (check 8 of 16)\nLookup "order" (get_order) failed: no answer was given for it.\nlookup order: failed, no answer was given for it');
  });

  test("context and the lookup's answer: the decision the gateway would make", async () => {
    const mine = await explain(["--context", "customer_id=C-103", "--lookup", `order=${ORDER}`]);
    expect(mine.out).toBe(`ALLOW  reason: effect_default  (check 16 of 16)\nNo rule matched and "update_address" is a write tool.\nlookup order: ${ORDER}`);
    const theirs = await explain(["--context", "customer_id=C-101", "--lookup", `order=${ORDER}`]);
    expect(theirs.out).toBe(`DENY  reason: rule  (check 10 of 16)\nThat order belongs to another customer\nrule 1 of update_address: then deny\nlookup order: ${ORDER}`);
    const gone = await explain(["--context", "customer_id=C-103", "--lookup", 'order={"customer_id":"C-103","status":"shipped"}']);
    expect(gone.out).toContain("DENY  reason: rule  (check 10 of 16)\nThe order has already left the warehouse\nrule 2 of update_address: then deny");
  });

  test("CHECKPOST_CONTEXT works here too, and --context wins over it", async () => {
    expect((await explain(["--lookup", `order=${ORDER}`], { CHECKPOST_CONTEXT: '{"customer_id":"C-103"}' })).out).toContain("ALLOW");
    expect((await explain(["--context", "customer_id=C-101", "--lookup", `order=${ORDER}`], { CHECKPOST_CONTEXT: '{"customer_id":"C-103"}' })).out).toContain("DENY  reason: rule");
  });

  test("a lookup given as null, a list or a string is a lookup that failed", async () => {
    for (const answer of ["null", "[]", '"placed"', "7"]) {
      expect((await explain(["--context", "customer_id=C-103", "--lookup", `order=${answer}`])).out).toContain("DENY  reason: lookup_failed  (check 8 of 16)");
    }
  });

  test("the lookups are not shown when the call never got that far", async () => {
    const r = await explain(["--lookup", `order=${ORDER}`]);
    expect(r.out).not.toContain("lookup order");
  });

  test("bad input is an error, not a decision", async () => {
    expect((await explain(["--lookup", "order={oops"])).err).toBe("checkpost: --lookup order is not valid JSON");
    expect((await explain(["--lookup", "order"])).err).toContain("--lookup must be name='<json object>'");
    expect((await explain(["--lookup", "customer={}"])).err).toBe('checkpost: --lookup customer: "update_address" defines no lookup called "customer" (it defines order)');
    expect((await explain(["--context", "nope"])).err).toContain("--context must be key=value");
    expect((await explain(["--context", "nope"])).code).toBe(1);
  });
});

describe("check", () => {
  test("the summary says which context a run must carry and what each tool looks up", async () => {
    const r = await run(["check", policy]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("agent support-bot: get_order, update_address; every run must carry customer_id");
    expect(r.out).toContain("tool update_address: write, 2 rule(s), cost 0, looks up order from get_order");
    expect(r.out).toContain("tool get_order: read, 0 rule(s), cost 0");
  });

  test("a version 1 file that uses context is refused with the words needs version: 2", async () => {
    writeFileSync(policy, PAGE.replace("version: 2", "version: 1"));
    const r = await run(["check", policy]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("agents.support-bot.context: context needs version: 2");
    expect(r.err).toContain("tools.update_address.lookups: lookups needs version: 2");
    expect(r.err).toContain("tools.update_address.rules[0].when[0].value_from: value_from needs version: 2");
  });
});
