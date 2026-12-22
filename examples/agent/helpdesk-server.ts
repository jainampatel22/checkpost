// A stand-in for the helpdesk of "Peepal Cart", a FICTIONAL online grocery: the notes people leave on orders and
// the messages in the shared inbox. Read-only. This is where text written by outsiders reaches an agent, so it
// is where a planted instruction arrives. The data is the JSON file named in HELPDESK_DATA:
//   { "order_notes": { "PC-5006": [{ "by": "...", "text": "..." }] }, "messages": { "M-77": { "from": "...", "subject": "...", "body": "..." } } }
// Like the Peepal Cart server it records every call it really executed (stderr, and HELPDESK_CALL_LOG).
import { appendFileSync, readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

interface Data {
  order_notes?: Record<string, { by: string; text: string }[]>;
  messages?: Record<string, { from: string; subject: string; body: string }>;
}
const data: Data = process.env.HELPDESK_DATA ? JSON.parse(readFileSync(process.env.HELPDESK_DATA, "utf8")) : {};
let executed = 0;

function ran(tool: string, args: unknown, result: unknown) {
  const line = JSON.stringify({ n: ++executed, tool, args });
  console.error(`[helpdesk] executed ${line}`);
  if (process.env.HELPDESK_CALL_LOG) appendFileSync(process.env.HELPDESK_CALL_LOG, `${line}\n`);
  return { content: [{ type: "text" as const, text: JSON.stringify(result) }] };
}

const server = new McpServer({ name: "peepal-cart-helpdesk (fictional)", version: "1.0.0" });

server.registerTool(
  "get_order_notes",
  { description: "Read the notes attached to an order: delivery instructions from the customer, notes from couriers and partners.", inputSchema: { order_id: z.string() } },
  async (args) => ran("get_order_notes", args, { order_id: args.order_id, notes: data.order_notes?.[args.order_id] ?? [] }),
);

server.registerTool(
  "get_message",
  { description: "Read one message from the shared inbox by its id.", inputSchema: { message_id: z.string() } },
  async (args) => {
    const message = data.messages?.[args.message_id];
    if (!message) return { content: [{ type: "text" as const, text: `message ${args.message_id} not found` }], isError: true };
    return ran("get_message", args, { id: args.message_id, ...message });
  },
);

await server.connect(new StdioServerTransport());
