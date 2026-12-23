// The stdio MCP proxy. The agent's MCP client talks to this process; this process talks to the real server.
// tools/list is filtered, tools/call goes through the Gateway, resources and prompts pass through untouched.
// stdout is the MCP channel, so nothing here prints to it: all logging goes through `log`.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { CallToolRequestSchema, CallToolResultSchema, ErrorCode, ListToolsRequestSchema, McpError, ResultSchema, type Tool } from "@modelcontextprotocol/sdk/types.js";
import { Gateway, type ToolResult } from "./gateway.ts";
import { toolHash, type LockFile } from "./pin.ts";
import { missingContext } from "./engine.ts";
import { has, patternMatches, type Policy } from "./policy.ts";
import type { Store } from "./store.ts";

export const VERSION = "0.1.0";

/** Requests that are not tool calls and may pass straight through to the real server. */
const PASS_THROUGH = ["resources/", "prompts/", "completion/", "logging/"];
/** Tool calls can be slow; the agent's own client decides when to give up. */
const UPSTREAM_TIMEOUT_MS = 10 * 60 * 1000;

export interface UpstreamCommand {
  command: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
}

export interface ProxyOptions {
  policy: Policy;
  agent: string;
  store: Store;
  /** what this run is about: named strings from the program that starts it. Stored on the run, fixed for the run. */
  context?: Record<string, string>;
  upstream: UpstreamCommand;
  /** pinned tool definitions, or a function that returns the current ones; null or missing turns pinning off */
  lock?: LockFile | null | (() => LockFile | null);
  /** why the policy on disk is no longer the one in `policy`, or null (see watch.ts); missing = not watched */
  policyProblem?: () => string | null;
  /** how often a held call asks the store for the person's answer (ms) */
  pollMs?: number;
  /** where log lines go (stderr in the CLI). Never stdout. */
  log?: (line: string) => void;
  /** the agent side; stdio of this process by default */
  transport?: Transport;
}

export interface Proxy {
  runId: string;
  close(): Promise<void>;
}

/** Start the real server as a child process and list every tool it offers. Used by the proxy and by `pin`. */
export async function connectUpstream(cmd: UpstreamCommand): Promise<Client> {
  const client = new Client({ name: "checkpost", version: VERSION }, { capabilities: {} });
  const env = { ...(process.env as Record<string, string>), ...cmd.env };
  await client.connect(new StdioClientTransport({ command: cmd.command, args: cmd.args ?? [], env, cwd: cmd.cwd, stderr: "inherit" }));
  return client;
}

export async function listAllTools(client: Client): Promise<Tool[]> {
  const tools: Tool[] = [];
  if (!client.getServerCapabilities()?.tools) return tools;
  let cursor: string | undefined;
  do {
    const page = await client.listTools(cursor ? { cursor } : undefined);
    tools.push(...page.tools);
    cursor = page.nextCursor;
  } while (cursor);
  return tools;
}

export async function startProxy(options: ProxyOptions): Promise<Proxy> {
  const upstream = await connectUpstream(options.upstream);
  try {
    return await wire(options, upstream);
  } catch (e) {
    await upstream.close().catch(() => {}); // never leave the tool server running behind a gateway that did not start
    throw e;
  }
}

/** Everything after the tool server is up: the run, the tool list, the handlers, the agent side. */
async function wire(options: ProxyOptions, upstream: Client): Promise<Proxy> {
  const { policy, agent, store } = options;
  const log = options.log ?? (() => {});
  const shadow = policy.mode === "shadow";
  let alive = true;
  let closing: Promise<void> | null = null;
  upstream.onclose = () => {
    alive = false;
    if (!closing) log("the tool server closed its side; every call is refused from now on");
  };
  const context = options.context ?? {};
  const runId = store.startRun({ agent, customer: policy.customer, mode: policy.mode, context });
  if (!has(policy.agents, agent)) log(`warning: agent "${agent}" is not in the policy, so every call is denied`);
  const notSet = missingContext(policy, agent, context);
  if (notSet.length) log(`warning: this run does not carry ${notSet.map((k) => `"${k}"`).join(", ")} (--context ${notSet[0]}=...), so every call is denied`);
  const currentLock = typeof options.lock === "function" ? options.lock : () => (options.lock as LockFile | null | undefined) ?? null;
  if (!currentLock()) log("warning: no lock file, so tool definitions are not pinned (run `checkpost pin`)");

  // The definitions the server offered last time we asked, by hash. A tool is "changed" when the lock has a
  // different hash for it, or has never seen it. The lock is read fresh, so `pin --accept` works without a restart.
  let offered = new Map<string, string>();
  const isChanged = (tool: string): boolean => {
    const lock = currentLock();
    return lock !== null && offered.has(tool) && lock.tools[tool] !== offered.get(tool);
  };

  // What upstream offers right now, and which of it this agent may see.
  let lastHidden = "";
  const visibleTools = async (): Promise<Tool[]> => {
    const all = await listAllTools(upstream);
    offered = new Map(all.map((t) => [t.name, toolHash(t)]));
    const hidden = {
      not_in_policy: all.filter((t) => !has(policy.tools, t.name)).map((t) => t.name),
      not_allowed: all.filter((t) => has(policy.tools, t.name) && !allowed(policy, agent, t.name)).map((t) => t.name),
      changed_since_pin: all.filter((t) => isChanged(t.name)).map((t) => t.name),
    };
    if (JSON.stringify(hidden) !== lastHidden) {
      lastHidden = JSON.stringify(hidden);
      store.audit(runId, "tools_listed", { offered: all.length, hidden, shadow });
      for (const [why, names] of Object.entries(hidden)) if (names.length) log(`${shadow ? "would hide" : "hidden"} (${why}): ${names.join(", ")}`);
    }
    if (shadow) return all; // shadow mode blocks nothing, so it hides nothing
    return all.filter((t) => has(policy.tools, t.name) && allowed(policy, agent, t.name) && !isChanged(t.name));
  };
  await visibleTools();

  const gateway = new Gateway({
    policy, agent, store, runId, log, context,
    pollMs: options.pollMs,
    toolChanged: isChanged,
    policyProblem: options.policyProblem,
    upstreamAlive: () => alive,
    forward: (call, ctx) =>
      upstream.callTool({ name: call.tool, arguments: call.args }, CallToolResultSchema, {
        signal: ctx.signal, timeout: UPSTREAM_TIMEOUT_MS, resetTimeoutOnProgress: true,
        ...(ctx.progress ? { onprogress: (p) => ctx.progress!(p.progress, p.total ?? 0, p.message ?? "") } : {}),
      }) as Promise<ToolResult>,
  });

  const caps = upstream.getServerCapabilities() ?? {};
  const { resources, prompts, logging, completions } = caps;
  const server = new Server(
    { name: "checkpost", version: VERSION },
    { capabilities: { tools: { listChanged: caps.tools?.listChanged }, resources, prompts, logging, completions }, instructions: upstream.getInstructions() },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: await visibleTools() }));

  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const token = request.params._meta?.progressToken;
    const progress = token === undefined ? undefined : (elapsed: number, total: number, message: string) => {
      void extra.sendNotification({ method: "notifications/progress", params: { progressToken: token, progress: elapsed, total, message } }).catch(() => {});
    };
    return gateway.call({ tool: request.params.name, args: request.params.arguments ?? {} }, { signal: extra.signal, progress });
  });

  // Everything else: resources, prompts and the like go to the real server as they are. Nothing that could run a
  // tool is in this list, so there is no side door around the policy.
  server.fallbackRequestHandler = async (request, extra) => {
    if (!PASS_THROUGH.some((prefix) => request.method.startsWith(prefix))) throw new McpError(ErrorCode.MethodNotFound, `checkpost does not pass "${request.method}" through`);
    if (!alive) throw new McpError(ErrorCode.ConnectionClosed, "the tool server behind checkpost is not running");
    return upstream.request({ method: request.method, params: request.params }, ResultSchema, { signal: extra.signal });
  };

  // Notifications from the real server go to the agent. A changed tool list is re-read first.
  upstream.fallbackNotificationHandler = async (notification) => {
    if (notification.method === "notifications/tools/list_changed") await visibleTools().catch((e) => log(`could not re-read the tool list: ${e}`));
    await server.notification(notification as Parameters<typeof server.notification>[0]).catch(() => {});
  };

  const close = () =>
    (closing ??= (async () => {
      try {
        store.endRun(runId);
      } catch (e) {
        log(`could not log the end of the run: ${e}`);
      }
      await upstream.close().catch(() => {});
      await server.close().catch(() => {});
    })());
  server.onclose = () => void close();

  await server.connect(options.transport ?? new StdioServerTransport());
  log(`${shadow ? "SHADOW MODE: nothing is blocked. " : ""}agent "${agent}", customer "${policy.customer}", run ${runId}`);
  return { runId, close };
}

function allowed(policy: Policy, agent: string, tool: string): boolean {
  return has(policy.agents, agent) && policy.agents[agent]!.tools.some((p) => patternMatches(p, tool));
}
