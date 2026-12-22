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
  bugs: BugScore | null;
  bench: Bench | null;
  live: LiveRun | null;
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
    bugs: read(at("results", "bugs.json")),
    bench: read(at("results", "bench.json")),
    live: read(at("live", "results.json")),
    drills: read(path.join(/* turbopackIgnore: true */ repo, "drills", "results.json")),
  };
}
