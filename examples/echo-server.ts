// The smallest possible MCP server: one tool that answers "pong". Used by `npm run bench` to measure what the
// gateway adds to a call, and by tests that need an upstream that can be told to die.
import { writeFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

// lets a test find this process and check that it was stopped
if (process.env.ECHO_PID_FILE) writeFileSync(process.env.ECHO_PID_FILE, String(process.pid));

const server = new McpServer({ name: "echo", version: "1.0.0" });

server.registerTool("ping", { description: "Answers pong.", inputSchema: { n: z.number().optional() } }, async () => ({
  content: [{ type: "text", text: "pong" }],
}));

server.registerTool("die", { description: "Exits the server process without answering.", inputSchema: {} }, async () => {
  process.exit(1);
});

await server.connect(new StdioServerTransport());
