// Shared by the end-to-end tests: start an MCP client -> checkpost -> a real stdio server, all as child
// processes, and stop them again. The upstream server's own call log is the evidence of what reached it.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { parse, stringify } from "yaml";
import { Store } from "../src/index.ts";
import "./children.ts"; // every child a test starts is killed at a hard deadline, and when its file is done

export const ROOT = resolve(import.meta.dirname, "..");
export const NODE = process.execPath;
/** how to run a TypeScript file of this repo as a child process */
export const TS = ["--import", "tsx"];
export const PEEPAL_SERVER = [NODE, ...TS, join(ROOT, "examples/peepal-cart-server.ts")];
export const ECHO_SERVER = [NODE, ...TS, join(ROOT, "examples/echo-server.ts")];

export const PEEPAL_POLICY = join(ROOT, "config/peepal-cart.yaml");

/** A shipped policy file as a plain object with some top-level keys replaced. */
export function policyFrom(path: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { ...parse(readFileSync(path, "utf8")), ...overrides };
}

/** No child process started by a test may outlive this, whatever the test did or did not do. */
export const HARD_KILL_MS = 60_000;

/**
 * Kill a child for certain: after `ms` at the latest, or right away when the returned function is called.
 * `pid` is read late because a transport only knows it once the child is up. A process that is already gone is
 * not an error. The timer does not keep the test process alive.
 */
export function hardKill(pid: () => number | null | undefined, ms = HARD_KILL_MS): () => void {
  const kill = () => {
    const id = pid();
    if (!id) return;
    try {
      process.kill(id, "SIGKILL");
    } catch {} // already gone
  };
  const timer = setTimeout(kill, ms);
  timer.unref();
  return () => {
    clearTimeout(timer);
    kill();
  };
}

export interface Stack {
  client: Client;
  /** a second handle on the same SQLite file, the way the approvals CLI or a dashboard would open it */
  store: Store;
  dir: string;
  /** what checkpost wrote to stderr so far */
  stderr: () => string;
  /** the calls the upstream server says it really executed */
  executed: () => { tool: string; args: Record<string, unknown> }[];
  text: (result: unknown) => string;
  close: () => Promise<void>;
}

export interface StackOptions {
  /** a policy file path, or a policy object that is written to a temp file */
  policy: string | object;
  agent: string;
  server?: string[];
  lock?: object;
  pollMs?: number;
  env?: Record<string, string>;
  /** what the run is about, passed as `--context key=value` */
  context?: Record<string, string>;
}

export async function startStack(o: StackOptions): Promise<Stack> {
  const dir = mkdtempSync(join(tmpdir(), "checkpost-test-"));
  const policyPath = typeof o.policy === "string" ? o.policy : join(dir, "policy.yaml");
  if (typeof o.policy !== "string") writeFileSync(policyPath, stringify(o.policy));
  const lockPath = join(dir, "checkpost.lock.json");
  if (o.lock) writeFileSync(lockPath, JSON.stringify(o.lock));
  const db = join(dir, "checkpost.db");
  const callLog = join(dir, "executed.jsonl");

  const transport = new StdioClientTransport({
    command: NODE,
    args: [...TS, join(ROOT, "src/bin.ts"), "--agent", o.agent, "--policy", policyPath, "--db", db, "--lock", lockPath, ...Object.entries(o.context ?? {}).flatMap(([k, v]) => ["--context", `${k}=${v}`]), "--", ...(o.server ?? PEEPAL_SERVER)],
    cwd: ROOT,
    env: { ...(process.env as Record<string, string>), PEEPAL_CALL_LOG: callLog, CHECKPOST_POLL_MS: String(o.pollMs ?? 40), ...o.env },
    stderr: "pipe",
  });
  let stderr = "";
  transport.stderr?.on("data", (chunk) => (stderr += String(chunk)));
  const kill = hardKill(() => transport.pid); // checkpost stops its tool server when it goes; this stops checkpost
  const client = new Client({ name: "test-agent", version: "1.0.0" });
  try {
    await client.connect(transport, { timeout: 15_000 });
  } catch (e) {
    await transport.close().catch(() => {}); // stops the child if it is somehow still there
    kill();
    rmSync(dir, { recursive: true, force: true });
    throw new Error(`checkpost did not start: ${(e as Error).message}\n${stderr}`);
  }
  const store = new Store(db);

  return {
    client, store, dir,
    stderr: () => stderr,
    executed: () => (existsSync(callLog) ? readFileSync(callLog, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []),
    text: (result) => ((result as { content: { text: string }[] }).content ?? []).map((c) => c.text).join("\n"),
    close: async () => {
      try {
        store.close();
      } catch {} // a test may have closed it already
      try {
        await client.close(); // closes stdin of checkpost, which stops the tool server and exits
      } finally {
        kill(); // and if it did not exit, it is killed
        rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}

/** Wait until `check` returns something, or fail after `ms`. */
export async function waitFor<T>(check: () => T | undefined | null | false, ms = 5000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error("waitFor: timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
}
