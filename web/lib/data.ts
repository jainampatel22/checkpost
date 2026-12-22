// Read-only views of the store for the dashboard pages. Counting and joining only: no decisions are made here.
import { CHECKS } from "./checks";
import { dayOf, decide, newRunState, patternMatches, toolHash, type ApprovalRow, type AuditEntry, type CallRow, type ChainReport, type RunRow, type Verdict } from "./core";
import { changedTools, liveDefinitions, lockFile, type Runtime } from "./runtime";

export interface CallView extends CallRow {
  agent: string;
  mode: string;
  approval: ApprovalRow | null;
}

export interface RunView {
  run: RunRow;
  /** the scripted scenario that made this run, when one did */
  label: string | null;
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
    const calls = rt.store.listCalls(run.id).map((c) => ({ ...c, agent: run.agent, mode: run.mode, approval: approvals.get(c.id) ?? null }));
    const spend = round(calls.filter((c) => c.forwarded).reduce((sum, c) => sum + (rt.policy.tools[c.tool]?.cost ?? 0), 0));
    return { run, label: labelOf(rt.store.listAudit(run.id)), calls, counts: count(calls), spend };
  });
}

function labelOf(entries: AuditEntry[]): string | null {
  const entry = entries.find((e) => e.kind === "scripted_agent");
  if (!entry) return null;
  try {
    return (JSON.parse(entry.body) as { title?: string }).title ?? null;
  } catch {
    return null;
  }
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
  const day = dayOf(new Date(), rt.policy.timezone);
  const usedToday = rt.store.dayUsage(day);
  return {
    counts: count(calls),
    pending: rt.store.listApprovals("pending").length,
    runs: runs.length,
    openRuns: runs.filter((r) => !r.run.ended_at).length,
    spend: { total: round(runs.reduce((sum, r) => sum + r.spend, 0)), highestRun: Math.max(0, ...runs.map((r) => r.spend)), cap: rt.policy.limits.max_spend ?? null },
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

/** A rule as one readable line: `amount lte 500, then allow`. */
export function ruleText(rule: { when: { field: string; op: string; value?: unknown; optional?: boolean }[]; then: string }): string {
  return `${whenText(rule.when)}, then ${rule.then}`;
}

/** The conditions of a rule as text. Strings are shown as written in the policy, so a regex keeps its single backslashes. */
export function whenText(when: { field: string; op: string; value?: unknown; optional?: boolean }[]): string {
  const value = (v: unknown) => (typeof v === "string" ? `"${v}"` : JSON.stringify(v));
  return when.map((c) => `${c.field} ${c.op} ${value(c.value)}${c.optional ? " (optional)" : ""}`).join(" and ");
}

export interface ApprovalView {
  approval: ApprovalRow;
  call: CallView | null;
  label: string | null;
  /** the policy rule that held it, when a rule did */
  rule: string | null;
  /** is a gateway in this process still waiting on it? null when the dashboard is attached to another store */
  secondsLeft: number;
}

export function approvalsPage(rt: Runtime): { pending: ApprovalView[]; decided: ApprovalView[] } {
  rt.store.expireStale();
  const runs = listRuns(rt, 200);
  const byCall = new Map(runs.flatMap((r) => r.calls.map((c) => [c.id, { call: c, label: r.label }] as const)));
  const view = (approval: ApprovalRow): ApprovalView => {
    const found = byCall.get(approval.call_id);
    const rule = found?.call.rule ? rt.policy.tools[approval.tool]?.rules[found.call.rule.index] : undefined;
    return {
      approval,
      call: found?.call ?? null,
      label: found?.label ?? null,
      rule: rule ? ruleText(rule) : null,
      secondsLeft: Math.max(0, Math.round((Date.parse(approval.expires_at) - Date.now()) / 1000)),
    };
  };
  const all = rt.store.listApprovals();
  return { pending: rt.store.listApprovals("pending").map(view), decided: all.filter((a) => a.status !== "pending").slice(0, 25).map(view) };
}

export interface ToolView {
  name: string;
  inPolicy: boolean;
  effect: string | null;
  cost: number;
  rules: number;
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
      agents: Object.entries(rt.policy.agents).filter(([, a]) => a.tools.some((p) => patternMatches(p, name))).map(([agent]) => agent),
      description: definition?.description ?? null,
      pinnedHash,
      currentHash: definition ? toolHash(definition) : null,
      status,
    };
  });
  const blocked = listRuns(rt, 200).flatMap((r) => r.calls).filter((c) => c.reason === "tool_changed").length;
  return { tools, lockPath: rt.settings.lockPath, pinning: Boolean(lock), canPin: Boolean(live), drift: rt.drift, blocked };
}

export interface Explanation {
  verdict: Verdict;
  checks: { n: number; label: string; decision: string; reason: string; state: "passed" | "fired" | "not reached" }[];
  shadow: boolean;
}

/** `checkpost explain`: one call against the policy as the first call of a new run. */
export function explain(rt: Runtime, input: { agent: string; tool: string; args: Record<string, unknown>; changed?: boolean; today?: boolean }): Explanation {
  const usage = input.today ? rt.store.dayUsage(dayOf(new Date(), rt.policy.timezone)) : {};
  const verdict = decide(rt.policy, input.agent, newRunState(usage), { tool: input.tool, args: input.args }, input.changed ?? false);
  const checks = CHECKS.map((c) => ({ ...c, state: c.n < verdict.check ? ("passed" as const) : c.n === verdict.check ? ("fired" as const) : ("not reached" as const) }));
  return { verdict, checks, shadow: rt.policy.mode === "shadow" };
}
