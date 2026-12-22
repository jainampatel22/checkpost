// Small policies for the unit tests.
import { parsePolicy, type Policy } from "../src/index.ts";

/** Validate a policy object the same way the loader does, or fail the test. */
export function policy(input: Record<string, unknown>): Policy {
  const r = parsePolicy({ version: 1, ...input });
  if (!r.ok) throw new Error(`test policy is not valid: ${JSON.stringify(r.errors)}`);
  return r.policy;
}

/** A shop with a bit of everything: reads, a write with a hold rule, refunds with rules and a daily budget. */
export function shop(extra: Record<string, unknown> = {}): Policy {
  return policy({
    customer: "test-shop",
    agents: { bot: { tools: ["get_*", "create_refund", "send_email", "cancel_order"] }, reader: { tools: ["get_*"] } },
    tools: {
      get_order: { effect: "read" },
      cancel_order: { effect: "irreversible" },
      create_refund: {
        effect: "irreversible",
        cost: 0.02,
        rules: [
          { when: { field: "amount", op: "lte", value: 500 }, then: "allow", reason: "Small refunds run on their own" },
          { when: { field: "amount", op: "gt", value: 20000 }, then: "deny", reason: "No refund above 20,000 from the bot" },
        ],
      },
      send_email: {
        effect: "write",
        rules: [{ when: { field: "to", op: "not_ends_with", value: "@peepalcart.example" }, then: "hold", reason: "Mail leaving the company needs a person" }],
      },
      delete_everything: { effect: "irreversible" },
    },
    budgets: [{ name: "refunds-per-day", tool: "create_refund", field: "amount", max: 5000, per: "day" }],
    ...extra,
  });
}
