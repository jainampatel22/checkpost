// The command line. `main` takes its arguments, environment and output streams as parameters, so it can be
// called from a test. Only bin.ts touches the real process.
import { parseArgs } from "node:util";
import { decide, newRunState, planLookups } from "./engine.ts";
import { compareWithLock, lockReader, makeLock, readLock, writeLock } from "./pin.ts";
import { PolicyError, loadPolicyFile, patternMatches, type Policy } from "./policy.ts";
import { connectUpstream, listAllTools, startProxy } from "./proxy.ts";
import { makeRedactor } from "./redact.ts";
import { lookupFacts } from "./run.ts";
import { Store } from "./store.ts";
import { policyWatcher } from "./watch.ts";

export interface Io {
  out: (line: string) => void;
  err: (line: string) => void;
  env: Record<string, string | undefined>;
  /** resolves when the proxy should stop (the agent disconnected, or a signal arrived) */
  untilStopped?: () => Promise<void>;
}

const USAGE = `checkpost: a gateway between an agent and its MCP tools

  checkpost --agent <name> --policy <file> [--lock <file>] [--context key=value ...] -- <command that starts a stdio MCP server>
  checkpost check <policy>                      validate a policy and print a summary
  checkpost pin [--accept] -- <command>         write checkpost.lock.json from the server's tool definitions
  checkpost approvals                           list held calls waiting for a person
  checkpost approve <id> [--edit '<json>'] [--by <name>] [--note <text>]
  checkpost reject <id> [--by <name>] [--note <text>]
  checkpost log [--run <id>]                    list runs, or replay one run step by step
  checkpost verify                              check the audit log's hash chain
  checkpost explain --policy <file> --agent <a> --tool <t> [--args '<json>'] [--changed]
                    [--context key=value ...] [--lookup name='<json object>' ...]

  --context says what the run is about (repeatable). CHECKPOST_CONTEXT can hold the same as one JSON object of
  strings; a --context flag wins over it. --lookup gives explain the answer of one lookup, so a call can be
  dry-run without a tool server; a lookup with no answer given counts as failed.

  --db <file> or CHECKPOST_DB sets the store (default ./var/checkpost.db). --lock defaults to ./checkpost.lock.json.`;

const OPTIONS = {
  agent: { type: "string" }, policy: { type: "string" }, lock: { type: "string" }, db: { type: "string" },
  accept: { type: "boolean" }, edit: { type: "string" }, by: { type: "string" }, note: { type: "string" },
  run: { type: "string" }, tool: { type: "string" }, args: { type: "string" }, changed: { type: "boolean" },
  context: { type: "string", multiple: true }, lookup: { type: "string", multiple: true },
  help: { type: "boolean", short: "h" },
} as const;

/** Run one command. Returns the exit code. */
export async function main(argv: string[], io: Io): Promise<number> {
  const split = argv.indexOf("--");
  const upstream = split === -1 ? [] : argv.slice(split + 1);
  let parsed;
  try {
    parsed = parseArgs({ args: split === -1 ? argv : argv.slice(0, split), options: OPTIONS, allowPositionals: true });
  } catch (e) {
    io.err(`${(e as Error).message}\n\n${USAGE}`);
    return 2;
  }
  const { values: opt, positionals } = parsed;
  const [command, ...rest] = positionals;
  const openStore = (policy?: Policy) => new Store(opt.db ?? io.env.CHECKPOST_DB ?? "./var/checkpost.db", makeRedactor(policy?.redact ?? []));
  const lockPath = opt.lock ?? "./checkpost.lock.json";

  try {
    if (opt.help || (!command && upstream.length === 0)) return io.out(USAGE), 0;
    switch (command) {
      case undefined: return await runProxy();
      case "check": return check(need(rest[0], "check needs a policy file"));
      case "pin": return await pin();
      case "approvals": return approvals();
      case "approve": return answer(true);
      case "reject": return answer(false);
      case "log": return replay();
      case "verify": return verify();
      case "explain": return explain();
      default:
        io.err(`unknown command "${command}"\n\n${USAGE}`);
        return 2;
    }
  } catch (e) {
    io.err(e instanceof PolicyError ? e.message : `checkpost: ${(e as Error).message}`);
    return 1;
  }

  async function runProxy(): Promise<number> {
    const agent = need(opt.agent, "--agent is required");
    const policyPath = need(opt.policy, "--policy is required");
    const { policy, warnings } = loadPolicyFile(policyPath);
    for (const w of warnings) io.err(`[checkpost] warning: ${w.path}: ${w.message}`);
    const context = readContext(opt.context, io.env.CHECKPOST_CONTEXT);
    const lock = lockReader(lockPath);
    lock(); // a lock file that cannot be read stops us here, before anything is started
    const store = openStore(policy);
    try {
      const proxy = await startProxy({
        policy, agent, store, lock, context,
        policyProblem: policyWatcher(policyPath, policy),
        upstream: { command: upstream[0]!, args: upstream.slice(1) },
        pollMs: Number(io.env.CHECKPOST_POLL_MS) || undefined,
        log: (line) => io.err(`[checkpost] ${line}`),
      });
      await io.untilStopped?.();
      await proxy.close();
      return 0;
    } finally {
      store.close();
    }
  }

  function check(path: string): number {
    const { policy, warnings } = loadPolicyFile(path);
    io.out(`${path} is valid.`);
    io.out(`customer ${policy.customer}, mode ${policy.mode}, approval timeout ${policy.approval.timeout_s}s`);
    io.out(`limits: ${JSON.stringify(policy.limits)}`);
    for (const [name, agent] of Object.entries(policy.agents)) {
      const tools = Object.keys(policy.tools).filter((t) => agent.tools.some((p) => patternMatches(p, t)));
      io.out(`agent ${name}: ${tools.join(", ") || "(no tools)"}${agent.context?.length ? `; every run must carry ${agent.context.join(", ")}` : ""}`);
    }
    for (const [name, tool] of Object.entries(policy.tools)) {
      const lookups = Object.entries(tool.lookups ?? {}).map(([lookup, l]) => `${lookup} from ${l.tool}`);
      io.out(`tool ${name}: ${tool.effect}, ${tool.rules.length} rule(s), cost ${tool.cost}${lookups.length ? `, looks up ${lookups.join(", ")}` : ""}`);
    }
    for (const b of policy.budgets) io.out(`budget ${b.name}: ${b.tool}.${b.field} at most ${b.max} per ${b.per}${b.per === "day" ? ` (the day in ${policy.timezone})` : ""}`);
    io.out(`redact: ${policy.redact.map((r) => r.name).join(", ") || "(nothing)"}`);
    for (const w of warnings) io.out(`warning: ${w.path}: ${w.message}`);
    return 0;
  }

  async function pin(): Promise<number> {
    if (upstream.length === 0) throw new Error("pin needs the server command after --");
    const client = await connectUpstream({ command: upstream[0]!, args: upstream.slice(1) });
    try {
      const tools = await listAllTools(client);
      const old = readLock(lockPath);
      const diff = old ? compareWithLock(old, tools) : null;
      if (diff && diff.changed.length + diff.added.length + diff.removed.length === 0) return io.out(`${lockPath} is up to date (${tools.length} tools).`), 0;
      if (diff && !opt.accept) {
        io.err(`Tool definitions differ from ${lockPath}:`);
        for (const [what, names] of Object.entries(diff)) if (names.length) io.err(`  ${what}: ${names.join(", ")}`);
        io.err("Review them, then run `checkpost pin --accept` to pin the new definitions.");
        return 1;
      }
      writeLock(lockPath, makeLock(tools));
      io.out(`Pinned ${tools.length} tools in ${lockPath}.`);
      return 0;
    } finally {
      await client.close();
    }
  }

  function approvals(): number {
    const store = openStore();
    store.expireStale();
    const pending = store.listApprovals("pending");
    if (pending.length === 0) io.out("Nothing is waiting for approval.");
    for (const a of pending) io.out(`${a.id}  ${a.agent}  ${a.tool} ${JSON.stringify(a.args)}\n          why: ${a.detail}\n          expires ${a.expires_at}`);
    store.close();
    return 0;
  }

  function answer(approve: boolean): number {
    const id = need(rest[0], `${approve ? "approve" : "reject"} needs an approval id`);
    const edit = opt.edit === undefined ? undefined : (jsonObject(opt.edit, "--edit") as Record<string, unknown>);
    const store = openStore();
    try {
      const row = store.decideApproval(id, { approve, by: opt.by ?? io.env.USER, note: opt.note, edit });
      io.out(`${row.id} ${row.status}${edit ? " with edited arguments" : ""}. The gateway picks this up on its next poll.`);
      return 0;
    } finally {
      store.close();
    }
  }

  function replay(): number {
    const store = openStore();
    try {
      if (!opt.run) {
        for (const r of store.listRuns()) io.out(`${r.id}  ${r.started_at}  ${r.agent}  ${r.mode}  ${store.listCalls(r.id).length} call(s)${r.ended_at ? "" : "  (open)"}`);
        return 0;
      }
      if (!store.getRun(opt.run)) throw new Error(`no run with id ${opt.run}`);
      for (const e of store.listAudit(opt.run)) io.out(`${String(e.seq).padStart(5)}  ${e.ts}  ${e.kind.padEnd(18)} ${e.body}`);
      const chain = store.verifyChain();
      if (!chain.ok) io.err("warning: the audit chain is broken; run `checkpost verify`");
      return chain.ok ? 0 : 1;
    } finally {
      store.close();
    }
  }

  function verify(): number {
    const store = openStore();
    const report = store.verifyChain();
    store.close();
    if (report.ok) return io.out(`Audit chain is intact: ${report.entries} entries, head ${report.head}`), 0;
    io.err(`Audit chain is BROKEN (${report.entries} entries):`);
    for (const p of report.problems) io.err(`  entry ${p.seq}: ${p.problem}`);
    return 1;
  }

  function explain(): number {
    const { policy } = loadPolicyFile(need(opt.policy, "--policy is required"));
    const call = { tool: need(opt.tool, "--tool is required"), args: jsonObject(opt.args ?? "{}", "--args") };
    const context = readContext(opt.context, io.env.CHECKPOST_CONTEXT);
    const given = readLookups(opt.lookup);
    const defined = planLookups(policy, call, context).map((l) => l.name);
    for (const name of Object.keys(given)) if (!defined.includes(name)) throw new Error(`--lookup ${name}: "${call.tool}" defines no lookup called "${name}"${defined.length ? ` (it defines ${defined.join(", ")})` : ""}`);
    const facts = { context, lookups: lookupFacts(policy, call, given, context) };
    const v = decide(policy, need(opt.agent, "--agent is required"), newRunState(), call, opt.changed ?? false, facts);
    io.out(`${v.decision.toUpperCase()}  reason: ${v.reason}  (check ${v.check} of 16)`);
    io.out(v.detail);
    if (v.check >= 8) for (const [name, l] of Object.entries(facts.lookups)) io.out(`lookup ${name}: ${l.ok ? JSON.stringify(l.result) : `failed, ${l.why}`}`);
    if (v.rule) io.out(`rule ${v.rule.index + 1} of ${call.tool}: then ${v.rule.then}`);
    if (v.budget) io.out(`budget ${v.budget.name}: used ${v.budget.used}, this call ${v.budget.value}, max ${v.budget.max}`);
    if (policy.mode === "shadow") io.out("The policy is in shadow mode: the call would be forwarded anyway.");
    return 0;
  }
}

function need<T>(value: T | undefined, message: string): T {
  if (value === undefined || value === "") throw new Error(message);
  return value;
}

/**
 * What the run is about. CHECKPOST_CONTEXT is one JSON object of strings; each --context is key=value and wins
 * over it. Anything else stops the command: a run must not start on context that was half understood.
 */
export function readContext(flags: string[] | undefined, env: string | undefined): Record<string, string> {
  const context: Record<string, string> = {};
  if (env !== undefined && env.trim() !== "") {
    for (const [key, value] of Object.entries(jsonObject(env, "CHECKPOST_CONTEXT"))) {
      if (typeof value !== "string") throw new Error(`CHECKPOST_CONTEXT must be a JSON object of strings ("${key}" is not a string)`);
      context[key] = value;
    }
  }
  for (const flag of flags ?? []) {
    const cut = flag.indexOf("=");
    if (cut <= 0) throw new Error(`--context must be key=value (got "${flag}")`);
    context[flag.slice(0, cut)] = flag.slice(cut + 1);
  }
  return context;
}

/** `--lookup name='<json>'`: the answer one lookup would get. An object is a result; null is a lookup that failed. */
function readLookups(flags: string[] | undefined): Record<string, unknown> {
  const given: Record<string, unknown> = {};
  for (const flag of flags ?? []) {
    const cut = flag.indexOf("=");
    if (cut <= 0) throw new Error(`--lookup must be name='<json object>' (got "${flag}")`);
    try {
      given[flag.slice(0, cut)] = JSON.parse(flag.slice(cut + 1));
    } catch {
      throw new Error(`--lookup ${flag.slice(0, cut)} is not valid JSON`);
    }
  }
  return given;
}

function jsonObject(text: string, flag: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error(`${flag} is not valid JSON`);
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`${flag} must be a JSON object`);
  return value as Record<string, unknown>;
}
