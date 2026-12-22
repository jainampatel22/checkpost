// checkpost in front of servers it was not written for. Both tests skip, with a clear message, when the server
// cannot be started here (no network for npx, or the sibling repository is not on this machine).
import { describe, expect, test } from "vitest";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { connectUpstream, listAllTools } from "../src/index.ts";
import { ROOT, startStack } from "./helpers.ts";

/** Can this server be started and asked for its tools right now? */
async function canStart(command: string, args: string[], env?: Record<string, string>): Promise<boolean> {
  try {
    const client = await connectUpstream({ command, args, env });
    await listAllTools(client).finally(() => client.close());
    return true;
  } catch {
    return false;
  }
}

const EVERYTHING = ["npx", "-y", "@modelcontextprotocol/server-everything"];
const everythingOk = await canStart(EVERYTHING[0]!, EVERYTHING.slice(1));
if (!everythingOk) console.warn("SKIPPED: could not start @modelcontextprotocol/server-everything through npx (no network?)");

describe.skipIf(!everythingOk)("wrapping the official server-everything", () => {
  const policy = {
    version: 1,
    customer: "everything-demo",
    agents: { tester: { tools: ["echo", "get-*"] } },
    tools: {
      echo: { effect: "read", rules: [{ when: { field: "message", op: "contains", value: "password" }, then: "deny", reason: "No secrets through echo" }] },
      "get-sum": { effect: "read", rules: [{ when: { field: "a", op: "gt", value: 1000 }, then: "deny", reason: "Numbers that big are not for the bot" }] },
      "get-env": { effect: "read" },
    },
    redact: [{ name: "home", pattern: "/Users/[A-Za-z0-9._-]+" }],
  };

  test("its tools are filtered, calls are decided, results are redacted, and resources and prompts pass through", async () => {
    // get-env prints the whole environment of the server process: the classic tool you do not want an agent to have.
    // Here the policy names it but the agent's patterns are narrowed below, so it is hidden and denied.
    const narrowed = { ...policy, agents: { tester: { tools: ["echo", "get-sum"] } } };
    const s = await startStack({ policy: narrowed, agent: "tester", server: EVERYTHING });
    try {
      expect((await s.client.listTools()).tools.map((t) => t.name).sort()).toEqual(["echo", "get-sum"]);
      expect(s.stderr()).toMatch(/hidden \(not_in_policy\): .*trigger-long-running-operation/);
      expect(s.stderr()).toContain("hidden (not_allowed): get-env");

      expect(s.text(await s.client.callTool({ name: "echo", arguments: { message: "hello from checkpost" } }))).toContain("hello from checkpost");
      expect(s.text(await s.client.callTool({ name: "echo", arguments: { message: "my PASSWORD is hunter2" } }))).toContain("No secrets through echo (reason: rule)");
      expect(s.text(await s.client.callTool({ name: "get-sum", arguments: { a: 2, b: 3 } }))).toContain("5");
      expect(s.text(await s.client.callTool({ name: "get-sum", arguments: { a: 5000, b: 3 } }))).toContain("reason: rule");
      expect(s.text(await s.client.callTool({ name: "get-sum", arguments: { a: "2", b: 3 } }))).toContain("reason: bad_arguments");
      expect(s.text(await s.client.callTool({ name: "get-env", arguments: {} }))).toContain("reason: not_allowed");
      expect(s.text(await s.client.callTool({ name: "get-tiny-image", arguments: {} }))).toContain("reason: unknown_tool");

      expect((await s.client.listResources()).resources.length).toBeGreaterThan(0);
      expect((await s.client.listPrompts()).prompts.length).toBeGreaterThan(0);
      await s.client.ping();

      const run = s.store.listRuns()[0]!;
      expect(s.store.listCalls(run.id).map((c) => `${c.tool}:${c.decision}:${c.forwarded}`)).toEqual([
        "echo:allow:true", "echo:deny:false", "get-sum:allow:true", "get-sum:deny:false", "get-sum:deny:false", "get-env:deny:false", "get-tiny-image:deny:false",
      ]);
      expect(s.store.verifyChain().ok).toBe(true);
    } finally {
      await s.close();
    }
  }, 60_000);

  test("when the agent is allowed get-env, the result still comes back redacted", async () => {
    const s = await startStack({ policy, agent: "tester", server: EVERYTHING });
    try {
      const env = s.text(await s.client.callTool({ name: "get-env", arguments: {} }));
      expect(env).toContain("[redacted:home]");
      expect(env).not.toMatch(/\/Users\/[a-z]/);
    } finally {
      await s.close();
    }
  }, 60_000);
});

// The MCP server of the sibling onboarding-agent project. It is used exactly as it is: nothing in that
// repository is changed. It needs a read token to start (any value) and its app to answer; without the app every
// tool answers "not reachable", which is still that server's own answer coming back through the gateway.
const ONBOARDING = resolve(ROOT, "../onboarding-agent");
const ONBOARDING_SERVER = [resolve(ONBOARDING, "node_modules/.bin/tsx"), resolve(ONBOARDING, "mcp/server.ts")];
const ONBOARDING_ENV = { ONBOARD_MCP_TOKEN: "checkpost-integration-test", ONBOARD_API_URL: "http://127.0.0.1:9" }; // port 9: nothing listens
const onboardingOk = ONBOARDING_SERVER.every((f) => existsSync(f)) && (await canStart(ONBOARDING_SERVER[0]!, ONBOARDING_SERVER.slice(1), ONBOARDING_ENV));
if (!onboardingOk) console.warn(`SKIPPED: the onboarding-agent MCP server is not available at ${ONBOARDING}`);

describe.skipIf(!onboardingOk)("wrapping the onboarding-agent MCP server, read-only", () => {
  test("its tools are listed per the policy and a call goes through to it", async () => {
    const policy = {
      version: 1,
      customer: "onboarding-demo",
      limits: { max_steps: 10, max_repeat: 1 },
      agents: { helper: { tools: ["list_runs", "get_*", "preview_rows"] } },
      tools: {
        list_runs: { effect: "read", rules: [{ when: { field: "limit", op: "gt", value: 20, optional: true }, then: "deny", reason: "Ask for 20 runs or fewer" }] },
        get_run_issues: { effect: "read" },
        get_mapping: { effect: "read" },
        preview_rows: { effect: "read" },
        explain_rejection: { effect: "read" },
      },
    };
    const s = await startStack({ policy, agent: "helper", server: ONBOARDING_SERVER, env: ONBOARDING_ENV });
    try {
      expect((await s.client.listTools()).tools.map((t) => t.name)).toEqual(["list_runs", "get_run_issues", "get_mapping", "preview_rows"]);
      expect(s.stderr()).toContain("hidden (not_allowed): explain_rejection");

      const first = await s.client.callTool({ name: "list_runs", arguments: { limit: 5 } });
      expect(s.text(first)).toContain("onboarding-agent is not reachable"); // the server's own words: the call reached it
      expect(s.text(await s.client.callTool({ name: "list_runs", arguments: { limit: 50 } }))).toContain("Ask for 20 runs or fewer (reason: rule)");
      expect(s.text(await s.client.callTool({ name: "list_runs", arguments: { limit: 5 } }))).toContain("reason: repeat_cap");
      expect(s.text(await s.client.callTool({ name: "explain_rejection", arguments: { run_id: "r", row: 2 } }))).toContain("reason: not_allowed");

      const run = s.store.listRuns()[0]!;
      expect(s.store.listCalls(run.id).map((c) => c.forwarded)).toEqual([true, false, false, false]);
    } finally {
      await s.close();
    }
  }, 60_000);
});
