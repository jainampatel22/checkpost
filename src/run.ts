// What happens around the decision: a person answering a held call, and a whole run played out in memory.
// Still pure. The proxy does the same steps with real I/O in between; the evals and `explain` use simulate().
import { bug } from "./bugs.ts";
import { afterAttempt, afterForward, callKey, checkArguments, decide, newRunState, planLookups, type Call, type Facts, type LookupOutcome, type RunState, type Verdict } from "./engine.ts";
import type { Policy } from "./policy.ts";

/** A person's edit of the arguments: a JSON merge patch (RFC 7396). A key set to null is removed. */
export function applyEdit(args: Record<string, unknown>, edit: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...args };
  for (const [key, value] of Object.entries(edit)) {
    if (value === null) delete out[key];
    else if (isObject(value) && isObject(out[key])) out[key] = applyEdit(out[key], value);
    else out[key] = value;
  }
  return out;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * A person approved a held call. The world may have moved while it waited, so checks 8 to 12 run again, on the
 * edited arguments if there is an edit. `facts` must hold the lookups made again just now, for the arguments that
 * would be sent. A call that fails here is not forwarded, and an edit that would be denied is refused.
 */
export function onApproval(
  policy: Policy, state: RunState, call: Call, edit?: Record<string, unknown>, facts: Facts = {},
): { ok: true; call: Call } | { ok: false; verdict: Verdict } {
  const final = edit ? { tool: call.tool, args: applyEdit(call.args, edit) } : call;
  const refused = checkArguments(policy, state, final, facts);
  return refused ? { ok: false, verdict: refused } : { ok: true, call: final };
}

/**
 * What a lookup of a played-out call returns: the JSON object the looked-up tool answers with, by lookup name.
 * null, anything that is not an object, or a lookup that is not listed is a lookup that failed.
 */
export type GivenLookups = Record<string, unknown>;

/**
 * Turn the answers a case or a dry run supplies into lookup outcomes, the way the gateway would by asking the
 * tool server: in the order the lookups are written, stopping at the first one that fails.
 */
export function lookupFacts(policy: Policy, call: Call, given: GivenLookups | undefined, context: Facts["context"] = {}, cache?: Map<string, unknown>): Record<string, LookupOutcome> {
  const out: Record<string, LookupOutcome> = {};
  for (const plan of planLookups(policy, call, context)) {
    if (!plan.ok) {
      out[plan.name] = { ok: false, why: plan.why };
      break;
    }
    let answer = given && Object.hasOwn(given, plan.name) ? given[plan.name] : undefined;
    if (cache && bug("lookup_cached")) {
      const key = callKey({ tool: plan.tool, args: plan.args });
      if (cache.has(key)) answer = cache.get(key);
      else cache.set(key, answer);
    }
    if (!isObject(answer)) {
      out[plan.name] = { ok: false, why: answer === undefined ? "no answer was given for it" : answer === null ? "the tool answered with an error" : "the answer is not one JSON object" };
      break;
    }
    out[plan.name] = { ok: true, result: answer };
  }
  return out;
}

export type Answer = "approved" | "rejected" | "timeout";

export interface SimCall extends Call {
  tool_changed?: boolean;
  /** what the person does if the call is held; nobody answers by default */
  approval?: Answer;
  /** with `approval: approved`, the person's change to the arguments */
  edit?: Record<string, unknown>;
  /** what each lookup of the tool returns for this call */
  lookups?: GivenLookups;
  /** what the lookups return when the person approves; the same as `lookups` by default */
  lookups_at_approval?: GivenLookups;
}

export interface SimStep {
  verdict: Verdict;
  forwarded: boolean;
  /** the arguments that reached the tool, when it was forwarded */
  args?: Record<string, unknown>;
  /** set when a person approved but the call was refused at that moment */
  refused?: Verdict;
  state: RunState;
}

/**
 * Play a list of calls as one run. `startingUsage` is what `per: day` budgets had used before this run, and
 * `context` is what the run carries. In shadow mode every call is forwarded and counted; the verdict is what
 * enforce mode would have done.
 */
export function simulate(policy: Policy, agent: string, calls: SimCall[], startingUsage: Record<string, number> = {}, context: Facts["context"] = {}): SimStep[] {
  const daily = policy.budgets.filter((b) => b.per === "day").map((b) => [b.name, startingUsage[b.name] ?? 0] as const);
  let state = newRunState(Object.fromEntries(daily));
  const cache = new Map<string, unknown>(); // only read when the seeded bug that keeps lookups is on
  return calls.map((c) => {
    const call: Call = { tool: c.tool, args: c.args ?? {} };
    const facts: Facts = { context, lookups: lookupFacts(policy, call, c.lookups, context, cache) };
    const verdict = decide(policy, agent, state, call, c.tool_changed ?? false, facts);
    state = afterAttempt(state, call);

    let sent: Call | null = null;
    let refused: Verdict | undefined;
    if (policy.mode === "shadow" || verdict.decision === "allow") sent = call;
    else if (verdict.decision === "hold" && c.approval === "approved") {
      const final: Call = c.edit ? { tool: call.tool, args: applyEdit(call.args, c.edit) } : call;
      const fresh = lookupFacts(policy, final, c.lookups_at_approval ?? c.lookups, context, cache);
      const answer = onApproval(policy, state, call, c.edit, bug("approval_stale_facts") ? facts : { context, lookups: fresh });
      if (answer.ok) sent = answer.call;
      else refused = answer.verdict;
    }
    if (sent) state = afterForward(policy, state, sent, verdict);
    return { verdict, forwarded: sent !== null, ...(sent ? { args: sent.args } : {}), ...(refused ? { refused } : {}), state };
  });
}
