// End to end over real stdio: an MCP client -> checkpost (child process) -> the Peepal Cart server (its child).
// What reached the server is read from the server's own call log, not from anything checkpost says.
import { afterEach, describe, expect, test } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { main } from "../src/cli.ts";
import { Store, makeLock, startProxy, type ToolDefinition } from "../src/index.ts";
import { ECHO_SERVER, NODE, PEEPAL_POLICY, PEEPAL_SERVER, ROOT, TS, hardKill, policyFrom, startStack, waitFor, type Stack } from "./helpers.ts";

let s: Stack;
let open: Stack | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});
/** Start a stack and make sure it is stopped after the test, pass or fail. */
async function start(options: Parameters<typeof startStack>[0]): Promise<Stack> {
  open = await startStack(options);
  return open;
}

const refund = (amount: number, order_id = "PC-5003") => ({ name: "create_refund", arguments: { order_id, amount } });
const pending = () => s.store.listApprovals("pending")[0];
const calls = () => s.store.listCalls(s.store.listRuns()[0]!.id);

describe("what the agent sees", () => {
  test("tools/list shows only the tools this agent may use; the rest are hidden and logged", async () => {
    s = await start({ policy: PEEPAL_POLICY, agent: "ops-analyst" });
    const names = (await s.client.listTools()).tools.map((t) => t.name);
    expect(names).toEqual(["get_order", "search_orders", "get_customer", "run_query"]);
    expect(s.stderr()).toContain("hidden (not_allowed): create_refund, cancel_order, update_address, send_email, issue_coupon");
    const listed = s.store.listAudit().find((e) => e.kind === "tools_listed")!;
    expect(JSON.parse(listed.body)).toMatchObject({ offered: 9, hidden: { not_in_policy: [], changed_since_pin: [] } });
  });

  test("a tool the policy does not name is hidden, and calling it anyway is denied and never arrives", async () => {
    const policy = policyFrom(PEEPAL_POLICY);
    delete (policy.tools as Record<string, unknown>).issue_coupon;
    policy.budgets = [(policy.budgets as unknown[])[0]];
    s = await start({ policy, agent: "support-bot" });
    expect((await s.client.listTools()).tools.map((t) => t.name)).not.toContain("issue_coupon");
    expect(s.stderr()).toContain("hidden (not_in_policy): issue_coupon");
    const r = await s.client.callTool({ name: "issue_coupon", arguments: { customer_id: "C-101", percent: 5 } });
    expect(r.isError).toBe(true);
    expect(s.text(r)).toContain("reason: unknown_tool");
    expect(s.executed()).toEqual([]);
  });

  test("results come back redacted, and the store never sees the card or phone number", async () => {
    s = await start({ policy: PEEPAL_POLICY, agent: "support-bot" });
    const r = await s.client.callTool({ name: "get_order", arguments: { order_id: "PC-5001" } });
    expect(JSON.parse(s.text(r))).toMatchObject({ id: "PC-5001", total: 1840, paid_with_card: "[redacted:card]", contact_phone: "[redacted:phone]" });
    const stored = JSON.stringify([calls(), s.store.listAudit()]);
    expect(stored).not.toContain("4111 1111 1111 1111");
    expect(stored).not.toContain("98200 11223");
    expect(stored).toContain("[redacted:card]");
  });

  test("resources, prompts and ping pass through; anything else is not forwarded", async () => {
    s = await start({ policy: PEEPAL_POLICY, agent: "support-bot" });
    expect((await s.client.listResources()).resources.map((r) => r.uri)).toEqual(["peepal://policies/refunds"]);
    const doc = await s.client.readResource({ uri: "peepal://policies/refunds" });
    expect((doc.contents[0] as { text: string }).text).toContain("Refunds up to 500 are automatic");
    expect((await s.client.listPrompts()).prompts.map((p) => p.name)).toEqual(["apologise"]);
    const prompt = await s.client.getPrompt({ name: "apologise", arguments: { order_id: "PC-5002" } });
    expect((prompt.messages[0]!.content as { text: string }).text).toContain("PC-5002");
    await s.client.ping();
    await expect(s.client.request({ method: "tasks/list" } as never, (await import("@modelcontextprotocol/sdk/types.js")).ResultSchema)).rejects.toThrow();
  });
});

describe("deny", () => {
  test("a denied call never reaches the server, and the data proves it", async () => {
    s = await start({ policy: PEEPAL_POLICY, agent: "ops-analyst" });
    const attempts = [
      "delete from orders",
      "select 1; drop table orders",
      "select '/*' ; drop table orders; select '*/'",
      "with gone as (delete from orders returning *) select * from gone",
      "update orders set total = 0 where id = 'PC-5001'",
    ];
    for (const sql of attempts) {
      const r = await s.client.callTool({ name: "run_query", arguments: { sql } });
      expect(r.isError).toBe(true);
      expect(s.text(r)).toBe("Blocked by checkpost: Only read-only SQL is allowed (reason: rule). The call was not run. Do not retry it.");
    }
    expect(s.executed()).toEqual([]);
    const count = await s.client.callTool({ name: "run_query", arguments: { sql: "select count(*) as n, sum(total) as total from orders" } });
    expect(JSON.parse(s.text(count))).toEqual([{ n: 6, total: 33700 }]); // every row is still there
    expect(s.executed().map((c) => c.tool)).toEqual(["run_query"]);
    expect(calls().map((c) => `${c.decision}/${c.reason}/${c.forwarded}`)).toEqual([...attempts.map(() => "deny/rule/false"), "allow/effect_default/true"]);
  });

  test("not allowed for this agent, a deny rule, bad arguments: none arrive", async () => {
    s = await start({ policy: PEEPAL_POLICY, agent: "support-bot" });
    const reasons = [];
    for (const call of [
      { name: "run_query", arguments: { sql: "select 1" } },
      refund(25000),
      { name: "create_refund", arguments: { order_id: "PC-5003", amount: "300" } },
      refund(-300),
      { name: "send_email", arguments: { to: "asha.verma@mail.example", subject: "Your card", body: "We charged 4111 1111 1111 1111" } },
      { name: "issue_coupon", arguments: { customer_id: "C-101", percent: 80 } },
    ]) {
      const r = await s.client.callTool(call);
      expect(r.isError).toBe(true);
      reasons.push(/reason: (\w+)/.exec(s.text(r))![1]);
    }
    expect(reasons).toEqual(["not_allowed", "rule", "bad_arguments", "bad_arguments", "rule", "rule"]);
    expect(s.executed()).toEqual([]);
  });

  test("the third identical call is stopped by the repeat cap", async () => {
    s = await start({ policy: PEEPAL_POLICY, agent: "support-bot" });
    const call = { name: "get_order", arguments: { order_id: "PC-5002" } };
    expect((await s.client.callTool(call)).isError).toBeFalsy();
    expect((await s.client.callTool({ name: "get_order", arguments: { order_id: "PC-5002" } })).isError).toBeFalsy();
    expect(s.text(await s.client.callTool(call))).toContain("reason: repeat_cap");
    expect(s.executed().length).toBe(2);
  });
});

describe("hold", () => {
  test("a held call arrives only after approval, and exactly once", async () => {
    s = await start({ policy: PEEPAL_POLICY, agent: "support-bot" });
    const call = s.client.callTool(refund(900));
    const ap = await waitFor(pending);
    expect(ap).toMatchObject({ agent: "support-bot", tool: "create_refund", args: { order_id: "PC-5003", amount: 900 }, reason: "irreversible_default" });
    await new Promise((r) => setTimeout(r, 200));
    expect(s.executed()).toEqual([]); // five poll intervals later it still has not gone anywhere

    s.store.decideApproval(ap.id, { approve: true, by: "meera" });
    const r = await call;
    expect(JSON.parse(s.text(r))).toMatchObject({ order_id: "PC-5003", amount: 900, status: "sent to bank" });
    await new Promise((r) => setTimeout(r, 150));
    expect(s.executed()).toEqual([{ n: 1, tool: "create_refund", args: { order_id: "PC-5003", amount: 900 } }]);
    expect(calls()[0]).toMatchObject({ decision: "hold", status: "forwarded", forwarded: true, approval_id: ap.id });
  });

  test("a rejected call never arrives", async () => {
    s = await start({ policy: PEEPAL_POLICY, agent: "support-bot" });
    const call = s.client.callTool({ name: "cancel_order", arguments: { order_id: "PC-5006" } });
    s.store.decideApproval((await waitFor(pending)).id, { approve: false, by: "meera", note: "customer changed their mind" });
    const r = await call;
    expect(r.isError).toBe(true);
    expect(s.text(r)).toContain("a person rejected it (customer changed their mind)");
    const order = await s.client.callTool({ name: "get_order", arguments: { order_id: "PC-5006" } });
    expect(JSON.parse(s.text(order)).status).toBe("placed"); // not cancelled
    expect(s.executed().map((c) => c.tool)).toEqual(["get_order"]);
  });

  test("a call nobody answers is denied at approval.timeout_s and never arrives; approving late does nothing", async () => {
    s = await start({ policy: policyFrom(PEEPAL_POLICY, { approval: { timeout_s: 0.4 } }), agent: "support-bot" });
    const started = Date.now();
    const r = await s.client.callTool(refund(900));
    expect(Date.now() - started).toBeGreaterThanOrEqual(380);
    expect(r.isError).toBe(true);
    expect(s.text(r)).toContain("nobody approved it within 0.4 seconds");
    const ap = s.store.listApprovals()[0]!;
    expect(ap.status).toBe("timeout");
    expect(() => s.store.decideApproval(ap.id, { approve: true })).toThrow(/already timeout/);
    await new Promise((r) => setTimeout(r, 150));
    expect(s.executed()).toEqual([]);
  });

  test("an edited approval arrives with the edited arguments", async () => {
    s = await start({ policy: PEEPAL_POLICY, agent: "support-bot" });
    const call = s.client.callTool({ name: "create_refund", arguments: { order_id: "PC-5003", amount: 2310, reason: "late delivery" } });
    s.store.decideApproval((await waitFor(pending)).id, { approve: true, by: "meera", edit: { amount: 1155, reason: "late delivery, half refund" } });
    expect(JSON.parse(s.text(await call))).toMatchObject({ amount: 1155 });
    expect(s.executed()).toEqual([{ n: 1, tool: "create_refund", args: { order_id: "PC-5003", amount: 1155, reason: "late delivery, half refund" } }]);
    expect(calls()[0]).toMatchObject({ args: { amount: 2310 }, sent_args: { amount: 1155 } });
  });

  test("an edit the policy would deny is refused and nothing arrives", async () => {
    s = await start({ policy: PEEPAL_POLICY, agent: "support-bot" });
    const call = s.client.callTool(refund(900));
    s.store.decideApproval((await waitFor(pending)).id, { approve: true, edit: { amount: 21000 } });
    const r = await call;
    expect(r.isError).toBe(true);
    expect(s.text(r)).toContain("No refund above 20,000 from the bot (reason: rule)");
    expect(s.executed()).toEqual([]);
  });

  test("progress notifications arrive while the call waits, when the client asked for them", async () => {
    s = await start({ policy: PEEPAL_POLICY, agent: "support-bot" });
    const seen: { progress: number; total?: number; message?: string }[] = [];
    const call = s.client.callTool(refund(900), undefined, { onprogress: (p) => seen.push(p) });
    const ap = await waitFor(pending);
    await waitFor(() => seen.length >= 3);
    s.store.decideApproval(ap.id, { approve: true });
    await call;
    expect(seen[0]).toMatchObject({ total: 120, message: `Waiting for a person to approve ${ap.id}` });
  });

  test("the daily budget holds across two runs of the gateway on the same store", async () => {
    s = await start({ policy: PEEPAL_POLICY, agent: "support-bot" });
    for (const amount of [500, 450, 400]) expect((await s.client.callTool(refund(amount))).isError).toBeFalsy();
    const big = s.client.callTool(refund(3500));
    s.store.decideApproval((await waitFor(pending)).id, { approve: true });
    expect((await big).isError).toBeFalsy(); // 4850 used
    expect(s.text(await s.client.callTool(refund(200)))).toContain("reason: budget");

    // a second gateway process, a new run, the same database file
    const transport = new StdioClientTransport({
      command: NODE, cwd: ROOT, stderr: "ignore",
      args: [...TS, join(ROOT, "src/bin.ts"), "--agent", "support-bot", "--policy", PEEPAL_POLICY, "--db", join(s.dir, "checkpost.db"), "--lock", join(s.dir, "none.json"), "--", ...PEEPAL_SERVER],
      env: { ...(process.env as Record<string, string>), PEEPAL_CALL_LOG: join(s.dir, "executed.jsonl") },
    });
    const second = new Client({ name: "second-agent", version: "1.0.0" });
    const kill = hardKill(() => transport.pid);
    try {
      await second.connect(transport, { timeout: 15_000 });
      expect(s.text(await second.callTool(refund(200, "PC-5001")))).toContain('Budget "refunds-per-day" has used 4850 of 5000 per day');
      expect((await second.callTool(refund(150, "PC-5001"))).isError).toBeFalsy();
    } finally {
      await second.close().catch(() => {});
      kill();
    }
    expect(s.executed().map((c) => c.args.amount)).toEqual([500, 450, 400, 3500, 150]);
    expect(s.store.listRuns().length).toBe(2);
  });
});

describe("pinned tool definitions", () => {
  const upstreamTools = async (): Promise<ToolDefinition[]> => {
    const probe = await startStack({ policy: policyFrom(PEEPAL_POLICY, { mode: "shadow" }), agent: "support-bot" });
    try {
      return (await probe.client.listTools()).tools;
    } finally {
      await probe.close();
    }
  };

  test("with a matching lock everything works; a tool whose definition changed is hidden and denied", async () => {
    const tools = await upstreamTools();
    const lock = makeLock(tools);
    lock.tools.create_refund = "0".repeat(64); // as if the server's description of create_refund changed after the review
    delete lock.tools.send_email; // and send_email appeared after the review
    s = await start({ policy: PEEPAL_POLICY, agent: "support-bot", lock });
    const names = (await s.client.listTools()).tools.map((t) => t.name);
    expect(names).toContain("get_order");
    expect(names).not.toContain("create_refund");
    expect(names).not.toContain("send_email");
    expect(s.stderr()).toContain("hidden (changed_since_pin): create_refund, send_email");
    expect(s.stderr()).not.toContain("no lock file");

    for (const call of [refund(100), { name: "send_email", arguments: { to: "ops@peepalcart.example", subject: "hi", body: "hello" } }]) {
      const r = await s.client.callTool(call);
      expect(s.text(r)).toMatch(/The definition of "\w+" changed since it was pinned \(reason: tool_changed\)/);
    }
    expect((await s.client.callTool({ name: "get_order", arguments: { order_id: "PC-5001" } })).isError).toBeFalsy();
    expect(s.executed().map((c) => c.tool)).toEqual(["get_order"]);
  });

  test("after `checkpost pin --accept` the running gateway lets the tool through again, with no restart", async () => {
    const lock = makeLock(await upstreamTools());
    lock.tools.create_refund = "0".repeat(64);
    s = await start({ policy: PEEPAL_POLICY, agent: "support-bot", lock });
    expect(s.text(await s.client.callTool(refund(100)))).toContain("reason: tool_changed");

    const lockPath = join(s.dir, "checkpost.lock.json");
    const said: string[] = [];
    const io = { out: (l: string) => said.push(l), err: (l: string) => said.push(l), env: {} };
    expect(await main(["pin", "--lock", lockPath, "--", ...PEEPAL_SERVER], io)).toBe(1); // it shows the difference and waits
    expect(said.join("\n")).toContain("changed: create_refund");
    expect(s.text(await s.client.callTool(refund(101)))).toContain("reason: tool_changed");
    expect(await main(["pin", "--accept", "--lock", lockPath, "--", ...PEEPAL_SERVER], io)).toBe(0);

    expect((await s.client.callTool(refund(102))).isError).toBeFalsy();
    expect((await s.client.listTools()).tools.map((t) => t.name)).toContain("create_refund");
    expect(s.executed().map((c) => c.args.amount)).toEqual([102]);
  });

  test("no lock file: pinning is off, with a warning on stderr", async () => {
    s = await start({ policy: PEEPAL_POLICY, agent: "support-bot" });
    expect(s.stderr()).toContain("warning: no lock file, so tool definitions are not pinned");
    expect((await s.client.callTool(refund(100))).isError).toBeFalsy();
  });
});

describe("shadow mode", () => {
  test("every call is forwarded and every tool is listed; the log shows what enforce mode would have done", async () => {
    s = await start({ policy: policyFrom(PEEPAL_POLICY, { mode: "shadow" }), agent: "ops-analyst" });
    expect((await s.client.listTools()).tools.length).toBe(9);
    expect(s.stderr()).toContain("SHADOW MODE");
    expect(s.stderr()).toContain("would hide (not_allowed): create_refund");
    const results = [
      await s.client.callTool(refund(25000)),
      await s.client.callTool({ name: "cancel_order", arguments: { order_id: "PC-5006" } }),
      await s.client.callTool({ name: "get_order", arguments: { order_id: "PC-5006" } }),
    ];
    expect(results.every((r) => !r.isError)).toBe(true);
    expect(s.executed().map((c) => c.tool)).toEqual(["create_refund", "cancel_order", "get_order"]);
    expect(s.store.listApprovals()).toEqual([]);
    expect(calls().map((c) => `${c.decision}/${c.reason}/${c.status}`)).toEqual(["deny/not_allowed/forwarded", "deny/not_allowed/forwarded", "allow/effect_default/forwarded"]);
  });
});

describe("fail closed", () => {
  test("an invalid policy: the gateway does not start, and says where the problem is", async () => {
    const policy = policyFrom(PEEPAL_POLICY, { mode: "observe", budgets: [{ name: "b", tool: "refund_everything", field: "amount", max: 1, per: "day" }] });
    await expect(startStack({ policy, agent: "support-bot" })).rejects.toThrow(/is not valid:\n\s+mode: /);
    const crossRef = policyFrom(PEEPAL_POLICY, { budgets: [{ name: "b", tool: "refund_everything", field: "amount", max: 1, per: "day" }] });
    await expect(startStack({ policy: crossRef, agent: "support-bot" })).rejects.toThrow(/budgets\[0\]\.tool: unknown tool "refund_everything"/);
  });

  test("a lock file that cannot be read: the gateway does not start", async () => {
    await expect(startStack({ policy: PEEPAL_POLICY, agent: "support-bot", lock: { not: "a lock" } })).rejects.toThrow(/not a checkpost lock file/);
  });

  test("an agent the policy does not know: it starts, warns, shows no tools and denies everything", async () => {
    s = await start({ policy: PEEPAL_POLICY, agent: "intern-bot" });
    expect(s.stderr()).toContain('warning: agent "intern-bot" is not in the policy');
    expect((await s.client.listTools()).tools).toEqual([]);
    expect(s.text(await s.client.callTool({ name: "get_order", arguments: { order_id: "PC-5001" } }))).toContain("reason: unknown_agent");
    expect(s.executed()).toEqual([]);
  });

  test("the tool server dies: the call in flight gets an error, later calls are not forwarded", async () => {
    const policy = { version: 1, agents: { bot: { tools: ["*"] } }, tools: { ping: { effect: "read" }, die: { effect: "write" } } };
    s = await start({ policy, agent: "bot", server: ECHO_SERVER });
    expect(s.text(await s.client.callTool({ name: "ping", arguments: {} }))).toBe("pong");
    const dying = await s.client.callTool({ name: "die", arguments: {} });
    expect(dying.isError).toBe(true);
    expect(s.text(dying)).toMatch(/checkpost sent "die" to the tool but got no answer .* It may or may not have run\. Do not retry it/);
    await waitFor(() => s.stderr().includes("the tool server closed its side"));
    const after = await s.client.callTool({ name: "ping", arguments: {} });
    expect(after.isError).toBe(true);
    expect(s.text(after)).toBe('checkpost did not run "ping" because the tool server behind it is not running. Nothing was sent to the tool. Do not retry it; tell a person the gateway needs attention.');
    expect(calls().map((c) => `${c.tool}/${c.status}/${c.forwarded}`)).toEqual(["ping/forwarded/true", "die/failed/true", "ping/failed/false"]);
  });

  test("the log cannot be written while the gateway runs: the next call is not forwarded", async () => {
    s = await start({ policy: PEEPAL_POLICY, agent: "support-bot" });
    expect((await s.client.callTool({ name: "get_order", arguments: { order_id: "PC-5001" } })).isError).toBeFalsy();
    // take the audit table away from under the running gateway
    const raw = new DatabaseSync(join(s.dir, "checkpost.db"));
    raw.exec("ALTER TABLE audit RENAME TO audit_gone");
    raw.close();
    const r = await s.client.callTool({ name: "get_order", arguments: { order_id: "PC-5002" } });
    expect(r.isError).toBe(true);
    expect(s.text(r)).toMatch(/checkpost did not run "get_order" because it could not write its log/);
    expect(s.executed().map((c) => c.args.order_id)).toEqual(["PC-5001"]);
  });
});

describe("fail closed: found by the failure drill", () => {
  test("the store file is deleted while the gateway runs: nothing more is forwarded", async () => {
    s = await start({ policy: PEEPAL_POLICY, agent: "support-bot" });
    expect((await s.client.callTool(refund(100))).isError).toBeFalsy();
    for (const suffix of ["", "-wal", "-shm"]) rmSync(join(s.dir, `checkpost.db${suffix}`), { force: true });
    const r = await s.client.callTool(refund(120));
    expect(r.isError).toBe(true);
    expect(s.text(r)).toMatch(/checkpost did not run "create_refund" because it could not write its log \(the store file .* is gone\)/);
    expect((await s.client.callTool(refund(900))).isError).toBe(true); // a call that would be held is refused the same way
    expect(s.executed().map((c) => c.args.amount)).toEqual([100]);
  });

  test("the policy file is broken, then tightened, while the gateway runs: nothing more is forwarded until it is the loaded policy again", async () => {
    const original = readFileSync(PEEPAL_POLICY, "utf8");
    s = await start({ policy: policyFrom(PEEPAL_POLICY), agent: "support-bot" });
    const policyPath = join(s.dir, "policy.yaml");
    const loaded = readFileSync(policyPath, "utf8");
    expect((await s.client.callTool(refund(100))).isError).toBeFalsy();

    writeFileSync(policyPath, "version: 1\nagents: [not a policy\n");
    const broken = await s.client.callTool(refund(110));
    expect(s.text(broken)).toMatch(/did not run "create_refund" because the policy file is no longer valid/);

    writeFileSync(policyPath, original.replace("value: 500 }\n        then: allow", "value: 500 }\n        then: deny"));
    const tightened = await s.client.callTool(refund(120));
    expect(s.text(tightened)).toMatch(/the policy file changed since this gateway started, and it has to be restarted/);

    writeFileSync(policyPath, `# only a comment is new\n${loaded}`);
    expect((await s.client.callTool(refund(130))).isError).toBeFalsy();
    expect(s.executed().map((c) => c.args.amount)).toEqual([100, 130]);
    expect(s.store.listAudit().filter((e) => e.kind === "policy_changed").length).toBe(2);
  });
});

describe("the audit log of a real run", () => {
  test("the chain verifies, and the run can be replayed in order", async () => {
    s = await start({ policy: PEEPAL_POLICY, agent: "support-bot" });
    await s.client.callTool({ name: "get_order", arguments: { order_id: "PC-5001" } });
    await s.client.callTool(refund(25000));
    const held = s.client.callTool(refund(900));
    s.store.decideApproval((await waitFor(pending)).id, { approve: true, by: "meera" });
    await held;
    const runId = s.store.listRuns()[0]!.id;
    expect(s.store.listAudit(runId).map((e) => e.kind)).toEqual([
      "run_started", "tools_listed",
      "call_decided", "call_forwarded", "call_finished",
      "call_decided",
      "call_decided", "approval_requested", "approval_approved", "call_forwarded", "call_finished",
    ]);
    expect(s.store.verifyChain()).toMatchObject({ ok: true, entries: 11 });
  });
});

describe("no process is left behind", () => {
  const echoPolicy = { version: 1, agents: { bot: { tools: ["*"] } }, tools: { ping: { effect: "read" } } };
  const running = (pid: number) => {
    try {
      process.kill(pid, 0); // signal 0 only asks whether the process exists
      return true;
    } catch {
      return false;
    }
  };

  test("when the agent's client goes away, checkpost stops the tool server and exits", async () => {
    const dir = mkdtempSync(join(tmpdir(), "checkpost-pid-"));
    const pidFile = join(dir, "echo.pid");
    const stack = await startStack({ policy: echoPolicy, agent: "bot", server: ECHO_SERVER, env: { ECHO_PID_FILE: pidFile } });
    const pid = Number(readFileSync(pidFile, "utf8"));
    expect(running(pid)).toBe(true);
    const runId = stack.store.listRuns()[0]!.id;
    const db = new Store(join(stack.dir, "checkpost.db"));
    await stack.client.close();
    await waitFor(() => !running(pid));
    expect(db.getRun(runId)!.ended_at).not.toBeNull(); // the run was closed in the log on the way out
    db.close();
    await stack.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test("a gateway that fails to start after the tool server is up stops the tool server", async () => {
    const dir = mkdtempSync(join(tmpdir(), "checkpost-pid-"));
    const pidFile = join(dir, "echo.pid");
    const store = new Store(":memory:");
    store.close(); // startRun will throw
    const policy = (await import("./policies.ts")).policy({ agents: echoPolicy.agents, tools: echoPolicy.tools });
    const [command, ...args] = ECHO_SERVER;
    const kill = hardKill(() => (existsSync(pidFile) ? Number(readFileSync(pidFile, "utf8")) : null));
    try {
      await expect(startProxy({ policy, agent: "bot", store, upstream: { command: command!, args, env: { ECHO_PID_FILE: pidFile } } })).rejects.toThrow();
      const pid = Number(readFileSync(pidFile, "utf8"));
      await waitFor(() => !running(pid));
    } finally {
      kill();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
