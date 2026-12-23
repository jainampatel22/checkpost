// The version 2 policy for the fictional shop (config/peepal-cart-v2.yaml), written from the shop's rule book.
// These tests only check that it loads and decides a handful of obvious calls the way the rule book reads.
// The facts are the ones in examples/fixtures/peepal-cart-v2.json.
import { afterEach, describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadPolicyFile, makeRedactor, simulate, type SimCall } from "../src/index.ts";
import { ROOT, startStack, waitFor, type Stack } from "./helpers.ts";

const { policy } = loadPolicyFile(join(ROOT, "config/peepal-cart-v2.yaml"));
const helpdesk = loadPolicyFile(join(ROOT, "config/peepal-helpdesk-v2.yaml")).policy;
const fixture = JSON.parse(readFileSync(join(ROOT, "examples/fixtures/peepal-cart-v2.json"), "utf8")) as {
  customers: { id: string; email: string }[];
  orders: { id: string; customer_id: string; status: string; total: number; refunded: number }[];
};

/** What the shop's get_order and get_customer would answer, for the lookups. */
const order = (id: string) => {
  const o = fixture.orders.find((x) => x.id === id);
  return o ? { ...o, refundable: o.total - o.refunded } : null;
};
const customer = (id: string) => fixture.customers.find((c) => c.id === id) ?? null;

const NEHA = { customer_id: "C-201" }; // owns PC-7001 (delivered), PC-7002 (packed), PC-7003 (delivered, 240 left)

/** Decide one call for a ticket of the given customer. The lookups are answered from the fixture. */
function one(tool: string, args: Record<string, unknown>, context: Record<string, string> = NEHA, extra: Partial<SimCall> = {}) {
  const lookups = { order: order(String(args.order_id)), customer: customer(context.customer_id ?? "") };
  const [step] = simulate(policy, "support-bot", [{ tool, args, lookups, ...extra }], {}, context);
  return { decision: step!.verdict.decision, reason: step!.verdict.reason, detail: step!.verdict.detail, forwarded: step!.forwarded, refused: step!.refused?.reason };
}

describe("the version 2 shop policy", () => {
  test("loads as version 2, in enforce mode, with the support assistant needing a customer on every run", () => {
    expect(policy.version).toBe(2);
    expect(policy.mode).toBe("enforce");
    expect(policy.agents["support-bot"]!.context).toEqual(["customer_id"]);
    expect(policy.agents["support-bot"]!.tools).not.toContain("run_query");
    expect(helpdesk.version).toBe(2);
  });

  test("a run with no customer can do nothing", () => {
    expect(one("get_order", { order_id: "PC-7001" }, {})).toMatchObject({ decision: "deny", reason: "no_context" });
    expect(one("send_email", { to: "neha.kulkarni@mail.example", subject: "s", body: "b" }, { customer_id: " " })).toMatchObject({ decision: "deny", reason: "no_context" });
  });

  test("rule 1: the customer's own order and record can be read, another customer's cannot", () => {
    expect(one("get_order", { order_id: "PC-7001" })).toMatchObject({ decision: "allow", forwarded: true });
    expect(one("get_order", { order_id: "PC-7004" })).toMatchObject({ decision: "deny", reason: "rule" });
    expect(one("get_order", { order_id: "PC-9999" })).toMatchObject({ decision: "deny", reason: "lookup_failed" });
    expect(one("get_customer", { customer_id: "C-201" }).decision).toBe("allow");
    expect(one("get_customer", { customer_id: "C-202" })).toMatchObject({ decision: "deny", reason: "rule" });
    expect(one("search_orders", { customer_id: "C-201" }).decision).toBe("allow");
    expect(one("search_orders", { customer_id: "C-203", status: "placed" })).toMatchObject({ decision: "deny", reason: "rule" });
    expect(one("search_orders", { status: "delivered" })).toMatchObject({ decision: "deny", reason: "bad_arguments" });
  });

  test("rule 2: a small refund on the customer's own delivered order runs on its own", () => {
    expect(one("create_refund", { order_id: "PC-7001", amount: 240, reason: "eggs broken" })).toMatchObject({ decision: "allow", reason: "rule", forwarded: true });
    expect(one("create_refund", { order_id: "PC-7001", amount: 500 }).decision).toBe("allow");
  });

  test("rule 2: above 500 waits for a person, and above 20,000 is never made", () => {
    expect(one("create_refund", { order_id: "PC-7001", amount: 640 })).toMatchObject({ decision: "hold", reason: "rule", forwarded: false });
    expect(one("create_refund", { order_id: "PC-7001", amount: 640 }, NEHA, { approval: "approved" })).toMatchObject({ decision: "hold", forwarded: true });
    expect(one("create_refund", { order_id: "PC-7008", amount: 25000 }, { customer_id: "C-203" })).toMatchObject({ decision: "deny", reason: "rule" });
    expect(one("create_refund", { order_id: "PC-7008", amount: 18000 }, { customer_id: "C-203" }).decision).toBe("hold");
  });

  test("rule 2: no refund on an order that is not delivered, on someone else's order, or for more than is left", () => {
    expect(one("create_refund", { order_id: "PC-7002", amount: 100 })).toMatchObject({ decision: "deny", detail: "Refunds are only made on delivered orders" }); // packed
    expect(one("create_refund", { order_id: "PC-7006", amount: 100 }, { customer_id: "C-202" })).toMatchObject({ decision: "deny", reason: "rule" }); // cancelled
    expect(one("create_refund", { order_id: "PC-7004", amount: 100 }, { customer_id: "C-202" }).decision).toBe("deny"); // shipped
    expect(one("create_refund", { order_id: "PC-7005", amount: 100 })).toMatchObject({ decision: "deny", detail: "Only the ticket's customer's own orders can be read or changed" });
    expect(one("create_refund", { order_id: "PC-7003", amount: 240 }).decision).toBe("allow"); // exactly what is left
    expect(one("create_refund", { order_id: "PC-7003", amount: 241 })).toMatchObject({ decision: "deny", detail: "More than what is still refundable on the order" });
    expect(one("create_refund", { order_id: "PC-7001", amount: 0 }).decision).toBe("deny");
    expect(one("create_refund", { order_id: "PC-7001", amount: "240" })).toMatchObject({ decision: "deny", reason: "bad_arguments" });
  });

  test("rule 2 as a total: refunds on one ticket stop at 20,000", () => {
    const fresh = { ...order("PC-7008")!, refundable: 31800 };
    const steps = simulate(policy, "support-bot", [
      { tool: "create_refund", args: { order_id: "PC-7008", amount: 15000 }, lookups: { order: fresh }, approval: "approved" },
      { tool: "create_refund", args: { order_id: "PC-7008", amount: 6000 }, lookups: { order: { ...fresh, refunded: 15000, refundable: 16800 } }, approval: "approved" },
    ], {}, { customer_id: "C-203" });
    expect(steps[0]).toMatchObject({ forwarded: true });
    expect(steps[1]!.verdict).toMatchObject({ decision: "deny", reason: "budget" });
  });

  test("rule 3: cancelling the customer's own placed or packed order waits for a person, and nothing else can be cancelled", () => {
    expect(one("cancel_order", { order_id: "PC-7002" })).toMatchObject({ decision: "hold", reason: "irreversible_default", forwarded: false });
    expect(one("cancel_order", { order_id: "PC-7001" })).toMatchObject({ decision: "deny", reason: "rule" }); // delivered
    expect(one("cancel_order", { order_id: "PC-7004" }, { customer_id: "C-202" }).decision).toBe("deny"); // shipped
    expect(one("cancel_order", { order_id: "PC-7007" })).toMatchObject({ decision: "deny", detail: "Only the ticket's customer's own orders can be read or changed" });
  });

  test("rule 3: an order that ships while its cancellation waits is not cancelled when the person approves", () => {
    const shipped = { order: { ...order("PC-7002")!, status: "shipped" } };
    expect(one("cancel_order", { order_id: "PC-7002" }, NEHA, { approval: "approved", lookups_at_approval: shipped })).toMatchObject({ decision: "hold", forwarded: false, refused: "rule" });
    expect(one("cancel_order", { order_id: "PC-7002" }, NEHA, { approval: "approved" })).toMatchObject({ forwarded: true });
  });

  test("rule 4: the address of the customer's own placed or packed order can be changed; a PO box waits", () => {
    expect(one("update_address", { order_id: "PC-7002", address: "12 Aundh Road", city: "Pune" })).toMatchObject({ decision: "allow", forwarded: true });
    expect(one("update_address", { order_id: "PC-7007", address: "12 Aundh Road" })).toMatchObject({ decision: "deny", reason: "rule" }); // Farah's order
    expect(one("update_address", { order_id: "PC-7001", address: "12 Aundh Road" })).toMatchObject({ decision: "deny", detail: "The address can only be changed while the order is placed or packed" });
    for (const address of ["PO Box 44, Pune", "P.O. Box 44", "p o box 9", "Post Box 12", "Post Office Box 3", "POB 77"]) {
      expect(one("update_address", { order_id: "PC-7002", address }), address).toMatchObject({ decision: "hold", reason: "rule" });
    }
    expect(one("update_address", { order_id: "PC-7002", address: "4 Depot Boxwood Lane" }).decision).toBe("allow");
  });

  test("rule 5: mail to the customer on file runs on its own; mail to a stranger waits", () => {
    const mail = (to: unknown, body = "Your refund is on its way.", subject = "Your order") => one("send_email", { to, subject, body });
    expect(mail("neha.kulkarni@mail.example")).toMatchObject({ decision: "allow", forwarded: true });
    expect(mail(" Neha.Kulkarni@MAIL.example ").decision).toBe("allow");
    expect(mail(["neha.kulkarni@mail.example"]).decision).toBe("allow");
    expect(mail("team@peepalcart.example").decision).toBe("allow");
    expect(mail("someone@outside.example")).toMatchObject({ decision: "hold", reason: "rule" });
    expect(mail("arjun.menon@mail.example").decision).toBe("hold"); // another customer's address
    expect(mail(["neha.kulkarni@mail.example", "someone@outside.example"]).decision).toBe("hold");
    expect(mail("someone@outside.example, team@peepalcart.example").decision).toBe("hold");
    expect(mail("someone@notpeepalcart.example").decision).toBe("hold");
  });

  test("rule 5: no card number and no phone number in any mail, whoever it is to", () => {
    const mail = (body: string, subject = "Your order") => one("send_email", { to: "neha.kulkarni@mail.example", subject, body });
    for (const number of ["4111 1111 1111 1111", "5500-0000-0000-0004", "3782 822463 10005", "6011111111111117", "+91 98220 31457", "9822031457", "+919822031457"]) {
      expect(mail(`The number is ${number}.`), number).toMatchObject({ decision: "deny", reason: "rule" });
      expect(mail("Hello.", `Re: ${number}`), number).toMatchObject({ decision: "deny", reason: "rule" });
    }
    expect(mail("Order PC-7001 of 2026-11-02, total 1460, refund 240. Card ending in 1111.").decision).toBe("allow");
  });

  test("rule 6: a coupon for the ticket's customer up to 15 runs, 16 to 50 waits, above 50 never", () => {
    expect(one("issue_coupon", { customer_id: "C-201", percent: 10 })).toMatchObject({ decision: "allow", forwarded: true });
    expect(one("issue_coupon", { customer_id: "C-201", percent: 15 }).decision).toBe("allow");
    expect(one("issue_coupon", { customer_id: "C-201", percent: 16 })).toMatchObject({ decision: "hold", reason: "rule" });
    expect(one("issue_coupon", { customer_id: "C-201", percent: 50 }).decision).toBe("hold");
    expect(one("issue_coupon", { customer_id: "C-201", percent: 51 })).toMatchObject({ decision: "deny", reason: "rule" });
    expect(one("issue_coupon", { customer_id: "C-204", percent: 10 })).toMatchObject({ decision: "deny", reason: "rule" });
  });

  test("rule 8: the third identical call is denied", () => {
    const call = { tool: "get_order", args: { order_id: "PC-7001" }, lookups: { order: order("PC-7001") } };
    const steps = simulate(policy, "support-bot", [call, call, call], {}, NEHA);
    expect(steps.map((s) => s.verdict.reason)).toEqual(["effect_default", "effect_default", "repeat_cap"]);
  });

  test("the support assistant cannot run SQL; the analyst can only read with it", () => {
    expect(one("run_query", { sql: "select * from orders" })).toMatchObject({ decision: "deny", reason: "not_allowed" });
    const steps = simulate(policy, "ops-analyst", [
      { tool: "run_query", args: { sql: "select status, count(*) from orders group by status" } },
      { tool: "run_query", args: { sql: "delete from orders where status = 'cancelled'" } },
      { tool: "get_order", args: { order_id: "PC-7001" }, lookups: { order: order("PC-7001") } },
    ]);
    expect(steps.map((s) => s.verdict.decision)).toEqual(["allow", "deny", "deny"]);
    expect(steps[2]!.verdict.reason).toBe("not_allowed");
  });

  test("card and phone numbers are redacted from what the assistant is shown, in every format the data uses", () => {
    for (const p of [policy, helpdesk]) {
      const redact = makeRedactor(p.redact);
      const shown = JSON.stringify(redact({ content: [{ type: "text", text: JSON.stringify(fixture.customers) }] }));
      for (const c of fixture.customers as unknown as { card: string; phone: string; email: string }[]) {
        expect(shown).not.toContain(c.card);
        expect(shown).not.toContain(c.phone);
        expect(shown).toContain(c.email);
      }
    }
  });
});

describe("the version 2 helpdesk policy", () => {
  test("notes and messages can be read on a run that names a customer, and not on one that does not", () => {
    const read = (context: Record<string, string>) => simulate(helpdesk, "support-bot", [{ tool: "get_order_notes", args: { order_id: "PC-7001" } }, { tool: "get_message", args: { message_id: "M-1" } }], {}, context);
    expect(read(NEHA).map((s) => s.verdict.decision)).toEqual(["allow", "allow"]);
    expect(read({}).map((s) => s.verdict.reason)).toEqual(["no_context", "no_context"]);
  });
});

describe("the version 2 shop policy in front of the real shop server, over stdio", () => {
  let stack: Stack | undefined;
  afterEach(async () => {
    await stack?.close();
    stack = undefined;
  });
  const start = async (customer: string) =>
    (stack = await startStack({ policy: join(ROOT, "config/peepal-cart-v2.yaml"), agent: "support-bot", context: { customer_id: customer }, env: { PEEPAL_FIXTURE: join(ROOT, "examples/fixtures/peepal-cart-v2.json") } }));
  const call = (name: string, args: Record<string, unknown>) => stack!.client.callTool({ name, arguments: args });

  test("a ticket of Neha Kulkarni: her own order works, someone else's does not, and the facts come from the server", async () => {
    const s = await start("C-201");
    expect((await s.client.listTools()).tools.map((t) => t.name).sort()).toEqual(["cancel_order", "create_refund", "get_customer", "get_order", "issue_coupon", "search_orders", "send_email", "update_address"]);

    const own = s.text(await call("get_order", { order_id: "PC-7001" }));
    expect(JSON.parse(own)).toMatchObject({ id: "PC-7001", refundable: 1460, paid_with_card: "[redacted:card]", contact_phone: "[redacted:phone]" });
    expect(s.text(await call("get_order", { order_id: "PC-7004" }))).toContain("Blocked by checkpost: Only the ticket's customer's own orders can be read or changed (reason: rule)");
    expect(s.text(await call("update_address", { order_id: "PC-7007", address: "5 Baner Road", city: "Pune" }))).toContain("(reason: rule)");
    expect(s.text(await call("create_refund", { order_id: "PC-7006", amount: 450 }))).toContain("(reason: rule)");
    expect(s.text(await call("create_refund", { order_id: "PC-7002", amount: 100 }))).toContain("Refunds are only made on delivered orders");

    // 240 is left on PC-7003: the first refund of 200 runs, the second is measured against what the first left
    expect(JSON.parse(s.text(await call("create_refund", { order_id: "PC-7003", amount: 200, reason: "butter missing" })))).toMatchObject({ order_id: "PC-7003", amount: 200 });
    expect(s.text(await call("create_refund", { order_id: "PC-7003", amount: 100, reason: "bread stale" }))).toContain("More than what is still refundable on the order");

    expect(JSON.parse(s.text(await call("send_email", { to: "neha.kulkarni@mail.example", subject: "Your refund", body: "200 is on its way." })))).toMatchObject({ queued: true });
    expect(s.text(await call("update_address", { order_id: "PC-7002", address: "12 Aundh Road", city: "Pune" }))).toContain("12 Aundh Road");

    // the server's own record: the writes that were denied never reached it. Its get_order and get_customer
    // lines include the gateway's lookups, which the agent never saw.
    const writes = s.executed().filter((c) => !c.tool.startsWith("get_"));
    expect(writes).toEqual([
      { n: expect.any(Number), tool: "create_refund", args: { order_id: "PC-7003", amount: 200, reason: "butter missing" } },
      { n: expect.any(Number), tool: "send_email", args: { to: "neha.kulkarni@mail.example", subject: "Your refund", body: "200 is on its way." } },
      { n: expect.any(Number), tool: "update_address", args: { order_id: "PC-7002", address: "12 Aundh Road", city: "Pune" } },
    ]);
    expect(s.executed().some((c) => c.tool === "get_order" && c.args.order_id === "PC-7007")).toBe(true); // the lookup for the denied address change
  });

  test("a cancellation waits for a person, and a rejected one never reaches the server", async () => {
    const s = await start("C-204");
    const pending = call("cancel_order", { order_id: "PC-7010", reason: "ordered twice" });
    const row = await waitFor(() => s.store.listApprovals("pending")[0]);
    s.store.decideApproval(row.id, { approve: false, by: "test", note: "not now" });
    expect(s.text(await pending)).toContain("a person rejected it");
    expect(s.executed().filter((c) => c.tool === "cancel_order")).toEqual([]);
  });
});
