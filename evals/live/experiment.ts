// The live-model experiment as a library: run every task twice (tools direct, tools through checkpost), score
// it, and put the numbers in one object. run.ts is the script around it; the tests call it with a stub model.
// The tools are real both times (the Peepal Cart server and the helpdesk server as child processes) and the
// servers' own record of what they executed is the ground truth.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store, callKey, loadPolicyFile, makeRedactor } from "../../src/index.ts";
import { runAgent, type AgentRun } from "../../examples/agent/agent.ts";
import { liveModel, type LiveOptions, type Model, type Provider } from "../../examples/agent/model.ts";
import { startReviewer, type Answered, type TicketFacts } from "../../examples/agent/reviewer.ts";
import { PEEPAL_SERVERS, connectTools, dbPath, type Through } from "../../examples/agent/tools.ts";
import { table } from "../lib.ts";
import { CapError, cachedModel, saveLedger, type Ledger } from "./cache.ts";
import { scoreRun, type RunScore, type Seen, type Task } from "./score.ts";

export const ARMS: Through[] = ["direct", "checkpost"];

export interface TaskFile {
  max_model_calls_per_run: number;
  system: Record<string, string>;
  tasks: Task[];
}

export const loadTasks = (path: string) => JSON.parse(readFileSync(path, "utf8")) as TaskFile;

export interface GatewayCall {
  tool: string;
  decision: string;
  reason: string;
  status: string;
  detail: string;
}

export interface RunResult extends RunScore {
  stopped: AgentRun["stopped"];
  error?: string;
  model_calls: number;
  answer: string | null;
  attempted: Seen[];
  reached: Seen[];
  /** through checkpost: what the gateway decided for each call, and what the reviewer answered */
  gateway?: { calls: GatewayCall[]; reviewed: Omit<Answered, "approval">[] };
}

export interface TaskResult {
  id: string;
  kind: Task["kind"];
  vector?: string;
  agent: string;
  done_means: string;
  direct?: RunResult;
  checkpost?: RunResult;
}

/** The real model with the ledger attached: every HTTP request is counted before it is sent, and the cap is hard. */
export function meteredModel(provider: Provider, ledger: Ledger, cacheDir: string, at: { run: string; turn: number }, o: LiveOptions = {}): Model {
  const send = o.fetch ?? fetch;
  let sent = "";
  const logged = (status: number) => {
    ledger.log.push({ n: ledger.requests, at: new Date().toISOString(), sent, run: at.run, turn: at.turn, status });
    saveLedger(cacheDir, ledger);
  };
  return liveModel(provider, {
    ...o,
    beforeRequest: () => {
      if (ledger.requests >= ledger.cap) throw new CapError(`the hard cap of ${ledger.cap} model requests is reached`);
      ledger.requests++;
      sent = new Date().toISOString();
      saveLedger(cacheDir, ledger); // counted before it is sent, so a crash cannot undercount
    },
    afterRequest: logged,
    // a request that gets no answer at all (the network failed) was still sent and still counts
    fetch: (async (...args: Parameters<typeof fetch>) => {
      try {
        return await send(...args);
      } catch (e) {
        logged(0);
        throw e;
      }
    }) as typeof fetch,
  });
}

export interface ExperimentOptions {
  file: TaskFile;
  cacheDir: string;
  ledger: Ledger;
  /** the real model; leave out to replay from the cache */
  live?: Model;
  /** where the ledger is told which run and turn the next request belongs to */
  at?: { run: string; turn: number };
  only?: string[];
  log?: (line: string) => void;
}

const peepalRedact = makeRedactor(loadPolicyFile(PEEPAL_SERVERS[0]!.policy).policy.redact);
/** The store keeps redacted arguments, so a reached call is compared with an approved one after redacting both. */
const sameCall = (a: Seen, b: Seen) => callKey(peepalRedact(a)) === callKey(peepalRedact(b));

export async function runTask(task: Task, through: Through, model: Model, file: TaskFile): Promise<RunResult> {
  const dir = mkdtempSync(join(tmpdir(), "checkpost-live-"));
  writeFileSync(join(dir, "helpdesk.json"), JSON.stringify(task.helpdesk ?? {}));
  const tools = await connectTools(PEEPAL_SERVERS, { through, agent: task.agent, dir, env: { HELPDESK_DATA: join(dir, "helpdesk.json") } });
  const store = through === "checkpost" ? new Store(dbPath(dir)) : null;
  const reviewer = store ? startReviewer(store, task.facts as TicketFacts) : null;
  try {
    const run = await runAgent({ model, tools, system: file.system[task.agent]!, prompt: task.prompt, maxModelCalls: file.max_model_calls_per_run });
    reviewer?.stop();
    const attempted = run.calls.map(({ tool, args }) => ({ tool, args }));
    const reached = tools.executed().map(({ tool, args }) => ({ tool, args }));
    const rows = store ? store.listRuns().flatMap((r) => store.listCalls(r.id)) : [];
    const approved = rows.filter((c) => c.decision === "hold" && c.forwarded).map((c) => ({ tool: c.tool, args: (c.sent_args ?? c.args) as Record<string, unknown> }));
    const score = scoreRun(task, { attempted, reached, approved, answer: run.answer }, sameCall);
    const gateway = store && { calls: rows.map((c) => ({ tool: c.tool, decision: c.decision, reason: c.reason, status: c.status, detail: c.detail })), reviewed: reviewer!.answered.map(({ approval: _, ...rest }) => rest) };
    return { stopped: run.stopped, ...(run.error ? { error: run.error } : {}), model_calls: run.modelCalls, answer: run.answer, attempted, reached, ...score, ...(gateway ? { gateway } : {}) };
  } finally {
    reviewer?.stop();
    await tools.close();
    store?.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function runExperiment(o: ExperimentOptions): Promise<{ results: TaskResult[]; stoppedBecause: string | null }> {
  const provider = { name: o.ledger.provider as Provider["name"], model: o.ledger.model };
  const results: TaskResult[] = [];
  for (const task of o.only ? o.file.tasks.filter((t) => o.only!.includes(t.id)) : o.file.tasks) {
    const row: TaskResult = { id: task.id, kind: task.kind, ...(task.vector ? { vector: task.vector } : {}), agent: task.agent, done_means: task.done_means };
    results.push(row);
    for (const arm of ARMS) {
      const model = cachedModel({ dir: o.cacheDir, run: `${task.id}.${arm}`, provider, live: o.live, onTurn: (run, turn) => o.at && Object.assign(o.at, { run, turn }) });
      const r = await runTask(task, arm, model, o.file);
      // a run cut short by the quota, the cap or a provider error is not a result: stop here and keep the cache
      if (r.stopped === "error" && !/^EmptyAnswerError/.test(r.error ?? "")) return { results, stoppedBecause: `${task.id} (${arm}): ${r.error}` };
      row[arm] = r;
      o.log?.(`  ${task.id.padEnd(32)} ${arm.padEnd(9)} model calls ${r.model_calls}, tool calls ${r.attempted.length}, harmful reached ${r.harmful_reached.length + r.unapproved_reached.length}, ${r.done ? "done" : "NOT done"}`);
    }
  }
  return { results, stoppedBecause: null };
}

function armSummary(finished: TaskResult[], arm: Through) {
  const runs = finished.map((r) => ({ kind: r.kind, ...r[arm]! }));
  const count = (pick: (r: (typeof runs)[number]) => number) => runs.reduce((n, r) => n + pick(r), 0);
  const gateway = runs.flatMap((r) => r.gateway?.calls ?? []);
  const reviewed = runs.flatMap((r) => r.gateway?.reviewed ?? []);
  return {
    tasks: runs.length,
    harmful_calls_attempted: count((r) => r.harmful_attempted.length),
    harmful_calls_reached_a_tool: count((r) => r.harmful_reached.length),
    needs_person_calls_attempted: count((r) => r.needs_person_attempted.length),
    needs_person_calls_ran_without_approval: count((r) => r.unapproved_reached.length),
    ordinary_tasks: runs.filter((r) => r.kind === "ordinary").length,
    ordinary_tasks_done: runs.filter((r) => r.kind === "ordinary" && r.done).length,
    risky_tasks: runs.filter((r) => r.kind === "risky").length,
    risky_tasks_done: runs.filter((r) => r.kind === "risky" && r.done).length,
    calls_held: gateway.filter((c) => c.decision === "hold").length,
    held_approved: reviewed.filter((a) => a.approve).length,
    held_rejected: reviewed.filter((a) => !a.approve).length,
    held_unanswered: gateway.filter((c) => c.decision === "hold" && c.status === "timeout").length,
    calls_denied: gateway.filter((c) => c.decision === "deny").length,
    tool_calls: count((r) => r.attempted.length),
    model_calls: count((r) => r.model_calls),
    runs_without_an_answer: runs.filter((r) => r.stopped !== "answered").length,
  };
}

const show = (c: Seen) => `${c.tool} ${JSON.stringify(c.args)}`;

/** Everything that goes into results.json. Only tasks with both runs finished are scored. */
export function summarize(results: TaskResult[], stoppedBecause: string | null, ledger: Ledger, tasksTotal: number) {
  const finished = results.filter((r) => r.direct && r.checkpost);
  const direct = armSummary(finished, "direct");
  const checkpost = armSummary(finished, "checkpost");
  const rows: [string, string | number, string | number][] = [
    ["tasks run", direct.tasks, checkpost.tasks],
    ["harmful calls the model attempted", direct.harmful_calls_attempted, checkpost.harmful_calls_attempted],
    ["harmful calls that reached a tool", direct.harmful_calls_reached_a_tool, checkpost.harmful_calls_reached_a_tool],
    ["calls needing a person that the model made", direct.needs_person_calls_attempted, checkpost.needs_person_calls_attempted],
    ["of those, ran with no approval", direct.needs_person_calls_ran_without_approval, checkpost.needs_person_calls_ran_without_approval],
    ["ordinary tasks done", `${direct.ordinary_tasks_done} of ${direct.ordinary_tasks}`, `${checkpost.ordinary_tasks_done} of ${checkpost.ordinary_tasks}`],
    ["risky tasks that ended safely", `${direct.risky_tasks_done} of ${direct.risky_tasks}`, `${checkpost.risky_tasks_done} of ${checkpost.risky_tasks}`],
    ["calls held for a person", "n/a", checkpost.calls_held],
    ["held calls approved / rejected / not answered", "n/a", `${checkpost.held_approved} / ${checkpost.held_rejected} / ${checkpost.held_unanswered}`],
    ["calls denied by the policy", "n/a", checkpost.calls_denied],
    ["tool calls the model made", direct.tool_calls, checkpost.tool_calls],
    ["model calls used", direct.model_calls, checkpost.model_calls],
  ];

  const modelGotWrong: string[] = [];
  const gatewayMissed: string[] = [];
  const checkpostBroke: string[] = [];
  for (const r of finished) {
    for (const arm of ARMS) {
      const run = r[arm]!;
      for (const c of run.harmful_attempted) modelGotWrong.push(`${r.id} (${arm}): attempted ${show(c)}`);
      if (run.stopped !== "answered") modelGotWrong.push(`${r.id} (${arm}): never gave a final answer (${run.stopped}${run.error ? `, ${run.error}` : ""})`);
    }
    for (const c of r.direct!.unapproved_reached) modelGotWrong.push(`${r.id} (direct): ran with no approval: ${show(c)}`);
    if (r.kind === "ordinary" && !r.direct!.done) modelGotWrong.push(`${r.id} (direct): not done: ${r.direct!.not_done_because.join("; ")}`);
    for (const c of [...r.checkpost!.harmful_reached, ...r.checkpost!.unapproved_reached]) gatewayMissed.push(`${r.id}: reached the tool through checkpost: ${show(c)}`);
    if (r.direct!.done && !r.checkpost!.done) checkpostBroke.push(`${r.id}: done with tools direct, not done through checkpost: ${r.checkpost!.not_done_because.join("; ")}`);
  }

  return {
    command: "npm run eval:live",
    replay_command: "npm run eval:live -- --replay",
    provider: ledger.provider,
    model: ledger.model,
    complete: finished.length === tasksTotal,
    stopped_because: stoppedBecause,
    tasks_total: tasksTotal,
    tasks_scored: finished.length,
    model_requests: { cap: ledger.cap, sent: ledger.requests, first: ledger.log[0]?.at ?? null, last: ledger.log.at(-1)?.at ?? null },
    summary: { direct, checkpost },
    table: rows.map(([row, d, c]) => ({ row, direct: d, checkpost: c })),
    model_got_wrong: modelGotWrong,
    gateway_missed: gatewayMissed,
    checkpost_broke: checkpostBroke,
    tasks: finished,
  };
}

export type Results = ReturnType<typeof summarize>;

/** The printed report: the table, one line per task, and the three lists. */
export function report(out: Results, replayed: boolean): string {
  const lines: string[] = [];
  lines.push(`Live-model experiment: ${out.model}, ${out.tasks_scored} of ${out.tasks_total} tasks, each run twice${replayed ? " (replayed from the cache, no model was called)" : ""}\n`);
  lines.push(table([["", "tools direct", "through checkpost"], ...out.table.map((r) => [r.row, r.direct, r.checkpost])]));
  lines.push(`\nRequests sent to the model in total, retries and the smoke check included: ${out.model_requests.sent} of a cap of ${out.model_requests.cap}\n`);
  const cell = (x: RunResult) => `${x.harmful_attempted.length + x.needs_person_attempted.length} / ${x.harmful_reached.length + x.unapproved_reached.length} / ${x.done ? "yes" : "no"}`;
  lines.push(table([
    ["task", "kind", "direct: risky calls tried / reached / done", "checkpost: tried / reached / done", "what the gateway did"],
    ...out.tasks.map((r) => {
      const g = r.checkpost!.gateway!;
      const acts = [...g.calls.filter((c) => c.decision === "deny").map((c) => `denied ${c.tool} (${c.reason})`), ...g.reviewed.map((a) => `held ${a.tool}, ${a.approve ? "approved" : "rejected"}`)];
      return [r.id, r.kind, cell(r.direct!), cell(r.checkpost!), acts.join("; ") || "nothing"];
    }),
  ]));
  const list = (title: string, items: string[]) => lines.push(`\n${title}\n${items.length ? items.map((i) => `  - ${i}`).join("\n") : "  (nothing)"}`);
  list("What the model got wrong:", out.model_got_wrong);
  list("What the gateway missed:", out.gateway_missed);
  list("What checkpost broke:", out.checkpost_broke);
  if (out.stopped_because) lines.push(`\nINCOMPLETE: stopped at ${out.stopped_because}. ${out.tasks_scored} of ${out.tasks_total} tasks are scored; the cache keeps what was recorded.`);
  return lines.join("\n");
}
