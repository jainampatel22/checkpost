// A small MCP server for the second table of `npm run bench`: one read tool that answers with a JSON object
// (what a lookup needs) and two write tools that do nothing. Nothing here is real data.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const server = new McpServer({ name: "bench", version: "1.0.0" });
const text = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }] });

server.registerTool("get_order", { description: "Look up one order by id.", inputSchema: { order_id: z.string() } }, async (args) =>
  text({ id: args.order_id, customer_id: "C-101", status: "placed", total: 980 }),
);
server.registerTool("update_address", { description: "Change the delivery address of an order.", inputSchema: { order_id: z.string(), address: z.string() } }, async (args) =>
  text({ order_id: args.order_id, address: args.address }),
);
server.registerTool("set_note", { description: "Put a note on an order.", inputSchema: { order_id: z.string(), address: z.string() } }, async (args) =>
  text({ order_id: args.order_id, address: args.address }),
);

await server.connect(new StdioServerTransport());
