// Fetching the facts for a dry check of one call, the way the gateway fetches them before a real decision:
// the tool's lookups, in the order they are written, stopping at the first one that fails.
import { locate, planLookups, readLookupAnswer, type Call, type Facts, type LookupOutcome, type Policy, type Scope, type ToolResult } from "./core";
import { readsFacts } from "./words";

/** One value a rule read from the run's context or from a lookup. */
export interface FactRead {
  path: string;
  found: boolean;
  value?: unknown;
}

/** The context and lookup values one rule of a tool reads, as they were for this call. */
export function valuesRead(policy: Policy, tool: string, ruleIndex: number | undefined, args: unknown, scope: Scope): FactRead[] {
  const rule = ruleIndex === undefined ? undefined : policy.tools[tool]?.rules[ruleIndex];
  const read: FactRead[] = [];
  for (const cond of rule?.when ?? []) {
    for (const path of [cond.field, cond.value_from]) {
      if (!path || !readsFacts(policy.version, path) || read.some((r) => r.path === path)) continue;
      const at = locate(path, args, scope);
      read.push(at.found ? { path, found: true, value: at.value } : { path, found: false });
    }
  }
  return read;
}

/** One fact fetched for a dry check: which lookup, what was asked, and what came back. */
export interface FetchedFact {
  name: string;
  tool: string;
  args?: Record<string, unknown>;
  ok: boolean;
  why?: string;
  result?: Record<string, unknown>;
}

/** `ask` reads a tool without recording anything. It is never given a write. */
export function fetchFacts(policy: Policy, call: Call, context: Facts["context"], ask: (call: Call) => ToolResult): { facts: Facts; fetched: FetchedFact[] } {
  const lookups: Record<string, LookupOutcome> = {};
  const fetched: FetchedFact[] = [];
  for (const plan of planLookups(policy, call, context)) {
    if (!plan.ok) {
      lookups[plan.name] = { ok: false, why: plan.why };
      fetched.push({ name: plan.name, tool: plan.tool, ok: false, why: plan.why });
      break;
    }
    const outcome = readLookupAnswer(ask({ tool: plan.tool, args: plan.args }));
    lookups[plan.name] = outcome;
    fetched.push({ name: plan.name, tool: plan.tool, args: plan.args, ...outcome });
    if (!outcome.ok) break;
  }
  return { facts: { context, lookups }, fetched };
}

/** The same, from answers a person typed in: what each lookup would return, by lookup name. */
export function givenFacts(policy: Policy, call: Call, context: Facts["context"], given: Record<string, unknown>): { facts: Facts; fetched: FetchedFact[] } {
  const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
  const lookups: Record<string, LookupOutcome> = {};
  const fetched: FetchedFact[] = [];
  for (const plan of planLookups(policy, call, context)) {
    if (!plan.ok) {
      lookups[plan.name] = { ok: false, why: plan.why };
      fetched.push({ name: plan.name, tool: plan.tool, ok: false, why: plan.why });
      break;
    }
    const answer = Object.hasOwn(given, plan.name) ? given[plan.name] : undefined;
    const outcome: LookupOutcome = isObject(answer)
      ? { ok: true, result: answer }
      : { ok: false, why: answer === undefined ? "no answer was given for it" : answer === null ? "the tool answered with an error" : "the answer is not one JSON object" };
    lookups[plan.name] = outcome;
    fetched.push({ name: plan.name, tool: plan.tool, args: plan.args, ...outcome });
    if (!outcome.ok) break;
  }
  return { facts: { context, lookups }, fetched };
}
