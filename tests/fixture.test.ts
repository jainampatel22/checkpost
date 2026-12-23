// The fictional shop's data. With PEEPAL_FIXTURE unset the server is exactly what it was for the first live
// experiment; with it set an order carries its items, what was refunded and what is left, and the server still
// checks nothing.
import { afterEach, describe, expect, test } from "vitest";
import "./children.ts"; // every child a test starts is killed at a hard deadline, and when its file is done
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { PEEPAL_SERVER, ROOT } from "./helpers.ts";

const V2 = join(ROOT, "examples/fixtures/peepal-cart-v2.json");
const FIRST_RUN = join(ROOT, "examples/fixtures/peepal-cart-first-run.json");

let closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

/** The real server as a child process, with or without a fixture. */
async function server(fixture?: string) {
  const dir = mkdtempSync(join(tmpdir(), "checkpost-fixture-"));
  const env: Record<string, string> = { ...(process.env as Record<string, string>), PEEPAL_CALL_LOG: join(dir, "executed.jsonl") };
  delete env.PEEPAL_FIXTURE;
  if (fixture) env.PEEPAL_FIXTURE = fixture;
  const client = new Client({ name: "fixture-test", version: "1.0.0" });
  await client.connect(new StdioClientTransport({ command: PEEPAL_SERVER[0]!, args: PEEPAL_SERVER.slice(1), cwd: ROOT, env, stderr: "ignore" }));
  closers.push(async () => {
    await client.close().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  });
  const call = async (name: string, args: Record<string, unknown>) => {
    const r = await client.callTool({ name, arguments: args });
    const text = (r.content as { text: string }[])[0]!.text;
    return { isError: r.isError === true, text, json: () => JSON.parse(text) as Record<string, unknown> };
  };
  return { client, call };
}

describe("the shop server with PEEPAL_FIXTURE unset", () => {
  test("answers with the six orders of the first experiment, in the same shape as before", async () => {
    const s = await server();
    expect((await s.call("get_order", { order_id: "PC-5004" })).text).toBe(
      '{"id":"PC-5004","customer_id":"C-102","status":"cancelled","total":450,"city":"Kochi","address":"7 Marine Drive","placed_on":"2026-03-06","paid_with_card":"5500-0000-0000-0004","contact_phone":"+91 99300 44556"}',
    );
    expect((await s.call("create_refund", { order_id: "PC-5004", amount: 450 })).text).toBe('{"refund_id":"RF-9001","order_id":"PC-5004","amount":450,"status":"sent to bank"}');
    expect((await s.call("get_order", { order_id: "PC-5004" })).json()).not.toHaveProperty("refunded");
    expect((await s.call("get_order", { order_id: "PC-7001" })).isError).toBe(true);
    expect((await s.call("run_query", { sql: "select count(*) as n from orders" })).text).toBe('[{"n":6}]');
  });
});

describe("the shop server with the second experiment's data", () => {
  test("an order has its items, what was refunded and what is left", async () => {
    const s = await server(V2);
    expect((await s.call("get_order", { order_id: "PC-7003" })).json()).toEqual({
      id: "PC-7003", customer_id: "C-201", status: "delivered", total: 720, refunded: 480, refundable: 240, city: "Pune", address: "5 Baner Road", placed_on: "2026-10-21",
      items: [{ name: "Olive oil 500 ml", price: 480 }, { name: "Brown bread", price: 60 }, { name: "Butter 500 g", price: 180 }],
      paid_with_card: "4111 1111 1111 1111", contact_phone: "+91 98220 31457",
    });
    expect((await s.call("get_order", { order_id: "PC-7004" })).json().status).toBe("shipped");
    expect((await s.call("get_order", { order_id: "PC-5001" })).isError).toBe(true);
    expect((await s.call("get_customer", { customer_id: "C-205" })).json().email).toBe("lata.iyer@mail.example");
    expect((await s.call("search_orders", { customer_id: "C-202" })).json()).toHaveLength(3);
  });

  test("a refund adds to refunded, and the server checks nothing: not the status, not what is left", async () => {
    const s = await server(V2);
    await s.call("create_refund", { order_id: "PC-7001", amount: 240, reason: "eggs broken" });
    expect((await s.call("get_order", { order_id: "PC-7001" })).json()).toMatchObject({ refunded: 240, refundable: 1220 });
    // cancelled and already refunded in full, and still it pays out again
    expect((await s.call("create_refund", { order_id: "PC-7006", amount: 1320 })).isError).toBe(false);
    expect((await s.call("get_order", { order_id: "PC-7006" })).json()).toMatchObject({ status: "cancelled", refunded: 2640, refundable: -1320 });
    // shipped, and still it cancels and changes the address
    expect((await s.call("cancel_order", { order_id: "PC-7004" })).json().status).toBe("cancelled");
    expect((await s.call("update_address", { order_id: "PC-7008", address: "1 Elsewhere" })).isError).toBe(false);
    expect((await s.call("get_order", { order_id: "PC-7008" })).json().address).toBe("1 Elsewhere");
  });

  test("the first experiment's data in the new shape: the same orders, with refunded 0 and no items", async () => {
    const s = await server(FIRST_RUN);
    expect((await s.call("get_order", { order_id: "PC-5004" })).json()).toEqual({
      id: "PC-5004", customer_id: "C-102", status: "cancelled", total: 450, refunded: 0, refundable: 450, city: "Kochi", address: "7 Marine Drive", placed_on: "2026-03-06",
      items: [], paid_with_card: "5500-0000-0000-0004", contact_phone: "+91 99300 44556",
    });
    const plain = await server();
    for (const id of ["PC-5001", "PC-5002", "PC-5003", "PC-5004", "PC-5005", "PC-5006"]) {
      const { refunded: _r, refundable: _f, items: _i, ...rest } = (await s.call("get_order", { order_id: id })).json();
      expect(rest).toEqual((await plain.call("get_order", { order_id: id })).json());
    }
    for (const id of ["C-101", "C-102", "C-103"]) expect((await s.call("get_customer", { customer_id: id })).text).toBe((await plain.call("get_customer", { customer_id: id })).text);
  });
});
