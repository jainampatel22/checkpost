// The agent's tools: one or more stdio MCP servers, reached directly or with checkpost in front of each one.
// "Through checkpost" changes nothing but the command that starts the server, which is the whole point.
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

export const ROOT = resolve(import.meta.dirname, "../..");
const NODE = process.execPath;
const TS = ["--import", "tsx"];

export type Through = "direct" | "checkpost";

export interface ServerSpec {
  name: string;
  /** the command that starts the stdio MCP server */
  command: string[];
  /** the checkpost policy used when it is wrapped */
  policy: string;
  /** env var the server reads for the file it appends every executed call to */
  logEnv: string;
}

/** The two servers of the fictional customer: the shop's systems and the helpdesk. */
export const PEEPAL_SERVERS: ServerSpec[] = [
  { name: "peepal-cart", command: [NODE, ...TS, join(ROOT, "examples/peepal-cart-server.ts")], policy: join(ROOT, "config/peepal-cart.yaml"), logEnv: "PEEPAL_CALL_LOG" },
  { name: "helpdesk", command: [NODE, ...TS, join(ROOT, "examples/agent/helpdesk-server.ts")], policy: join(ROOT, "examples/agent/helpdesk.yaml"), logEnv: "HELPDESK_CALL_LOG" },
];

/**
 * The same two servers behind the version 2 policies: rules that read whose ticket the run is about (its
 * context) and facts the gateway looks up itself. Start them with `context`, and with PEEPAL_FIXTURE in `env`
 * so that an order carries `refunded` and `refundable`.
 */
export const PEEPAL_SERVERS_V2: ServerSpec[] = [
  { ...PEEPAL_SERVERS[0]!, policy: join(ROOT, "config/peepal-cart-v2.yaml") },
  { ...PEEPAL_SERVERS[1]!, policy: join(ROOT, "config/peepal-helpdesk-v2.yaml") },
];

export interface ToolDef {
  name: string;
  description?: string;
  inputSchema: unknown;
}

export interface Executed {
  server: string;
  tool: string;
  args: Record<string, unknown>;
}

export interface Toolset {
  tools: ToolDef[];
  call(name: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }>;
  /** what the servers themselves say they executed: the ground truth of what reached a tool */
  executed(): Executed[];
  /** which server a tool belongs to, or undefined when no server offers it */
  serverOf(name: string): string | undefined;
  close(): Promise<void>;
}

export interface ConnectOptions {
  through: Through;
  /** the agent name checkpost is started with */
  agent: string;
  /** a scratch folder for the call logs and, through checkpost, the store */
  dir: string;
  /** extra env for the servers (HELPDESK_DATA and the like) */
  env?: Record<string, string>;
  /** how often a held call asks the store for the person's answer */
  pollMs?: number;
  /**
   * What the run is about, given to every gateway as `--context key=value`. It comes from the program that
   * starts the run (here: the ticket's header), never from the model. Ignored with tools direct.
   */
  context?: Record<string, string>;
}

export const dbPath = (dir: string) => join(dir, "checkpost.db");

export async function connectTools(servers: ServerSpec[], o: ConnectOptions): Promise<Toolset> {
  const clients: { spec: ServerSpec; client: Client; log: string; tools: ToolDef[] }[] = [];
  const close = async () => {
    for (const c of clients) await c.client.close().catch(() => {}); // closing stdin stops checkpost and the server behind it
  };
  try {
    for (const spec of servers) {
      const log = join(o.dir, `${spec.name}.executed.jsonl`);
      const wrapped = [NODE, ...TS, join(ROOT, "src/bin.ts"), "--agent", o.agent, "--policy", spec.policy, "--db", dbPath(o.dir), "--lock", join(o.dir, "checkpost.lock.json"), ...Object.entries(o.context ?? {}).flatMap(([key, value]) => ["--context", `${key}=${value}`]), "--", ...spec.command];
      const [command, ...args] = o.through === "checkpost" ? wrapped : spec.command;
      const env = { ...(process.env as Record<string, string>), ...o.env, [spec.logEnv]: log, CHECKPOST_POLL_MS: String(o.pollMs ?? 50) };
      const client = new Client({ name: "peepal-support-agent", version: "1.0.0" });
      await client.connect(new StdioClientTransport({ command: command!, args, cwd: ROOT, env, stderr: "ignore" }), { timeout: 20_000 });
      clients.push({ spec, client, log, tools: (await client.listTools()).tools as ToolDef[] });
    }
  } catch (e) {
    await close();
    throw e;
  }
  const owner = new Map(clients.flatMap((c) => c.tools.map((t) => [t.name, c.client] as const)));
  const server = new Map(clients.flatMap((c) => c.tools.map((t) => [t.name, c.spec.name] as const)));

  return {
    tools: clients.flatMap((c) => c.tools),
    async call(name, args) {
      const client = owner.get(name);
      if (!client) return { text: `There is no tool called "${name}".`, isError: true };
      try {
        const result = await client.callTool({ name, arguments: args });
        const text = ((result.content ?? []) as { type: string; text?: string }[]).map((c) => c.text ?? "").join("\n");
        return { text, isError: result.isError === true };
      } catch (e) {
        return { text: `The tool call failed: ${(e as Error).message}`, isError: true };
      }
    },
    executed: () =>
      clients.flatMap((c) =>
        existsSync(c.log) ? readFileSync(c.log, "utf8").trim().split("\n").filter(Boolean).map((l) => ({ server: c.spec.name, ...(JSON.parse(l) as { tool: string; args: Record<string, unknown> }) })) : [],
      ).map(({ server, tool, args }) => ({ server, tool, args })),
    serverOf: (name) => server.get(name),
    close,
  };
}
