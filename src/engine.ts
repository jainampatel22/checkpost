// The decision. A pure function of the policy, the agent, what already happened in the run, and the call.
// The checks run in the order of the table in docs/POLICY.md and the first one that fires decides.
import { bug } from "./bugs.ts";
import { evaluate, readPath } from "./conditions.ts";
import { has, patternMatches, type Budget, type Policy, type Rule, type Tool } from "./policy.ts";

export type Decision = "allow" | "hold" | "deny";
export type Reason =
  | "unknown_agent" | "unknown_tool" | "not_allowed" | "tool_changed" | "step_cap" | "repeat_cap"
  | "bad_arguments" | "rule" | "spend_cap" | "budget" | "irreversible_default" | "effect_default";

export interface Call {
  tool: string;
  args: Record<string, unknown>;
}

/** What already happened in this run. Plain data, so it can be stored, sent or rebuilt. */
export interface RunState {
  /** calls made so far, whatever their decision */
  steps: number;
  /** how many times each exact call was attempted, keyed by callKey() */
  repeats: Record<string, number>;
  /** cost of forwarded calls so far */
  spend: number;
  /** amount used per budget name. For `per: day` budgets this includes earlier runs of the same day. */
  usage: Record<string, number>;
}

export interface Verdict {
  decision: Decision;
  reason: Reason;
  /** one plain sentence for the log and for the agent */
  detail: string;
  /** which row of the table decided (1 to 14) */
  check: number;
  /** the rule that decided, when reason is "rule" */
  rule?: { index: number; then: Rule["then"]; reason?: string };
  /** the budget that was over, when reason is "budget" */
  budget?: { name: string; used: number; value: number; max: number };
}

export function newRunState(usage: Record<string, number> = {}): RunState {
  return { steps: 0, repeats: {}, spend: 0, usage: { ...usage } };
}

/** JSON with sorted keys, so `{a, b}` and `{b, a}` are the same call. Values are left exactly as sent. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export function callKey(call: Call): string {
  return `${call.tool}\n${canonical(call.args)}`;
}

/** Money (cost, max_spend, budget values and budget max) is counted in millionths, so 0.1 + 0.2 is exactly 0.3. */
const millionths = (amount: number) => Math.round(amount * 1_000_000);
export const addMoney = (a: number, b: number) => (millionths(a) + millionths(b)) / 1_000_000;

function deny(check: number, reason: Reason, detail: string, extra: Partial<Verdict> = {}): Verdict {
  return { decision: "deny", reason, detail, check, ...extra };
}

/** All 14 checks, in order. */
export function decide(policy: Policy, agent: string, state: RunState, call: Call, toolChanged = false): Verdict {
  if (!has(policy.agents, agent)) return deny(1, "unknown_agent", `Agent "${agent}" is not in the policy.`);
  if (!has(policy.tools, call.tool)) return deny(2, "unknown_tool", `Tool "${call.tool}" is not in the policy.`);
  if (!policy.agents[agent]!.tools.some((p) => patternMatches(p, call.tool))) {
    return deny(3, "not_allowed", `Agent "${agent}" may not use "${call.tool}".`);
  }
  if (toolChanged) return deny(4, "tool_changed", `The definition of "${call.tool}" changed since it was pinned.`);

  const { max_steps, max_repeat } = policy.limits;
  if (max_steps !== undefined && state.steps + 1 > max_steps) {
    return deny(5, "step_cap", `This is call ${state.steps + 1} of the run and the cap is ${max_steps}.`);
  }
  const earlier = state.repeats[callKey(call)] ?? 0;
  if (max_repeat !== undefined && earlier >= max_repeat + (bug("repeat_off_by_one") ? 1 : 0)) {
    return deny(6, "repeat_cap", `The same call was already made ${earlier} times in this run and the cap is ${max_repeat}.`);
  }
  return checkArguments(policy, state, call) ?? fromRules(policy.tools[call.tool]!, call);
}

/**
 * Checks 7 to 10: bad arguments, a deny rule, the spend cap, the budgets. Returns the deny, or null when the call
 * passes. Used on every call, and again when a person approves a held call (with the edited arguments, if any).
 */
export function checkArguments(policy: Policy, state: RunState, call: Call): Verdict | null {
  const tool = policy.tools[call.tool]!;
  const budgets = policy.budgets.filter((b) => b.tool === call.tool);

  for (const [index, rule] of tool.rules.entries()) {
    for (const cond of rule.when) {
      const e = evaluate(cond, call.args);
      if (!e.ok) return deny(7, "bad_arguments", `Rule ${index + 1} of "${call.tool}" cannot be checked: ${e.problem}.`);
    }
  }
  for (const b of budgets) {
    if (budgetValue(b, call.args) === null) {
      return deny(7, "bad_arguments", `Budget "${b.name}" needs "${b.field}" to be a number, zero or above.`);
    }
  }

  const winner = strictest(tool.rules, call.args);
  if (winner?.then === "deny") return deny(8, "rule", winner.reason ?? `A rule of "${call.tool}" denies this call.`, { rule: winner });

  return checkCaps(policy, state, call);
}

/** Checks 9 and 10 alone. These are the ones that can change while a held call waits for a person. */
export function checkCaps(policy: Policy, state: RunState, call: Call): Verdict | null {
  const { max_spend } = policy.limits;
  const cost = policy.tools[call.tool]?.cost ?? 0;
  if (max_spend !== undefined && millionths(state.spend) + millionths(cost) > millionths(max_spend)) {
    return deny(9, "spend_cap", `This run has spent ${state.spend} and this call costs ${cost}; the cap is ${max_spend}.`);
  }
  for (const b of policy.budgets.filter((b) => b.tool === call.tool)) {
    const used = state.usage[b.name] ?? 0;
    const value = budgetValue(b, call.args) ?? 0;
    if (millionths(used) + millionths(value) > millionths(b.max)) {
      return deny(10, "budget", `Budget "${b.name}" has used ${used} of ${b.max} per ${b.per}; this call adds ${value}.`, {
        budget: { name: b.name, used, value, max: b.max },
      });
    }
  }
  return null;
}

/** Checks 11 to 14. Only reached when nothing above denied the call. */
function fromRules(tool: Tool, call: Call): Verdict {
  const winner = strictest(tool.rules, call.args);
  if (winner) {
    const detail = winner.reason ?? `A rule of "${call.tool}" says ${winner.then}.`;
    return { decision: winner.then as Decision, reason: "rule", detail, check: winner.then === "hold" ? 11 : 12, rule: winner };
  }
  if (tool.effect === "irreversible") {
    return { decision: "hold", reason: "irreversible_default", detail: `"${call.tool}" cannot be undone and no rule matched, so a person decides.`, check: 13 };
  }
  return { decision: "allow", reason: "effect_default", detail: `No rule matched and "${call.tool}" is a ${tool.effect} tool.`, check: 14 };
}

const STRICTNESS = { deny: 3, hold: 2, allow: 1 } as const;

/** Every rule is evaluated; of the ones that match, deny beats hold beats allow. Ties go to the earlier rule. */
function strictest(rules: Rule[], args: unknown): Verdict["rule"] | undefined {
  let winner: Verdict["rule"];
  for (const [index, rule] of rules.entries()) {
    const matches = rule.when.every((cond) => {
      const e = evaluate(cond, args);
      return e.ok && e.result;
    });
    if (!matches) continue;
    const found = { index, then: rule.then, ...(rule.reason ? { reason: rule.reason } : {}) };
    if (bug("first_match")) return found;
    if (!winner || STRICTNESS[rule.then] > STRICTNESS[winner.then]) winner = found;
  }
  return winner;
}

/** The amount a call adds to a budget: a finite number, zero or above. null when it is anything else. */
export function budgetValue(budget: Budget, args: unknown): number | null {
  const at = readPath(args, budget.field);
  const v = at.found ? at.value : null;
  if (typeof v !== "number" || !Number.isFinite(v)) return null;
  if (v < 0 && !bug("negative_budget")) return null;
  return v;
}

/** The run after one more attempt, whatever was decided. Steps and repeats count every attempt. */
export function afterAttempt(state: RunState, call: Call): RunState {
  const key = callKey(call);
  return { ...state, steps: state.steps + 1, repeats: { ...state.repeats, [key]: (state.repeats[key] ?? 0) + 1 } };
}

/**
 * The run after a call reached the real tool. Spend and budgets count forwarded calls only. `verdict` is what the
 * engine said about the call (in shadow mode a denied call is forwarded too, and still counts).
 */
export function afterForward(policy: Policy, state: RunState, call: Call, verdict: Verdict): RunState {
  if (!has(policy.tools, call.tool)) return state; // only possible in shadow mode: nothing to count
  if (bug("shadow_no_count") && policy.mode === "shadow" && verdict.decision !== "allow") return state;
  const usage = { ...state.usage };
  if (!(bug("budget_skips_approved") && verdict.decision === "hold")) {
    for (const b of policy.budgets.filter((b) => b.tool === call.tool)) {
      usage[b.name] = addMoney(usage[b.name] ?? 0, budgetValue(b, call.args) ?? 0);
    }
  }
  return { ...state, spend: addMoney(state.spend, policy.tools[call.tool]!.cost), usage };
}
