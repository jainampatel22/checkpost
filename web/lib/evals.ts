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

export interface Evals {
  dev: SetScore | null;
  blind: SetScore | null;
  blindFirst: SetScore | null;
  bugs: BugScore | null;
  bench: Bench | null;
  /** the live-model experiment; its shape belongs to the script that writes it */
  live: Record<string, unknown> | null;
}

function read<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
}

export function readEvals(repo = path.resolve(process.env.CHECKPOST_ROOT ?? path.join(process.cwd(), ".."))): Evals {
  const results = path.join(repo, "evals", "results");
  return {
    dev: read(path.join(results, "dev.json")),
    blind: read(path.join(results, "blind.json")),
    blindFirst: read(path.join(results, "blind-first-run.json")),
    bugs: read(path.join(results, "bugs.json")),
    bench: read(path.join(results, "bench.json")),
    live: read(path.join(repo, "evals", "live", "results.json")),
  };
}
