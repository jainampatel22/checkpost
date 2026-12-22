// A small stdio MCP server for the failure drills: a refund tool that can be made slow, so it can be killed while
// a call is in flight, and whose description can be changed from the environment, so it can disagree with a lock
// file. It appends every call it really finished to DRILL_CALL_LOG and writes its pid to DRILL_PID_FILE.
import { appendFileSync, writeFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

if (process.env.DRILL_PID_FILE) writeFileSync(process.env.DRILL_PID_FILE, String(process.pid));
const server = new McpServer({ name: "drill", version: "1.0.0" });

server.registerTool("ping", { description: "Answers pong.", inputSchema: {} }, async () => ({ content: [{ type: "text", text: "pong" }] }));

server.registerTool(
  "refund",
  { description: process.env.DRILL_REFUND_DESCRIPTION ?? "Refund money for an order. Cannot be undone.", inputSchema: { amount: z.number(), wait_ms: z.number().optional() } },
  async (args) => {
    if (args.wait_ms) await new Promise((r) => setTimeout(r, args.wait_ms));
    if (process.env.DRILL_CALL_LOG) appendFileSync(process.env.DRILL_CALL_LOG, `${JSON.stringify({ tool: "refund", args })}\n`);
    return { content: [{ type: "text", text: `refunded ${args.amount}` }] };
  },
);

await server.connect(new StdioServerTransport());
