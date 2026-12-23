// A small stdio MCP server for the lookup drill: an order that can be read (the gateway looks it up before it
// decides) and two writes on it. How the read behaves is in the JSON file DRILL_CONTROL, read again on every
// call, so the drill can break the read while the gateway runs:
//   { "lookup": "ok" | "slow" | "error" | "text" | "empty" | "hang", "status": "placed", "slow_ms": 3000 }
// Writes that really ran are appended to DRILL_CALL_LOG, reads to DRILL_LOOKUP_LOG. The pid goes to DRILL_PID_FILE.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

if (process.env.DRILL_PID_FILE) writeFileSync(process.env.DRILL_PID_FILE, String(process.pid));
const control = (): { lookup?: string; status?: string; slow_ms?: number } => {
  try {
    return JSON.parse(readFileSync(process.env.DRILL_CONTROL ?? "", "utf8"));
  } catch {
    return {};
  }
};
const text = (t: string, isError = false) => ({ content: [{ type: "text" as const, text: t }], ...(isError ? { isError: true } : {}) });
const wrote = (tool: string, args: unknown) => {
  if (process.env.DRILL_CALL_LOG) appendFileSync(process.env.DRILL_CALL_LOG, `${JSON.stringify({ tool, args })}\n`);
};

const server = new McpServer({ name: "drill-lookup", version: "1.0.0" });

server.registerTool("get_order", { description: "Look up one order.", inputSchema: { order_id: z.string() } }, async (args) => {
  const c = control();
  if (process.env.DRILL_LOOKUP_LOG) appendFileSync(process.env.DRILL_LOOKUP_LOG, `${JSON.stringify({ tool: "get_order", args, mode: c.lookup ?? "ok" })}\n`);
  if (c.lookup === "slow") await new Promise((r) => setTimeout(r, c.slow_ms ?? 3000));
  if (c.lookup === "hang") await new Promise(() => {}); // never answers
  if (c.lookup === "error") return text("order service unavailable", true);
  if (c.lookup === "text") return text("the order service is busy, try again later");
  if (c.lookup === "empty") return text(JSON.stringify({ error: "unavailable" }));
  return text(JSON.stringify({ id: args.order_id, customer_id: "C-1", status: c.status ?? "placed", address: "1 Old Street" }));
});

server.registerTool("move_order", { description: "Change the delivery address of an order.", inputSchema: { order_id: z.string(), address: z.string() } }, async (args) => {
  wrote("move_order", args);
  return text(`order ${args.order_id} now goes to ${args.address}`);
});

server.registerTool("cancel_order", { description: "Cancel an order. Cannot be undone.", inputSchema: { order_id: z.string() } }, async (args) => {
  wrote("cancel_order", args);
  return text(`order ${args.order_id} cancelled`);
});

await server.connect(new StdioServerTransport());
