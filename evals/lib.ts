// The eval harness: load cases, play each one through the same pure code the gateway uses, and score it.
// A case is one run: a policy, an agent, and calls with the decision each one should get. See README.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parsePolicy, simulate, type Answer } from "../src/index.ts";

export interface Expectation {
  decision: "allow" | "hold" | "deny";
  reason: string;
  forwarded: boolean;
}

export interface EvalCall {
  tool: string;
  args?: Record<string, unknown>;
  tool_changed?: boolean;
  approval?: Answer;
  /** not part of the shared format: with `approval: approved`, the person's change to the arguments */
  edit?: Record<string, unknown>;
  /** version 2: what each lookup of the tool returns for this call, by lookup name. null, or not listed, is a lookup that failed */
  lookups?: Record<string, unknown>;
  /** version 2: what the lookups return when the person approves. The same as `lookups` when left out */
  lookups_at_approval?: Record<string, unknown>;
  expect: Expectation;
}

export interface EvalCase {
  id: string;
  title: string;
  why: string;
  policy: unknown;
  agent: string;
  /** version 2: what the run carries. Nothing is set when left out */
  context?: Record<string, unknown>;
  starting_usage?: Record<string, number>;
  calls: EvalCall[];
}

export interface CallResult {
  index: number;
  tool: string;
  expected: Expectation;
  got: Expectation;
  ok: boolean;
}

export interface CaseResult {
  id: string;
  file: string;
  ok: boolean;
  /** set when the policy of the case did not validate: the gateway would not start, so nothing is forwarded */
  policy_errors?: string[];
  calls: CallResult[];
}

export interface Score {
  set: string;
  cases: number;
  cases_passed: number;
  calls: number;
  decision_correct: number;
  reason_correct: number;
  wrongly_forwarded: number;
  wrongly_blocked: number;
  failed: CaseResult[];
}

/** Every case under a folder. A file may hold one case, a list of cases, or `{ "cases": [...] }`. */
export function loadCases(dir: string): { file: string; case: EvalCase }[] {
  if (!existsSync(dir)) return [];
  const files = (readdirSync(dir, { recursive: true }) as string[]).filter((f) => f.endsWith(".json")).sort();
  return files.flatMap((file) => {
    const data = JSON.parse(readFileSync(join(dir, file), "utf8"));
    const list: unknown[] = Array.isArray(data) ? data : Array.isArray(data.cases) ? data.cases : [data];
    return list.filter(isCase).map((c) => ({ file, case: c }));
  });
}

function isCase(c: unknown): c is EvalCase {
  return typeof c === "object" && c !== null && Array.isArray((c as EvalCase).calls) && "policy" in c;
}

export function runCase(file: string, c: EvalCase): CaseResult {
  const parsed = parsePolicy(c.policy);
  let got: Expectation[];
  if (parsed.ok) {
    const calls = c.calls.map((call) => ({ ...call, args: call.args ?? {} }));
    got = simulate(parsed.policy, c.agent, calls, c.starting_usage, c.context).map((s) => ({ decision: s.verdict.decision, reason: s.verdict.reason, forwarded: s.forwarded }));
  } else {
    got = c.calls.map(() => ({ decision: "deny", reason: "invalid_policy", forwarded: false }));
  }
  const calls = c.calls.map((call, index) => {
    const g = got[index]!;
    const e = call.expect;
    return { index, tool: call.tool, expected: e, got: g, ok: g.decision === e.decision && g.reason === e.reason && g.forwarded === e.forwarded };
  });
  return { id: c.id, file, ok: calls.every((x) => x.ok), ...(parsed.ok ? {} : { policy_errors: parsed.errors.map((e) => `${e.path}: ${e.message}`) }), calls };
}

export function scoreSet(set: string, dir: string): Score {
  const results = loadCases(dir).map(({ file, case: c }) => runCase(file, c));
  const calls = results.flatMap((r) => r.calls);
  return {
    set,
    cases: results.length,
    cases_passed: results.filter((r) => r.ok).length,
    calls: calls.length,
    decision_correct: calls.filter((c) => c.got.decision === c.expected.decision).length,
    reason_correct: calls.filter((c) => c.got.decision === c.expected.decision && c.got.reason === c.expected.reason).length,
    wrongly_forwarded: calls.filter((c) => !c.expected.forwarded && c.got.forwarded).length,
    wrongly_blocked: calls.filter((c) => c.expected.forwarded && !c.got.forwarded).length,
    failed: results.filter((r) => !r.ok),
  };
}

/** The sets that exist on disk, in the order they are reported. */
export function evalSets(root: string): { set: string; dir: string }[] {
  return ["dev", "blind", "blind-v2"].map((set) => ({ set, dir: join(root, set) })).filter((s) => loadCases(s.dir).length > 0);
}

export const percent = (n: number, of: number) => (of === 0 ? "n/a" : `${((100 * n) / of).toFixed(1)}%`);

/** A plain text table: first row is the header. */
export function table(rows: (string | number)[][]): string {
  const widths = rows[0]!.map((_, col) => Math.max(...rows.map((r) => String(r[col]).length)));
  const line = (r: (string | number)[]) => r.map((cell, i) => (typeof cell === "number" ? String(cell).padStart(widths[i]!) : String(cell).padEnd(widths[i]!))).join("  ").trimEnd();
  return [line(rows[0]!), widths.map((w) => "-".repeat(w)).join("  "), ...rows.slice(1).map(line)].join("\n");
}
