// The library. Everything the CLI does goes through these, and a dashboard can do the same.
// Importing this file starts nothing and reads nothing.
export { OPS, PolicyError, loadPolicyFile, parsePolicy, parsePolicyText, patternMatches } from "./policy.ts";
export type { Budget, Condition, Op, Policy, PolicyProblem, PolicyResult, RedactRule, Rule, Tool } from "./policy.ts";

export { clean, evaluate, readPath } from "./conditions.ts";
export type { Evaluation, Found } from "./conditions.ts";
export { isReadOnlySql } from "./sql.ts";

export { afterAttempt, afterForward, budgetValue, callKey, canonical, checkArguments, checkCaps, decide, newRunState } from "./engine.ts";
export type { Call, Decision, Reason, RunState, Verdict } from "./engine.ts";

export { applyEdit, onApproval, simulate } from "./run.ts";
export type { Answer, SimCall, SimStep } from "./run.ts";

export { makeRedactor } from "./redact.ts";
export type { Redactor } from "./redact.ts";

export { SCHEMA, Store, dayOf } from "./store.ts";
export type { ApprovalRow, ApprovalStatus, CallRow, CallStatus, RunRow } from "./store.ts";
export { GENESIS, entryHash, verifyEntries } from "./audit.ts";
export type { AuditEntry, ChainReport } from "./audit.ts";

export { policyWatcher } from "./watch.ts";
export { compareWithLock, lockReader, makeLock, readLock, toolHash, writeLock } from "./pin.ts";
export type { LockFile, ToolDefinition } from "./pin.ts";

export { Gateway } from "./gateway.ts";
export type { CallContext, GatewayOptions, ToolResult } from "./gateway.ts";
export { VERSION, connectUpstream, listAllTools, startProxy } from "./proxy.ts";
export type { Proxy, ProxyOptions, UpstreamCommand } from "./proxy.ts";

export { BUGS, setBug } from "./bugs.ts";
export type { BugName } from "./bugs.ts";

export { DEMO_SCENARIOS, PEEPAL_TOOLS, makePeepalCart } from "./demo.ts";
export type { DemoScenario, DemoStep, PeepalCart, PeepalSummary } from "./demo.ts";
