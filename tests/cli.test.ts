// The CLI commands that do not start a proxy, called in-process with captured output.
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Store, type Verdict } from "../src/index.ts";
import { main } from "../src/cli.ts";
import { PEEPAL_POLICY, PEEPAL_SERVER } from "./helpers.ts";

let dir: string;
let db: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "checkpost-cli-"));
  db = join(dir, "checkpost.db");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Run one command. Returns the exit code and what went to stdout and stderr. */
async function run(...argv: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(argv, { out: (l) => out.push(l), err: (l) => err.push(l), env: { CHECKPOST_DB: db, USER: "meera" } });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const hold: Verdict = { decision: "hold", reason: "irreversible_default", detail: "a person decides", check: 15 };
/** A store with one run and one held call, as a gateway would leave it. */
function heldCall(): { id: string; runId: string } {
  const store = new Store(db);
  const runId = store.startRun({ agent: "support-bot", customer: "peepal-cart", mode: "enforce" });
  const callId = store.recordCall({ runId, step: 1, tool: "create_refund", args: { amount: 900 }, verdict: hold, status: "decided" });
  const { id } = store.createApproval({ callId, runId, agent: "support-bot", tool: "create_refund", args: { amount: 900 }, verdict: hold, timeoutS: 60 });
  store.close();
  return { id, runId };
}

describe("check", () => {
  test("a valid policy prints a summary", async () => {
    const r = await run("check", PEEPAL_POLICY);
    expect(r.code).toBe(0);
    expect(r.out).toContain("is valid.");
    expect(r.out).toContain("agent ops-analyst: get_order, search_orders, get_customer, run_query");
    expect(r.out).toContain("budget refunds-per-day: create_refund.amount at most 5000 per day");
    expect(r.out).toContain("per day (the day in UTC)");
  });

  test("an invalid policy exits 1 and lists every problem with its path", async () => {
    const bad = join(dir, "bad.yaml");
    writeFileSync(bad, "version: 1\nmode: loud\nagents: { a: { tools: [x] } }\ntools: { x: { effect: read, rules: [{ when: { field: f, op: gt, value: big }, then: deny }] } }\n");
    const r = await run("check", bad);
    expect(r.code).toBe(1);
    expect(r.err).toContain("bad.yaml is not valid:");
    expect(r.err).toMatch(/\n {2}mode: /);
    expect(r.err).toContain("  tools.x.rules[0].when[0].value: value must be a finite number");
  });

  test("warnings are shown but do not fail the check", async () => {
    const warn = join(dir, "warn.yaml");
    writeFileSync(warn, "version: 1\nagents: { a: { tools: ['send_*'] } }\ntools: { x: { effect: read } }\n");
    const r = await run("check", warn);
    expect(r.code).toBe(0);
    expect(r.out).toContain('warning: agents.a.tools[0]: pattern "send_*" matches no tool in this policy');
  });
});

describe("explain", () => {
  test("prints the decision and which check made it", async () => {
    const r = await run("explain", "--policy", PEEPAL_POLICY, "--agent", "support-bot", "--tool", "create_refund", "--args", '{"amount": 25000}');
    expect(r.out).toBe("DENY  reason: rule  (check 10 of 16)\nNo refund above 20,000 from the bot\nrule 2 of create_refund: then deny");
    const sql = await run("explain", "--policy", PEEPAL_POLICY, "--agent", "ops-analyst", "--tool", "run_query", "--args", '{"sql": "select 1; drop table orders"}');
    expect(sql.out).toContain("DENY  reason: rule  (check 10 of 16)\nOnly read-only SQL is allowed");
    const held = await run("explain", "--policy", PEEPAL_POLICY, "--agent", "support-bot", "--tool", "cancel_order", "--args", '{"order_id": "PC-5001"}');
    expect(held.out).toContain("HOLD  reason: irreversible_default  (check 15 of 16)");
    const changed = await run("explain", "--policy", PEEPAL_POLICY, "--agent", "support-bot", "--tool", "get_order", "--changed");
    expect(changed.out).toContain("DENY  reason: tool_changed  (check 4 of 16)");
  });

  test("bad input is an error, not a decision", async () => {
    expect((await run("explain", "--policy", PEEPAL_POLICY, "--agent", "support-bot", "--tool", "get_order", "--args", "{oops")).err).toContain("--args is not valid JSON");
    expect((await run("explain", "--policy", PEEPAL_POLICY, "--tool", "get_order")).err).toContain("--agent is required");
  });
});

describe("approvals, approve, reject", () => {
  test("list what is waiting, approve with an edit, and it is no longer waiting", async () => {
    expect((await run("approvals")).out).toBe("Nothing is waiting for approval.");
    const { id } = heldCall();
    const list = await run("approvals");
    expect(list.out).toContain(`${id}  support-bot  create_refund {"amount":900}`);
    expect(list.out).toContain("why: a person decides");

    const r = await run("approve", id, "--edit", '{"amount": 700}', "--note", "half is fair");
    expect(r).toMatchObject({ code: 0, out: `${id} approved with edited arguments. The gateway picks this up on its next poll.` });
    const store = new Store(db);
    expect(store.getApproval(id)).toMatchObject({ status: "approved", decided_by: "meera", note: "half is fair", edit: { amount: 700 } });
    store.close();
    expect((await run("approvals")).out).toBe("Nothing is waiting for approval.");
  });

  test("reject, and a second answer is refused", async () => {
    const { id } = heldCall();
    expect((await run("reject", id, "--note", "no")).out).toContain(`${id} rejected`);
    const again = await run("approve", id);
    expect(again.code).toBe(1);
    expect(again.err).toContain(`approval ${id} is already rejected`);
    expect((await run("approve", "ap_nope")).err).toContain("no approval with id ap_nope");
    expect((await run("approve")).err).toContain("approve needs an approval id");
  });
});

describe("log and verify", () => {
  test("log lists runs, and replays one run entry by entry", async () => {
    const { runId } = heldCall();
    expect((await run("log")).out).toMatch(new RegExp(`^${runId}  \\S+  support-bot  enforce  1 call\\(s\\)  \\(open\\)$`));
    const replay = await run("log", "--run", runId);
    expect(replay.code).toBe(0);
    expect(replay.out.split("\n").map((l) => l.trim().split(/\s+/)[2])).toEqual(["run_started", "call_decided", "approval_requested"]);
    expect((await run("log", "--run", "run_nope")).err).toContain("no run with id run_nope");
  });

  test("verify passes on an untouched log and fails, with the entry, on a tampered one", async () => {
    const { runId } = heldCall();
    const ok = await run("verify");
    expect(ok.code).toBe(0);
    expect(ok.out).toMatch(/^Audit chain is intact: 3 entries, head [0-9a-f]{64}$/);

    const raw = new DatabaseSync(db);
    raw.exec(`UPDATE audit SET body = replace(body, '900', '9') WHERE seq = 2`);
    raw.close();
    const broken = await run("verify");
    expect(broken.code).toBe(1);
    expect(broken.err).toContain("Audit chain is BROKEN");
    expect(broken.err).toContain("entry 2: content does not match its hash");
    expect((await run("log", "--run", runId)).code).toBe(1);
  });
});

describe("pin", () => {
  test("writes the lock file, reports no change, and refuses to overwrite a different one without --accept", async () => {
    const lock = join(dir, "checkpost.lock.json");
    const first = await run("pin", "--lock", lock, "--", ...PEEPAL_SERVER);
    expect(first).toMatchObject({ code: 0, out: `Pinned 9 tools in ${lock}.` });
    const written = JSON.parse(readFileSync(lock, "utf8"));
    expect(Object.keys(written.tools)).toEqual(["cancel_order", "create_refund", "get_customer", "get_order", "issue_coupon", "run_query", "search_orders", "send_email", "update_address"]);
    expect((await run("pin", "--lock", lock, "--", ...PEEPAL_SERVER)).out).toBe(`${lock} is up to date (9 tools).`);

    written.tools.create_refund = "f".repeat(64);
    delete written.tools.run_query;
    writeFileSync(lock, JSON.stringify(written));
    const differs = await run("pin", "--lock", lock, "--", ...PEEPAL_SERVER);
    expect(differs.code).toBe(1);
    expect(differs.err).toContain("changed: create_refund");
    expect(differs.err).toContain("added: run_query");
    expect(JSON.parse(readFileSync(lock, "utf8")).tools.create_refund).toBe("f".repeat(64)); // untouched

    expect((await run("pin", "--accept", "--lock", lock, "--", ...PEEPAL_SERVER)).code).toBe(0);
    expect((await run("pin", "--lock", lock, "--", ...PEEPAL_SERVER)).out).toContain("up to date");
  });
});

describe("usage", () => {
  test("no arguments prints the usage; an unknown command is an error", async () => {
    expect((await run()).out).toContain("checkpost --agent <name> --policy <file>");
    expect((await run("frobnicate")).code).toBe(2);
    expect((await run("--agent", "a", "--", "true")).err).toContain("--policy is required");
    expect(existsSync(db)).toBe(false); // nothing was created along the way
  });
});
