// A person answers a held call from the dashboard. The store records the answer; the waiting gateway picks it
// up on its next poll, makes the tool's lookups again and checks the call again. An edit is also checked here
// first, with the same core function and with the facts for the edited arguments, so a person who points a
// refund at another customer's order is told why it cannot go through instead of finding out later.
import { afterAttempt, afterForward, applyEdit, dayOf, newRunState, onApproval, planLookups, type ApprovalRow, type Facts, type Policy, type RunState, type Verdict } from "./core";
import { fetchFacts, valuesRead, type FactRead, type FetchedFact } from "./facts";
import { peekTool } from "./demo";
import { policyOfRun } from "./data";
import type { Runtime } from "./runtime";

export interface AnswerBody {
  action?: unknown;
  by?: unknown;
  note?: unknown;
  /** the full arguments as the person wants them sent */
  args?: unknown;
}

export type AnswerResult =
  | { status: 200; approval: ApprovalRow; edited: boolean; /** was the edit checked here, with fresh facts, before it was accepted? */ checked: boolean; note?: string }
  | { status: 400 | 404 | 409; error: string }
  | { status: 422; error: string; verdict: Verdict; facts: FetchedFact[]; /** the context and lookup values the refusing rule read */ read: FactRead[] };

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 500) : undefined);

/** The JSON merge patch that turns `from` into `to`. Empty when they are the same. */
export function mergePatch(from: Json, to: Json): Json {
  const patch: Json = {};
  for (const key of Object.keys(from)) if (!(key in to)) patch[key] = null;
  for (const [key, value] of Object.entries(to)) {
    const old = from[key];
    if (isObject(old) && isObject(value)) {
      const inner = mergePatch(old, value);
      if (Object.keys(inner).length) patch[key] = inner;
    } else if (JSON.stringify(old) !== JSON.stringify(value)) patch[key] = value;
  }
  return patch;
}

/** Rebuild what the gateway knows about a run from its logged calls: steps, repeats, spend and budget use. */
export function stateOfRun(rt: Runtime, policy: Policy, runId: string): RunState {
  let state = newRunState();
  for (const c of rt.store.listCalls(runId)) {
    state = afterAttempt(state, { tool: c.tool, args: c.args as Json });
    if (!c.forwarded) continue;
    const verdict = { decision: c.decision, reason: c.reason, detail: c.detail, check: c.check_no } as Verdict;
    state = afterForward(policy, state, { tool: c.tool, args: (c.sent_args ?? c.args) as Json }, verdict);
  }
  // per-day budgets are shared by every run, so they come from the store, not from this run alone
  const today = rt.store.dayUsage(dayOf(new Date(), policy.timezone));
  const usage = { ...state.usage };
  for (const b of policy.budgets) if (b.per === "day") usage[b.name] = today[b.name] ?? 0;
  return { ...state, usage };
}

export function answerApproval(rt: Runtime, id: string, body: AnswerBody): AnswerResult {
  const { store } = rt;
  store.expireStale();
  const row = store.getApproval(id);
  if (!row) return { status: 404, error: `No approval with id ${id}.` };
  if (row.status !== "pending") return { status: 409, error: `This call is already ${row.status}.` };
  if (body.action !== "approve" && body.action !== "reject") return { status: 400, error: 'action must be "approve" or "reject".' };
  const by = text(body.by) ?? "dashboard";
  const note = text(body.note);

  try {
    if (body.action === "reject") return { status: 200, approval: store.decideApproval(id, { approve: false, by, note }), edited: false, checked: false };

    if (body.args !== undefined && !isObject(body.args)) return { status: 400, error: "The edited arguments must be a JSON object." };
    const edit = body.args ? mergePatch(row.args as Json, body.args) : {};
    if (Object.keys(edit).length === 0) return { status: 200, approval: store.decideApproval(id, { approve: true, by, note }), edited: false, checked: false };

    const run = store.getRun(row.run_id);
    const policy = { ...policyOfRun(rt, row.run_id), mode: run?.mode === "shadow" ? ("shadow" as const) : ("enforce" as const) };
    const context = run?.context ?? {};
    const call = { tool: row.tool, args: row.args as Json };
    const final = { tool: row.tool, args: applyEdit(call.args, edit) };
    const needsFacts = planLookups(policy, final, context).length > 0;
    const ask = peekTool(rt.live.get(row.run_id));
    if (needsFacts && !ask) {
      // No way to read the customer's systems from here: this dashboard only has the store. The gateway that
      // holds the call fetches the facts for the new arguments and checks the edit when it picks the answer up.
      const approval = store.decideApproval(id, { approve: true, by, note, edit });
      return { status: 200, approval, edited: true, checked: false, note: "The gateway that holds this call fetches the facts for the new arguments and checks the edit when it picks this answer up. Its answer shows here." };
    }
    const { facts, fetched } = needsFacts ? fetchFacts(policy, final, context, ask!) : { facts: { context } as Facts, fetched: [] };
    const check = onApproval(policy, stateOfRun(rt, policy, row.run_id), call, edit, facts);
    if (!check.ok) return { status: 422, error: `This edit would be denied: ${check.verdict.detail}`, verdict: check.verdict, facts: fetched, read: valuesRead(policy, final.tool, check.verdict.rule?.index, final.args, { version: policy.version, context: context ?? {}, lookup: Object.fromEntries(fetched.filter((l) => l.ok).map((l) => [l.name, l.result])) }) };
    return { status: 200, approval: store.decideApproval(id, { approve: true, by, note, edit }), edited: true, checked: true };
  } catch (e) {
    return { status: 409, error: (e as Error).message };
  }
}
