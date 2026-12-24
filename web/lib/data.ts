// Read-only views of the store for the dashboard pages. Counting and joining only: no decisions are made here.
import { CHECKS } from "./checks";
import { beforeLookups, dayOf, decide, locate, makePeepalCartV2, missingContext, newRunState, patternMatches, toolHash, type ApprovalRow, type AuditEntry, type CallRow, type ChainReport, type LookupRecord, type Policy, type RunRow, type Scope, type Verdict } from "./core";
import { fetchFacts, givenFacts, valuesRead, type FactRead, type FetchedFact } from "./facts";
import { changedTools, liveDefinitions, lockFile, type Runtime } from "./runtime";
import { conditionWords, lookupWords, readsFacts, ruleText, whenWords } from "./words";

export { ruleText, whenText } from "./words";

/** One value a rule read from the run's context or from a lookup. */
export type { FactRead };

/** The facts behind one call: what the gateway fetched, what the deciding rule read, and what moved before approval. */
export interface CallFacts {
  /** the lookups made for the decision, in order */
  decision: LookupRecord[];
  /** the lookups made again when a person approved */
  approval: LookupRecord[];
  /** the rule that decided, in words, when a rule did */
  rule: string | null;
  /** the same rule as it is written in the policy file */
  ruleText: string | null;
  /** the context and lookup values that rule read */
  read: FactRead[];
  /** looked-up values that were different when the person approved */
  changed: { path: string; before: unknown; after: unknown }[];
}

export interface CallView extends CallRow {
  agent: string;
  mode: string;
  approval: ApprovalRow | null;
  facts: CallFacts;
}

export interface RunView {
  run: RunRow;
  /** the scripted scenario that made this run, when one did */
  label: string | null;
  /** which rules decided a scripted run of the demo: the version 1 policy or the version 2 policy */
  rules: "v1" | "v2" | null;
  /** the version of the policy this run was decided by */
  policyVersion: number;
  /** the context keys the agent's runs must carry under that policy */
  contextNeeded: string[];
  /** what happened in the shop while a call of this run waited */
  events: { ts: string; what: string }[];
  calls: CallView[];
  counts: Counts;
  spend: number;
}

export interface Counts {
  calls: number;
  allowed: number;
  held: number;
  denied: number;
  forwarded: number;
  /** shadow mode only: forwarded, but enforce mode would have held or denied it */
  shadowWouldStop: number;
}

const round = (n: number) => Math.round(n * 1_000_000) / 1_000_000;

function count(calls: CallView[]): Counts {
  const is = (d: string) => calls.filter((c) => c.decision === d).length;
  return {
    calls: calls.length,
    allowed: is("allow"),
    held: is("hold"),
    denied: is("deny"),
    forwarded: calls.filter((c) => c.forwarded).length,
    shadowWouldStop: calls.filter((c) => c.mode === "shadow" && c.forwarded && c.decision !== "allow").length,
  };
}

export function listRuns(rt: Runtime, limit = 100): RunView[] {
  const approvals = new Map(rt.store.listApprovals().map((a) => [a.call_id, a]));
  return rt.store.listRuns(limit).map((run) => {
    const audit = rt.store.listAudit(run.id);
    const script = scriptOf(audit);
    const policy = script?.rules === "v1" && rt.policyV1 ? rt.policyV1 : rt.policy;
    const calls = rt.store.listCalls(run.id).map((c) => ({ ...c, agent: run.agent, mode: run.mode, approval: approvals.get(c.id) ?? null, facts: factsOf(policy, run, c) }));
    const spend = round(calls.filter((c) => c.forwarded).reduce((sum, c) => sum + (policy.tools[c.tool]?.cost ?? 0), 0));
    return {
      run,
      label: script?.title ?? null,
      rules: script ? (script.rules === "v1" ? "v1" : "v2") : null,
      policyVersion: policy.version,
      contextNeeded: policy.agents[run.agent]?.context ?? [],
      events: audit.filter((e) => e.kind === "world_changed").map((e) => ({ ts: e.ts, what: String((bodyOf(e) as { what?: unknown }).what ?? "") })),
      calls,
      counts: count(calls),
      spend,
    };
  });
}

function bodyOf(entry: AuditEntry): Record<string, unknown> {
  try {
    const body: unknown = typeof entry.body === "string" ? JSON.parse(entry.body) : entry.body;
    return typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function scriptOf(entries: AuditEntry[]): { title?: string; rules?: string } | null {
  const entry = entries.find((e) => e.kind === "scripted_agent");
  return entry ? (bodyOf(entry) as { title?: string; rules?: string }) : null;
}

/** The policy a run was decided by. Scripted runs of the demo say which; every other run uses the loaded policy. */
export function policyOfRun(rt: Runtime, runId: string): Policy {
  return scriptOf(rt.store.listAudit(runId))?.rules === "v1" && rt.policyV1 ? rt.policyV1 : rt.policy;
}

const scopeOf = (policy: Policy, run: RunRow, records: LookupRecord[]): Scope => ({
  version: policy.version,
  context: run.context ?? {},
  lookup: Object.fromEntries(records.filter((l) => l.ok).map((l) => [l.name, l.result])),
});

/** Scalars inside a looked-up result, by dot path, so two answers to the same lookup can be compared. */
function leaves(value: unknown, prefix: string, out: Map<string, unknown> = new Map(), depth = 0): Map<string, unknown> {
  if (typeof value === "object" && value !== null && !Array.isArray(value) && depth < 3) {
    for (const [key, inner] of Object.entries(value)) leaves(inner, `${prefix}.${key}`, out, depth + 1);
  } else out.set(prefix, value);
  return out;
}

/** What the log says a call was decided on. Reads the stored (redacted) lookups; it decides nothing. */
export function factsOf(policy: Policy, run: RunRow, call: CallRow): CallFacts {
  const all = call.lookups ?? [];
  const decision = all.filter((l) => l.at !== "approval");
  const approval = all.filter((l) => l.at === "approval");
  const rule = call.rule ? policy.tools[call.tool]?.rules[call.rule.index] : undefined;
  const scope = scopeOf(policy, run, decision);
  const read = valuesRead(policy, call.tool, call.rule?.index, call.args, scope);
  const changed: CallFacts["changed"] = [];
  for (const after of approval) {
    const before = decision.find((l) => l.name === after.name);
    if (!before?.ok || !after.ok) continue;
    const was = leaves(before.result, `lookup.${after.name}`);
    for (const [path, value] of leaves(after.result, `lookup.${after.name}`)) {
      if (JSON.stringify(was.get(path)) !== JSON.stringify(value)) changed.push({ path, before: was.get(path), after: value });
    }
  }
  return { decision, approval, rule: rule ? whenWords(policy.version, rule.when) : null, ruleText: rule ? ruleText(rule) : null, read, changed: changed.slice(0, 8) };
}

export interface BudgetView {
  name: string;
  tool: string;
  field: string;
  per: "run" | "day";
  max: number;
  /** used today for a per-day budget; null for a per-run budget, which starts at zero in every run */
  used: number | null;
}

export interface Overview {
  counts: Counts;
  pending: number;
  runs: number;
  openRuns: number;
  spend: { total: number; highestRun: number; cap: number | null };
  /** lookups the gateway made itself, for decisions and again at approvals */
  lookups: { made: number; failed: number };
  /** calls whose deciding rule read the run's context or a looked-up fact */
  decidedOnFacts: number;
  budgets: BudgetView[];
  recent: CallView[];
  chain: ChainReport;
  day: string;
  timezone: string;
}

export function overview(rt: Runtime): Overview {
  rt.store.expireStale();
  const runs = listRuns(rt, 200);
  const calls = runs.flatMap((r) => r.calls);
  const day = dayOf(rt.now(), rt.policy.timezone);
  const usedToday = rt.store.dayUsage(day);
  return {
    counts: count(calls),
    pending: rt.store.listApprovals("pending").length,
    runs: runs.length,
    openRuns: runs.filter((r) => !r.run.ended_at).length,
    spend: { total: round(runs.reduce((sum, r) => sum + r.spend, 0)), highestRun: Math.max(0, ...runs.map((r) => r.spend)), cap: rt.policy.limits.max_spend ?? null },
    lookups: { made: calls.reduce((sum, c) => sum + c.facts.decision.length + c.facts.approval.length, 0), failed: calls.reduce((sum, c) => sum + [...c.facts.decision, ...c.facts.approval].filter((l) => !l.ok).length, 0) },
    decidedOnFacts: calls.filter((c) => c.facts.read.length > 0 || c.reason === "no_context" || c.reason === "lookup_failed").length,
    budgets: rt.policy.budgets.map((b) => ({ name: b.name, tool: b.tool, field: b.field, per: b.per, max: b.max, used: b.per === "day" ? (usedToday[b.name] ?? 0) : null })),
    recent: [...calls].sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : b.step - a.step)).slice(0, 12),
    chain: rt.store.verifyChain(),
    day,
    timezone: rt.policy.timezone,
  };
}

export interface RunDetail extends RunView {
  audit: AuditEntry[];
  chain: ChainReport;
}

export function runDetail(rt: Runtime, id: string): RunDetail | null {
  const view = listRuns(rt, 500).find((r) => r.run.id === id);
  if (!view) return null;
  return { ...view, audit: rt.store.listAudit(id), chain: rt.store.verifyChain() };
}

export interface ApprovalView {
  approval: ApprovalRow;
  call: CallView | null;
  label: string | null;
  /** which rules held it, for a scripted run of the demo */
  rules: "v1" | "v2" | null;
  /** the policy rule that held it, as written and in words, when a rule did */
  rule: string | null;
  ruleWords: string | null;
  /** what the run is about */
  context: Record<string, string> | null;
  /** the lookups this tool defines, in words: what the gateway fetches before it decides and again at approval */
  lookups: { name: string; words: string }[];
  /** can this dashboard read the tools to check an edit before accepting it? Only for a scripted run still going on here. */
  canCheckEdit: boolean;
  /** null when held calls have no time limit (the hosted demo) */
  secondsLeft: number | null;
  /** after the answer: what the gateway did with the call */
  outcome: ApprovalOutcome | null;
}

/** What became of a held call once a person answered. */
export interface ApprovalOutcome {
  /** still being picked up by the gateway, sent to the tool, or refused at the last check */
  state: "pending" | "forwarded" | "refused" | "not forwarded";
  /** the gateway's own sentence when the call did not go through */
  why: string | null;
  /** looked-up values that were different when the person approved */
  changed: CallFacts["changed"];
}

function outcomeOf(approval: ApprovalRow, call: CallView | null): ApprovalOutcome | null {
  if (approval.status === "pending" || !call) return null;
  if (approval.status !== "approved") return { state: "not forwarded", why: call.error, changed: [] };
  if (call.status === "refused") return { state: "refused", why: call.error, changed: call.facts.changed };
  if (call.forwarded) return { state: "forwarded", why: null, changed: call.facts.changed };
  if (call.status === "failed" || call.status === "cancelled" || call.status === "timeout") return { state: "not forwarded", why: call.error, changed: [] };
  return { state: "pending", why: null, changed: [] };
}

function approvalView(rt: Runtime, approval: ApprovalRow, runs: RunView[]): ApprovalView {
  const run = runs.find((r) => r.run.id === approval.run_id);
  const call = run?.calls.find((c) => c.id === approval.call_id) ?? null;
  const policy = run?.rules === "v1" && rt.policyV1 ? rt.policyV1 : rt.policy;
  const tool = policy.tools[approval.tool];
  const rule = call?.rule ? tool?.rules[call.rule.index] : undefined;
  const live = rt.live.get(approval.run_id);
  return {
    approval,
    call,
    label: run?.label ?? null,
    rules: run?.rules ?? null,
    rule: rule ? ruleText(rule) : null,
    ruleWords: rule ? whenWords(policy.version, rule.when) : null,
    context: run?.run.context ?? null,
    lookups: Object.entries(tool?.lookups ?? {}).map(([name, lookup]) => ({ name, words: lookupWords(policy.version, lookup) })),
    canCheckEdit: Boolean(live && !live.done),
    secondsLeft: rt.settings.sessions ? null : Math.max(0, Math.round((Date.parse(approval.expires_at) - Date.now()) / 1000)),
    outcome: outcomeOf(approval, call),
  };
}

export function approvalsPage(rt: Runtime): { pending: ApprovalView[]; decided: ApprovalView[] } {
  rt.store.expireStale();
  const runs = listRuns(rt, 200);
  const all = rt.store.listApprovals();
  return {
    pending: rt.store.listApprovals("pending").map((a) => approvalView(rt, a, runs)),
    decided: all.filter((a) => a.status !== "pending").slice(0, 25).map((a) => approvalView(rt, a, runs)),
  };
}

/** One held call with what became of it. The approval card polls this after a person answers. */
export function approvalDetail(rt: Runtime, id: string): ApprovalView | null {
  rt.store.expireStale();
  const approval = rt.store.getApproval(id);
  return approval ? approvalView(rt, approval, listRuns(rt, 500)) : null;
}

export interface ToolView {
  name: string;
  inPolicy: boolean;
  effect: string | null;
  cost: number;
  rules: number;
  /** the lookups this tool defines, in words */
  lookups: { name: string; words: string }[];
  /** tools whose lookups call this one: the gateway itself calls it for them */
  lookedUpBy: string[];
  agents: string[];
  description: string | null;
  pinnedHash: string | null;
  currentHash: string | null;
  status: "pinned" | "changed" | "not pinned" | "removed" | "unknown";
}

export interface ToolsPage {
  tools: ToolView[];
  lockPath: string | null;
  pinning: boolean;
  /** can this dashboard see the server's live definitions and re-pin them? */
  canPin: boolean;
  drift: boolean;
  blocked: number;
}

export function toolsPage(rt: Runtime): ToolsPage {
  const lock = lockFile(rt);
  const live = liveDefinitions(rt);
  const changed = changedTools(rt);
  const names = [...new Set([...Object.keys(rt.policy.tools), ...Object.keys(lock?.tools ?? {}), ...(live ?? []).map((t) => t.name)])].sort();
  const view = policyView(rt.policy);
  const tools = names.map((name): ToolView => {
    const policyTool = rt.policy.tools[name];
    const definition = live?.find((t) => t.name === name);
    const pinnedHash = lock?.tools[name] ?? null;
    const status = !lock ? "unknown" : changed.has(name) ? (pinnedHash ? "changed" : "not pinned") : live && !definition ? "removed" : pinnedHash ? "pinned" : "unknown";
    return {
      name,
      inPolicy: Boolean(policyTool),
      effect: policyTool?.effect ?? null,
      cost: policyTool?.cost ?? 0,
      rules: policyTool?.rules.length ?? 0,
      lookups: view.tools.find((t) => t.name === name)?.lookups ?? [],
      lookedUpBy: Object.entries(rt.policy.tools).filter(([, t]) => Object.values(t.lookups ?? {}).some((l) => l.tool === name)).map(([other]) => other),
      agents: Object.entries(rt.policy.agents).filter(([, a]) => a.tools.some((p) => patternMatches(p, name))).map(([agent]) => agent),
      description: definition?.description ?? null,
      pinnedHash,
      currentHash: definition ? toolHash(definition) : null,
      status,
    };
  });
  const blocked = listRuns(rt, 200).flatMap((r) => r.calls).filter((c) => c.reason === "tool_changed").length;
  // each visitor of the hosted demo has their own lock file, and where a server keeps it says nothing
  return { tools, lockPath: rt.settings.sessions ? "checkpost.lock.json" : rt.settings.lockPath, pinning: Boolean(lock), canPin: Boolean(live), drift: rt.drift, blocked };
}

export interface Explanation {
  verdict: Verdict;
  checks: { n: number; label: string; decision: string; reason: string; state: "passed" | "fired" | "not reached" }[];
  shadow: boolean;
  /** the version of the policy that decided */
  policy_version: number;
  /** context keys the agent must carry that this dry run did not give */
  missing_context: string[];
  /** the lookups the tool defines, with what each returned in this dry run */
  lookups: FetchedFact[];
  /** the rule that decided, in words, and the context and lookup values it read */
  rule: string | null;
  read: FactRead[];
}

export interface ExplainInput {
  agent: string;
  tool: string;
  args: Record<string, unknown>;
  /** what the run carries */
  context?: Record<string, string>;
  /** what each lookup of the tool returns, by lookup name. A name that is not given is a lookup that failed. */
  lookups?: Record<string, unknown>;
  /** demo only: fetch the lookups from a fresh copy of the demo data instead of taking them from `lookups` */
  fetch?: boolean;
  /** demo only: decide with the version 1 policy */
  rules?: "v1" | "v2";
  changed?: boolean;
  today?: boolean;
}

/** `checkpost explain`: one call against the policy as the first call of a new run, with the facts given. */
export function explain(rt: Runtime, input: ExplainInput): Explanation {
  const policy = input.rules === "v1" && rt.policyV1 ? rt.policyV1 : rt.policy;
  const call = { tool: input.tool, args: input.args };
  const context = input.context ?? {};
  const usage = input.today ? rt.store.dayUsage(dayOf(rt.now(), policy.timezone)) : {};
  const known = Object.hasOwn(policy.tools, input.tool);
  const cart = input.fetch && rt.fixture ? makePeepalCartV2(rt.fixture) : null;
  // like the gateway: when one of checks 1 to 7 already denies the call, no lookup is made
  const early = beforeLookups(policy, input.agent, newRunState(usage), call, input.changed ?? false, context);
  const { facts, fetched } = early || !known ? { facts: { context }, fetched: [] } : cart ? fetchFacts(policy, call, context, (c) => cart.peek(c)) : givenFacts(policy, call, context, input.lookups ?? {});
  const verdict = early ?? decide(policy, input.agent, newRunState(usage), call, input.changed ?? false, facts);
  const checks = CHECKS.map((c) => ({ ...c, state: c.n < verdict.check ? ("passed" as const) : c.n === verdict.check ? ("fired" as const) : ("not reached" as const) }));
  const rule = verdict.rule ? policy.tools[input.tool]?.rules[verdict.rule.index] : undefined;
  const scope: Scope = { version: policy.version, context, lookup: Object.fromEntries(fetched.filter((l) => l.ok).map((l) => [l.name, l.result])) };
  const read = valuesRead(policy, input.tool, verdict.rule?.index, call.args, scope);
  return {
    verdict,
    checks,
    shadow: policy.mode === "shadow",
    policy_version: policy.version,
    missing_context: Object.hasOwn(policy.agents, input.agent) ? missingContext(policy, input.agent, context) : [],
    lookups: fetched,
    rule: rule ? whenWords(policy.version, rule.when) : null,
    read,
  };
}

// ---- the policy, for the Policy page ---------------------------------------------------------------------

export interface PolicyToolView {
  name: string;
  effect: string;
  cost: number;
  lookups: { name: string; tool: string; words: string; args: Record<string, { from?: string; value?: unknown }> }[];
  rules: { then: string; reason: string | null; text: string; words: string; conditions: { words: string; facts: boolean }[]; readsFacts: boolean }[];
}

export interface PolicyAgentView {
  name: string;
  tools: string[];
  /** the context keys every run of this agent must carry */
  context: string[];
}

export function policyView(policy: Policy): { agents: PolicyAgentView[]; tools: PolicyToolView[] } {
  const v = policy.version;
  return {
    agents: Object.entries(policy.agents).map(([name, agent]) => ({ name, tools: agent.tools, context: agent.context ?? [] })),
    tools: Object.entries(policy.tools).map(([name, tool]) => ({
      name,
      effect: tool.effect,
      cost: tool.cost,
      lookups: Object.entries(tool.lookups ?? {}).map(([lookupName, lookup]) => ({ name: lookupName, tool: lookup.tool, words: lookupWords(v, lookup), args: lookup.args })),
      rules: tool.rules.map((rule) => {
        const conditions = rule.when.map((c) => ({ words: conditionWords(v, c), facts: readsFacts(v, c.field) || readsFacts(v, c.value_from) }));
        return { then: rule.then, reason: rule.reason ?? null, text: ruleText(rule), words: whenWords(v, rule.when), conditions, readsFacts: conditions.some((c) => c.facts) };
      }),
    })),
  };
}

/** The policy files behind the rule settings of the Try it page, as short names. */
export function policyNames(rt: Runtime): { v1: string; v2: string; standIn: boolean } {
  const short = (file: string) => file.split(/[\\/]/).slice(-2).join("/");
  return { v1: short(rt.settings.policyV1Path), v2: short(rt.settings.policyPath), standIn: rt.settings.standIn };
}
