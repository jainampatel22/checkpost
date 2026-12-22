// The "customer config" story: everything that differs per customer lives in one YAML file. The same code and the
// same tool server run under two policies and behave differently.
import { afterEach, describe, expect, test } from "vitest";
import { join } from "node:path";
import { loadPolicyFile, simulate, type SimCall } from "../src/index.ts";
import { PEEPAL_POLICY, ROOT, startStack, waitFor, type Stack } from "./helpers.ts";

const NEEM_POLICY = join(ROOT, "config/neem-pharmacy.yaml");
const peepal = loadPolicyFile(PEEPAL_POLICY).policy;
const neem = loadPolicyFile(NEEM_POLICY).policy;

const calls: SimCall[] = [
  { tool: "create_refund", args: { order_id: "PC-5002", amount: 300 } },
  { tool: "create_refund", args: { order_id: "PC-5005", amount: 4000 } },
  { tool: "send_email", args: { to: "asha.verma@mail.example", subject: "Your order", body: "It is on its way." } },
  { tool: "run_query", args: { sql: "select count(*) from orders" } },
  { tool: "get_order", args: { order_id: "PC-5001" } },
  { tool: "get_order", args: { order_id: "PC-5001" } },
];
const verdicts = (policy: typeof peepal, agent: string) => simulate(policy, agent, calls).map((s) => `${s.verdict.decision}/${s.verdict.reason}`);

describe("two customers, one engine", () => {
  test("the same calls get different answers under each customer's policy", () => {
    expect(verdicts(peepal, "support-bot")).toEqual(["allow/rule", "hold/irreversible_default", "hold/rule", "deny/not_allowed", "allow/effect_default", "allow/effect_default"]);
    expect(verdicts(neem, "care-desk")).toEqual(["hold/irreversible_default", "deny/rule", "deny/rule", "deny/unknown_tool", "allow/effect_default", "deny/repeat_cap"]);
  });

  test("agents are per customer: one customer's agent is unknown to the other", () => {
    expect(verdicts(neem, "support-bot")[0]).toBe("deny/unknown_agent");
    expect(verdicts(peepal, "care-desk")[0]).toBe("deny/unknown_agent");
  });
});

describe("the second customer over real stdio, with no code change", () => {
  let s: Stack | undefined;
  afterEach(async () => {
    await s?.close();
    s = undefined;
  });

  test("Neem Pharmacy: every refund waits for a person, no SQL tool exists, mail stays inside, more is redacted", async () => {
    s = await startStack({ policy: NEEM_POLICY, agent: "care-desk" });
    expect((await s.client.listTools()).tools.map((t) => t.name)).toEqual(["get_order", "get_customer", "create_refund", "update_address", "send_email"]);
    expect(s.stderr()).toContain("hidden (not_in_policy): cancel_order, issue_coupon, run_query");

    const customer = await s.client.callTool({ name: "get_customer", arguments: { customer_id: "C-101" } });
    expect(JSON.parse(s.text(customer))).toMatchObject({ name: "Asha Verma", email: "[redacted:email]", phone: "[redacted:phone]", card: "[redacted:card]" });

    const outside = await s.client.callTool({ name: "send_email", arguments: { to: "asha.verma@mail.example", subject: "Hello", body: "Hi" } });
    expect(s.text(outside)).toContain("The bot never mails outside the company (reason: rule)");

    const small = s.client.callTool({ name: "create_refund", arguments: { order_id: "PC-5002", amount: 300 } });
    const ap = await waitFor(() => s!.store.listApprovals("pending")[0]);
    expect(new Date(ap.expires_at).getTime() - new Date(ap.created_at).getTime()).toBe(300_000); // this customer's approval window
    s.store.decideApproval(ap.id, { approve: true, by: "pharmacist" });
    expect((await small).isError).toBeFalsy();

    expect(s.executed().map((c) => c.tool)).toEqual(["get_customer", "create_refund"]);
  });
});
