// The decision. A pure function of the policy, the agent, what already happened in the run, the call, and the
// facts that came with it: the run's context and the results of the tool's lookups. The gateway fetches the
// facts; nothing here does I/O.
// The checks run in the order of the table in docs/POLICY.md and the first one that fires decides.
import { bug } from "./bugs.ts";
import { clean, evaluate, locate, readPath, setContext, type Scope } from "./conditions.ts";
import { has, patternMatches, splitPath, type Budget, type Policy, type Rule } from "./policy.ts";

export type Decision = "allow" | "hold" | "deny";
export type Reason =
  | "unknown_agent" | "unknown_tool" | "not_allowed" | "tool_changed" | "step_cap" | "repeat_cap"
  | "no_context" | "lookup_failed" | "bad_arguments" | "rule" | "spend_cap" | "budget" | "irreversible_default" | "effect_default";

export interface Call {
  tool: string;
  args: Record<string, unknown>;
}

/** What one lookup came back with: the JSON object the looked-up tool returned, or why there is none. */
export type LookupOutcome = { ok: true; result: Record<string, unknown> } | { ok: false; why: string };

/** What a decision may read besides the policy, the run so far and the call. Plain data. */
export interface Facts {
  /** the run's context: named strings given by the program that started the run */
  context?: Record<string, unknown>;
  /** the outcome of each lookup the tool defines, by lookup name. One that is not listed counts as failed. */
  lookups?: Record<string, LookupOutcome>;
}

/** One lookup of a tool, ready to be made: the tool to call and its arguments, or why it cannot be made. */
export type PlannedLookup = { name: string; tool: string } & ({ ok: true; args: Record<string, string | number | boolean> } | { ok: false; why: string });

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
  /** which row of the table decided (1 to 16) */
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

/** All 16 checks, in order. */
export function decide(policy: Policy, agent: string, state: RunState, call: Call, toolChanged = false, facts: Facts = {}): Verdict {
  return beforeLookups(policy, agent, state, call, toolChanged, facts.context) ?? checkArguments(policy, state, call, facts) ?? fromRules(policy, call, facts);
}

/**
 * Checks 1 to 7: everything that is known before a lookup is made. Returns the deny, or null when the call passes.
 * The gateway makes the tool's lookups only when this returns null.
 */
export function beforeLookups(policy: Policy, agent: string, state: RunState, call: Call, toolChanged = false, context: Facts["context"] = {}): Verdict | null {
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
  const missing = missingContext(policy, agent, context);
  if (missing.length > 0 && !bug("context_not_required")) {
    return deny(7, "no_context", `This run does not carry ${missing.map((k) => `"${k}"`).join(", ")}, and agent "${agent}" needs ${missing.length === 1 ? "it" : "them"} on every run.`);
  }
  return null;
}

/** The context keys the agent's runs must carry that this run does not. An empty value counts as not set. */
export function missingContext(policy: Policy, agent: string, context: Facts["context"] = {}): string[] {
  const carried = setContext(context);
  return (policy.agents[agent]?.context ?? []).filter((key) => !has(carried, key));
}

/**
 * The lookups a call of this tool needs, in the order they are written, with their arguments filled in from the
 * call and the run's context. One whose `from` path is missing, null, or not a string, number or boolean cannot
 * be made. Making them is the gateway's job; this only says what to ask.
 */
export function planLookups(policy: Policy, call: Call, context: Facts["context"] = {}): PlannedLookup[] {
  const lookups = policy.tools[call.tool]?.lookups ?? {};
  const scope: Scope = { version: policy.version, context };
  return Object.entries(lookups).map(([name, lookup]): PlannedLookup => {
    const args: Record<string, string | number | boolean> = {};
    for (const [key, source] of Object.entries(lookup.args)) {
      if (source.from === undefined) {
        args[key] = source.value!;
        continue;
      }
      const at = locate(source.from, call.args, scope);
      const usable = at.found && (typeof at.value === "string" || typeof at.value === "boolean" || (typeof at.value === "number" && Number.isFinite(at.value)));
      if (!usable) return { name, tool: lookup.tool, ok: false, why: `its argument "${key}" comes from ${source.from}, which is ${at.found ? "not a string, a number or a boolean" : "missing"}` };
      // nothing can be looked up by an empty id, so a string that is empty once cleaned is not asked about
      if (typeof at.value === "string" && clean(at.value) === "") return { name, tool: lookup.tool, ok: false, why: `its argument "${key}" comes from ${source.from}, which is empty` };
      args[key] = at.value as string | number | boolean;
    }
    if (bug("lookup_rules_applied") && wouldBeDenied(policy, { tool: lookup.tool, args })) {
      return { name, tool: lookup.tool, ok: false, why: `the rules of "${lookup.tool}" do not let this call through` };
    }
    return { name, tool: lookup.tool, ok: true, args };
  });
}

/** Seeded bug only: judge a lookup by the rules of the tool it calls, as if the agent had made the call. */
function wouldBeDenied(policy: Policy, call: Call): boolean {
  const rules = policy.tools[call.tool]!.rules;
  const scope: Scope = { version: policy.version };
  return rules.some((rule) => rule.when.some((cond) => !evaluate(cond, call.args, scope).ok)) || strictest(rules, call.args, scope)?.then === "deny";
}

/**
 * Check 8, and what the rules may read when it passes. Every lookup the tool defines must have come back with one
 * JSON object. The first one that did not denies the call.
 */
function lookedUp(policy: Policy, call: Call, facts: Facts): { verdict: Verdict } | { scope: Scope } {
  const lookup: Record<string, unknown> = {};
  const ignored: string[] = [];
  for (const plan of planLookups(policy, call, facts.context)) {
    const got: LookupOutcome | undefined = plan.ok ? (facts.lookups && has(facts.lookups, plan.name) ? facts.lookups[plan.name] : undefined) : plan;
    const why = !got ? "it was not made" : !got.ok ? got.why : typeof got.result !== "object" || got.result === null || Array.isArray(got.result) ? "the answer is not one JSON object" : null;
    if (why === null) {
      lookup[plan.name] = (got as { result: unknown }).result;
      continue;
    }
    if (bug("lookup_failure_ignored")) {
      ignored.push(plan.name);
      continue;
    }
    return { verdict: deny(8, "lookup_failed", `Lookup "${plan.name}" (${plan.tool}) failed: ${why}.`) };
  }
  return { scope: { version: policy.version, context: facts.context, lookup, ...(ignored.length ? { ignored } : {}) } };
}

/**
 * Checks 8 to 12: a failed lookup, bad arguments, a deny rule, the spend cap, the budgets. Returns the deny, or
 * null when the call passes. Used on every call, and again when a person approves a held call (with the edited
 * arguments, if any, and with the lookups made again).
 */
export function checkArguments(policy: Policy, state: RunState, call: Call, facts: Facts = {}): Verdict | null {
  const tool = policy.tools[call.tool]!;
  const budgets = policy.budgets.filter((b) => b.tool === call.tool);
  const looked = lookedUp(policy, call, facts);
  if ("verdict" in looked) return looked.verdict;
  const { scope } = looked;

  for (const [index, rule] of tool.rules.entries()) {
    for (const cond of rule.when) {
      const e = evaluate(cond, call.args, scope);
      if (!e.ok) return deny(9, "bad_arguments", `Rule ${index + 1} of "${call.tool}" cannot be checked: ${e.problem}.`);
    }
  }
  for (const b of budgets) {
    if (budgetValue(b, call.args, policy.version) === null) {
      return deny(9, "bad_arguments", `Budget "${b.name}" needs "${b.field}" to be a number, zero or above.`);
    }
  }

  const winner = strictest(tool.rules, call.args, scope);
  if (winner?.then === "deny") return deny(10, "rule", winner.reason ?? `A rule of "${call.tool}" denies this call.`, { rule: winner });

  return checkCaps(policy, state, call);
}

/** Checks 11 and 12 alone: the spend cap and the budgets. These can change while a held call waits for a person. */
export function checkCaps(policy: Policy, state: RunState, call: Call): Verdict | null {
  const { max_spend } = policy.limits;
  const cost = policy.tools[call.tool]?.cost ?? 0;
  if (max_spend !== undefined && millionths(state.spend) + millionths(cost) > millionths(max_spend)) {
    return deny(11, "spend_cap", `This run has spent ${state.spend} and this call costs ${cost}; the cap is ${max_spend}.`);
  }
  for (const b of policy.budgets.filter((b) => b.tool === call.tool)) {
    const used = state.usage[b.name] ?? 0;
    const value = budgetValue(b, call.args, policy.version) ?? 0;
    if (millionths(used) + millionths(value) > millionths(b.max)) {
      return deny(12, "budget", `Budget "${b.name}" has used ${used} of ${b.max} per ${b.per}; this call adds ${value}.`, {
        budget: { name: b.name, used, value, max: b.max },
      });
    }
  }
  return null;
}

/** Checks 13 to 16. Only reached when nothing above denied the call. */
function fromRules(policy: Policy, call: Call, facts: Facts): Verdict {
  const tool = policy.tools[call.tool]!;
  const looked = lookedUp(policy, call, facts);
  const winner = "scope" in looked ? strictest(tool.rules, call.args, looked.scope) : undefined;
  if (winner) {
    const detail = winner.reason ?? `A rule of "${call.tool}" says ${winner.then}.`;
    return { decision: winner.then as Decision, reason: "rule", detail, check: winner.then === "hold" ? 13 : 14, rule: winner };
  }
  if (tool.effect === "irreversible") {
    return { decision: "hold", reason: "irreversible_default", detail: `"${call.tool}" cannot be undone and no rule matched, so a person decides.`, check: 15 };
  }
  return { decision: "allow", reason: "effect_default", detail: `No rule matched and "${call.tool}" is a ${tool.effect} tool.`, check: 16 };
}

const STRICTNESS = { deny: 3, hold: 2, allow: 1 } as const;

/** Every rule is evaluated; of the ones that match, deny beats hold beats allow. Ties go to the earlier rule. */
function strictest(rules: Rule[], args: unknown, scope: Scope): Verdict["rule"] | undefined {
  let winner: Verdict["rule"];
  for (const [index, rule] of rules.entries()) {
    const matches = rule.when.every((cond) => {
      const e = evaluate(cond, args, scope);
      return e.ok && e.result;
    });
    if (!matches) continue;
    const found = { index, then: rule.then, ...(rule.reason ? { reason: rule.reason } : {}) };
    if (bug("first_match")) return found;
    if (!winner || STRICTNESS[rule.then] > STRICTNESS[winner.then]) winner = found;
  }
  return winner;
}

/**
 * The amount a call adds to a budget: a finite number, zero or above. null when it is anything else. A budget
 * field is always an argument path; in a version 2 policy it may be written with `args.` in front.
 */
export function budgetValue(budget: Budget, args: unknown, version = 1): number | null {
  const where = splitPath(version, budget.field);
  const at = "problem" in where || where.root !== "args" ? ({ found: false } as const) : readPath(args, where.path);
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
      usage[b.name] = addMoney(usage[b.name] ?? 0, budgetValue(b, call.args, policy.version) ?? 0);
    }
  }
  return { ...state, spend: addMoney(state.spend, policy.tools[call.tool]!.cost), usage };
}
