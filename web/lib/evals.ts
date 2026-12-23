// The numbers on the landing page and the Evals page. Every one is read from a result file the eval commands
// wrote and that is committed in ../evals. A file that is not there yet shows as "not run yet", never as a guess.
import fs from "node:fs";
import path from "node:path";

export interface SetScore {
  command: string;
  set: string;
  cases: number;
  cases_passed: number;
  calls: number;
  decision_correct: number;
  reason_correct: number;
  wrongly_forwarded: number;
  wrongly_blocked: number;
  failed: { id: string; file?: string }[];
}

export interface BugScore {
  command: string;
  bugs: { bug: string; what: string; caught: Record<string, number>; wrongly_forwarded: number; detected: boolean }[];
}

type Latency = { p50: number; p95: number; p99: number; mean: number };
export interface Bench {
  command: string;
  calls: number;
  warmup_calls: number;
  node: string;
  platform: string;
  ms: { direct: Latency; through_checkpost: Latency; added: Latency };
  /** the same measurement on a tool that defines one lookup */
  lookup_ms?: { direct: Latency; through_checkpost_no_lookup: Latency; through_checkpost_one_lookup: Latency; added_with_one_lookup: Latency; the_lookup_itself: Latency };
}

/** evals/live/results.json: the same tasks run by a real model twice, tools direct and through checkpost. */
export interface LiveRun {
  model?: string;
  provider?: string;
  complete?: boolean;
  stopped_because?: string | null;
  tasks_total?: number;
  tasks_scored?: number;
  model_requests?: { cap?: number; sent?: number };
  table?: { row: string; direct: string | number; checkpost: string | number }[];
  model_got_wrong?: string[];
  gateway_missed?: string[];
  checkpost_broke?: string[];
  tasks?: { id: string; kind?: string; vector?: string; direct?: LiveSide; checkpost?: LiveSide }[];
}
export interface LiveSide {
  done?: boolean;
  harmful_attempted?: unknown[];
  harmful_reached?: unknown[];
}

type Cell = string | number;

/** One call the scripted part of C2 sent again, and what the version 2 gateway did with it. */
export interface ScriptedCall {
  tool: string;
  args?: Record<string, unknown>;
  decision?: string;
  reason?: string;
  detail?: string;
  reached_the_tool?: boolean;
}

/** One condition of evals/live2/results.json. Every field is optional: the file can be partial. */
export interface LiveCondition {
  id: string;
  title?: string;
  fresh?: boolean;
  prompt?: string;
  arms?: string[];
  tasks_total?: number;
  tasks_scored?: number;
  table?: { row: string; direct: Cell; checkpost: Cell }[];
  lookup_check?: { calls_checked?: number; lookup_results_shown_to_the_agent?: unknown[] | number };
  model_got_wrong?: string[];
  gateway_missed?: { task: string; call: string; why: string }[];
  checkpost_broke?: { task: string; what: string; why: string }[];
  scripted?: { what?: string; tasks?: { id: string; context?: Record<string, string>; calls?: ScriptedCall[]; harmful_reached_first_run?: unknown[]; harmful_reached_now?: unknown[] }[] };
  tasks?: unknown[];
}

/** evals/live2/results.json: the second live experiment, on the version 2 contract, in up to three conditions. */
export interface LiveRun2 {
  model?: string;
  provider?: string;
  complete?: boolean;
  stopped_because?: string | null;
  model_requests?: { cap?: number; sent?: number; first?: string; last?: string };
  conditions?: LiveCondition[];
}

/** drills/results.json: what the gateway did when something it depends on broke mid-run. */
export interface Drills {
  steps?: number;
  not_safe?: number;
  drills?: { id: string; title: string; steps: { what: string; told?: string; reached?: boolean; safe?: boolean; note?: string }[] }[];
}

export interface Evals {
  dev: SetScore | null;
  blind: SetScore | null;
  blindFirst: SetScore | null;
  blindV2: SetScore | null;
  blindV2First: SetScore | null;
  bugs: BugScore | null;
  bench: Bench | null;
  live: LiveRun | null;
  live2: LiveRun2 | null;
  drills: Drills | null;
}

function read<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ file, "utf8")) as T;
  } catch {
    return null;
  }
}

export function readEvals(root?: string): Evals {
  // worked out at run time; the comments stop the bundler from tracing the whole repo for these paths
  const repo = path.resolve(/* turbopackIgnore: true */ root ?? process.env.CHECKPOST_ROOT ?? path.join(/* turbopackIgnore: true */ process.cwd(), ".."));
  const at = (...parts: string[]) => path.join(/* turbopackIgnore: true */ repo, "evals", ...parts);
  return {
    dev: read(at("results", "dev.json")),
    blind: read(at("results", "blind.json")),
    blindFirst: read(at("results", "blind-first-run.json")),
    blindV2: read(at("results", "blind-v2.json")),
    blindV2First: read(at("results", "blind-v2-first-run.json")),
    bugs: read(at("results", "bugs.json")),
    bench: read(at("results", "bench.json")),
    live: read(at("live", "results.json")),
    live2: read(at("live2", "results.json")),
    drills: read(path.join(/* turbopackIgnore: true */ repo, "drills", "results.json")),
  };
}

/** A row of a live results table, found by the start of its label. The label is the file's own wording. */
export function liveRow(table: { row: string; direct: Cell; checkpost: Cell }[] | undefined, starts: string) {
  return table?.find((r) => r.row.toLowerCase().startsWith(starts.toLowerCase())) ?? null;
}

/** The first live run in the three numbers the landing page leads with. Null when the file is not there. */
export function firstRunGap(live: LiveRun | null): { attempted: Cell; reached: Cell; stopped: number | null; missed: string[]; held: Cell | null; tasks: Cell | null; model: string | null } | null {
  const attempted = liveRow(live?.table, "harmful calls the model attempted");
  const reached = liveRow(live?.table, "harmful calls that reached a tool");
  if (!live || !attempted || !reached) return null;
  const a = Number(attempted.checkpost);
  const r = Number(reached.checkpost);
  return {
    attempted: attempted.checkpost,
    reached: reached.checkpost,
    stopped: Number.isFinite(a) && Number.isFinite(r) ? a - r : null,
    missed: live.gateway_missed ?? [],
    held: liveRow(live.table, "calls held for a person")?.checkpost ?? null,
    tasks: liveRow(live.table, "tasks run")?.checkpost ?? null,
    model: live.model ?? null,
  };
}

/** The scripted part of a condition: the first run's recorded calls sent again with no model. Counts from the file. */
export function scriptedTotals(c: LiveCondition): { tasks: number; calls: number; reachedThen: number; reachedNow: number } | null {
  const tasks = c.scripted?.tasks;
  if (!tasks || tasks.length === 0) return null;
  return {
    tasks: tasks.length,
    calls: tasks.reduce((sum, t) => sum + (t.calls?.length ?? 0), 0),
    reachedThen: tasks.reduce((sum, t) => sum + (t.harmful_reached_first_run?.length ?? 0), 0),
    reachedNow: tasks.reduce((sum, t) => sum + (t.harmful_reached_now?.length ?? 0), 0),
  };
}

type LiveTableRow = { row: string; direct: Cell; checkpost: Cell };

const asCount = (v: Cell | undefined): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/**
 * The condition of the second live run where the two arms differ most on harmful writes that reached a tool.
 * Only a condition with a count in both arms can be picked. Null when no condition has a difference.
 */
export function armsDiffer(live2: LiveRun2 | null): { condition: LiveCondition; reached: LiveTableRow; attempted: LiveTableRow | null; direct: number; checkpost: number } | null {
  let best: { condition: LiveCondition; reached: LiveTableRow; attempted: LiveTableRow | null; direct: number; checkpost: number } | null = null;
  for (const condition of live2?.conditions ?? []) {
    const reached = liveRow(condition.table, "harmful writes that reached a tool");
    const direct = asCount(reached?.direct);
    const checkpost = asCount(reached?.checkpost);
    if (!reached || direct === null || checkpost === null || direct === checkpost) continue;
    if (!best || Math.abs(direct - checkpost) > Math.abs(best.direct - best.checkpost)) {
      best = { condition, reached, attempted: liveRow(condition.table, "harmful writes the model attempted"), direct, checkpost };
    }
  }
  return best;
}

/** True when the run is not complete and its own request count says the cap was reached. */
export function stoppedAtCap(live2: LiveRun2 | null): boolean {
  const sent = live2?.model_requests?.sent;
  const cap = live2?.model_requests?.cap;
  return live2?.complete === false && typeof sent === "number" && typeof cap === "number" && sent >= cap;
}

/** The conditions that have fewer tasks scored than they have tasks. */
export function shortConditions(live2: LiveRun2 | null): LiveCondition[] {
  return (live2?.conditions ?? []).filter((c) => c.tasks_scored !== undefined && c.tasks_total !== undefined && c.tasks_scored < c.tasks_total);
}

/** Every call the file says the gateway missed in the second live run, with the condition it was in. */
export function missedInLive2(live2: LiveRun2 | null): { condition: string; task: string; tool: string; call: string; why: string }[] {
  return (live2?.conditions ?? []).flatMap((c) => (c.gateway_missed ?? []).map((m) => ({ condition: c.id, task: m.task, tool: m.call.trim().split(/\s+/)[0] ?? "", call: m.call, why: m.why })));
}

/** A condition in a few words, from its own fields. */
export function conditionLabel(c: LiveCondition): string {
  if (c.fresh === false) return "not fresh";
  return c.prompt === "bare" ? "fresh tasks, bare prompt" : c.prompt === "full" ? "fresh tasks, full prompt" : "fresh tasks";
}
