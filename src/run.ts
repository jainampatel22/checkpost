// What happens around the decision: a person answering a held call, and a whole run played out in memory.
// Still pure. The proxy does the same steps with real I/O in between; the evals and `explain` use simulate().
import { afterAttempt, afterForward, checkArguments, checkCaps, decide, newRunState, type Call, type RunState, type Verdict } from "./engine.ts";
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
 * A person approved a held call. Budgets may have moved while it waited, so the caps are checked again. With an
 * edit, checks 7 to 10 run on the edited arguments, and an edit that would be denied is refused.
 */
export function onApproval(policy: Policy, state: RunState, call: Call, edit?: Record<string, unknown>): { ok: true; call: Call } | { ok: false; verdict: Verdict } {
  const final = edit ? { tool: call.tool, args: applyEdit(call.args, edit) } : call;
  const refused = edit ? checkArguments(policy, state, final) : checkCaps(policy, state, final);
  return refused ? { ok: false, verdict: refused } : { ok: true, call: final };
}

export type Answer = "approved" | "rejected" | "timeout";

export interface SimCall extends Call {
  tool_changed?: boolean;
  /** what the person does if the call is held; nobody answers by default */
  approval?: Answer;
  /** with `approval: approved`, the person's change to the arguments */
  edit?: Record<string, unknown>;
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
 * Play a list of calls as one run. `startingUsage` is what `per: day` budgets had used before this run.
 * In shadow mode every call is forwarded and counted; the verdict is what enforce mode would have done.
 */
export function simulate(policy: Policy, agent: string, calls: SimCall[], startingUsage: Record<string, number> = {}): SimStep[] {
  const daily = policy.budgets.filter((b) => b.per === "day").map((b) => [b.name, startingUsage[b.name] ?? 0] as const);
  let state = newRunState(Object.fromEntries(daily));
  return calls.map((c) => {
    const call: Call = { tool: c.tool, args: c.args ?? {} };
    const verdict = decide(policy, agent, state, call, c.tool_changed ?? false);
    state = afterAttempt(state, call);

    let sent: Call | null = null;
    let refused: Verdict | undefined;
    if (policy.mode === "shadow" || verdict.decision === "allow") sent = call;
    else if (verdict.decision === "hold" && c.approval === "approved") {
      const answer = onApproval(policy, state, call, c.edit);
      if (answer.ok) sent = answer.call;
      else refused = answer.verdict;
    }
    if (sent) state = afterForward(policy, state, sent, verdict);
    return { verdict, forwarded: sent !== null, ...(sent ? { args: sent.args } : {}), ...(refused ? { refused } : {}), state };
  });
}
