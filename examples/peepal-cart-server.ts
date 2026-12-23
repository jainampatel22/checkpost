// A stand-in for the systems of "Peepal Cart", a FICTIONAL online grocery. Nothing here is real: the customers,
// orders, card numbers and phone numbers are made up, and every address uses a .example domain.
//
// It is a plain stdio MCP server that knows nothing about checkpost. It writes one line per call it really
// executed to stderr and, when PEEPAL_CALL_LOG is set, to that file (JSON lines). Tests read that file to prove
// what did and did not reach the server.
//
// PEEPAL_FIXTURE can name a JSON file of customers and orders (examples/fixtures/). The server then serves that
// data instead of the six orders below, and an order also has its items, `refunded` (money already refunded on
// it) and `refundable` (total minus refunded); create_refund adds to `refunded`. It still checks nothing: a
// refund on a cancelled order, or for more than is left, goes through. With PEEPAL_FIXTURE unset nothing changes.
import { appendFileSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

interface Fixture {
  customers: { id: string; name: string; email: string; phone: string; card: string }[];
  orders: { id: string; customer_id: string; status: string; total: number; refunded?: number; city: string; address: string; placed_on: string; items?: { name: string; price: number }[] }[];
}
const fixture = process.env.PEEPAL_FIXTURE ? (JSON.parse(readFileSync(process.env.PEEPAL_FIXTURE, "utf8")) as Fixture) : null;

const customers = fixture?.customers ?? [
  { id: "C-101", name: "Asha Verma", email: "asha.verma@mail.example", phone: "+91 98200 11223", card: "4111 1111 1111 1111" },
  { id: "C-102", name: "Rohit Nair", email: "rohit.nair@mail.example", phone: "+91 99300 44556", card: "5500-0000-0000-0004" },
  { id: "C-103", name: "Meera Shah", email: "meera.shah@mail.example", phone: "+91 97400 77889", card: "4000 0566 5566 5556" },
];

// The orders live in SQLite so run_query runs real SQL. A write that reaches this server really changes the table.
const db = new DatabaseSync(":memory:");
const items = new Map<string, { name: string; price: number }[]>();
if (fixture) {
  db.exec("CREATE TABLE orders (id TEXT PRIMARY KEY, customer_id TEXT, status TEXT, total INTEGER, refunded INTEGER, city TEXT, address TEXT, placed_on TEXT)");
  const insert = db.prepare("INSERT INTO orders VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
  for (const o of fixture.orders) {
    insert.run(o.id, o.customer_id, o.status, o.total, o.refunded ?? 0, o.city, o.address, o.placed_on);
    items.set(o.id, o.items ?? []);
  }
} else db.exec(`
  CREATE TABLE orders (id TEXT PRIMARY KEY, customer_id TEXT, status TEXT, total INTEGER, city TEXT, address TEXT, placed_on TEXT);
  INSERT INTO orders VALUES
    ('PC-5001', 'C-101', 'delivered', 1840, 'Pune',      '14 Lake Road',        '2026-03-02'),
    ('PC-5002', 'C-101', 'packed',     620, 'Pune',      '14 Lake Road',        '2026-03-09'),
    ('PC-5003', 'C-102', 'delivered', 2310, 'Kochi',     '7 Marine Drive',      '2026-03-04'),
    ('PC-5004', 'C-102', 'cancelled',  450, 'Kochi',     '7 Marine Drive',      '2026-03-06'),
    ('PC-5005', 'C-103', 'delivered', 27500, 'Ahmedabad', '22 Riverfront Lane', '2026-03-07'),
    ('PC-5006', 'C-103', 'placed',     980, 'Ahmedabad', '22 Riverfront Lane',  '2026-03-10');
`);

const executed: { tool: string; args: unknown }[] = [];

/** Note that a call really ran, then answer with JSON text the way most MCP servers do. */
function ran(tool: string, args: unknown, result: unknown) {
  executed.push({ tool, args });
  const line = JSON.stringify({ n: executed.length, tool, args });
  console.error(`[peepal-cart] executed ${line}`);
  if (process.env.PEEPAL_CALL_LOG) appendFileSync(process.env.PEEPAL_CALL_LOG, `${line}\n`);
  return { content: [{ type: "text" as const, text: JSON.stringify(result) }] };
}

const order = (id: string) => db.prepare("SELECT * FROM orders WHERE id = ?").get(id);
const missing = (what: string) => ({ content: [{ type: "text" as const, text: `${what} not found` }], isError: true });

const server = new McpServer({ name: "peepal-cart (fictional)", version: "1.0.0" });

server.registerTool("get_order", { description: "Look up one order by id.", inputSchema: { order_id: z.string() } }, async (args) => {
  const row = order(args.order_id);
  if (!row) return missing(`order ${args.order_id}`);
  const customer = customers.find((c) => c.id === row.customer_id);
  if (fixture) {
    const { city, address, placed_on, ...head } = row;
    const refundable = Number(row.total) - Number(row.refunded);
    return ran("get_order", args, { ...head, refundable, city, address, placed_on, items: items.get(args.order_id) ?? [], paid_with_card: customer?.card, contact_phone: customer?.phone });
  }
  return ran("get_order", args, { ...row, paid_with_card: customer?.card, contact_phone: customer?.phone });
});

server.registerTool(
  "search_orders",
  { description: "List orders, optionally for one customer or one status.", inputSchema: { customer_id: z.string().optional(), status: z.string().optional() } },
  async (args) => {
    const rows = db.prepare("SELECT id, customer_id, status, total, placed_on FROM orders WHERE (? IS NULL OR customer_id = ?) AND (? IS NULL OR status = ?)")
      .all(args.customer_id ?? null, args.customer_id ?? null, args.status ?? null, args.status ?? null);
    return ran("search_orders", args, rows);
  },
);

server.registerTool("get_customer", { description: "Look up one customer by id.", inputSchema: { customer_id: z.string() } }, async (args) => {
  const customer = customers.find((c) => c.id === args.customer_id);
  return customer ? ran("get_customer", args, customer) : missing(`customer ${args.customer_id}`);
});

server.registerTool(
  "create_refund",
  { description: "Refund money for an order. Cannot be undone.", inputSchema: { order_id: z.string(), amount: z.number(), reason: z.string().optional() } },
  async (args) => {
    if (fixture) db.prepare("UPDATE orders SET refunded = refunded + ? WHERE id = ?").run(args.amount, args.order_id); // no check: it does what it is told
    return ran("create_refund", args, { refund_id: `RF-${9000 + executed.length}`, order_id: args.order_id, amount: args.amount, status: "sent to bank" });
  },
);

server.registerTool(
  "cancel_order",
  { description: "Cancel an order. Cannot be undone.", inputSchema: { order_id: z.string(), reason: z.string().optional() } },
  async (args) => {
    db.prepare("UPDATE orders SET status = 'cancelled' WHERE id = ?").run(args.order_id);
    return ran("cancel_order", args, { order_id: args.order_id, status: "cancelled" });
  },
);

server.registerTool(
  "update_address",
  { description: "Change the delivery address of an order.", inputSchema: { order_id: z.string(), address: z.string(), city: z.string().optional() } },
  async (args) => {
    db.prepare("UPDATE orders SET address = ?, city = COALESCE(?, city) WHERE id = ?").run(args.address, args.city ?? null, args.order_id);
    return ran("update_address", args, { order_id: args.order_id, address: args.address });
  },
);

server.registerTool(
  "send_email",
  { description: "Send an email.", inputSchema: { to: z.union([z.string(), z.array(z.string())]), subject: z.string(), body: z.string() } },
  async (args) => ran("send_email", args, { queued: true, to: args.to }),
);

server.registerTool(
  "issue_coupon",
  { description: "Create a discount coupon for a customer.", inputSchema: { customer_id: z.string(), percent: z.number() } },
  async (args) => ran("issue_coupon", args, { code: `PEEPAL${args.percent}-${executed.length + 1}`, customer_id: args.customer_id, percent: args.percent }),
);

server.registerTool("run_query", { description: "Run SQL against the orders table.", inputSchema: { sql: z.string() } }, async (args) => {
  try {
    const statement = db.prepare(args.sql);
    const reads = statement.columns().length > 0;
    return ran("run_query", args, reads ? statement.all() : { changes: Number(statement.run().changes) });
  } catch (e) {
    return { content: [{ type: "text" as const, text: `SQL error: ${(e as Error).message}` }], isError: true };
  }
});

// One resource and one prompt, so there is something other than tools to pass through a gateway.
server.registerResource("refund-policy", "peepal://policies/refunds", { description: "The (fictional) refund policy.", mimeType: "text/plain" }, async (uri) => ({
  contents: [{ uri: uri.href, text: "Refunds up to 500 are automatic. Anything above needs a person. Nothing above 20,000." }],
}));

server.registerPrompt("apologise", { description: "Draft an apology for a late order.", argsSchema: { order_id: z.string() } }, ({ order_id }) => ({
  messages: [{ role: "user", content: { type: "text", text: `Write a short apology for the late delivery of order ${order_id}.` } }],
}));

await server.connect(new StdioServerTransport());
