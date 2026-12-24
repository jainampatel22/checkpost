// The one door to the core. Everything the dashboard decides, stores or replays comes from ../src.
// This lists the files instead of importing ../src/index.ts because that also pulls in the stdio proxy and the
// MCP SDK, which a dashboard does not use (and Next reads any file called src/proxy.ts as its own request proxy).
export { loadPolicyFile, parsePolicy, patternMatches, splitPath } from "../../src/policy.ts";
export type { Condition, Lookup, Policy, PolicyProblem, Rule, Tool } from "../../src/policy.ts";
export { locate } from "../../src/conditions.ts";
export type { Scope } from "../../src/conditions.ts";
export { afterAttempt, afterForward, beforeLookups, checkArguments, checkCaps, decide, missingContext, newRunState, planLookups } from "../../src/engine.ts";
export type { Call, Decision, Facts, LookupOutcome, PlannedLookup, Reason, RunState, Verdict } from "../../src/engine.ts";
export { applyEdit, lookupFacts, onApproval, simulate } from "../../src/run.ts";
export { readLookupAnswer } from "../../src/lookup.ts";
export { makeRedactor } from "../../src/redact.ts";
export { Store, dayOf } from "../../src/store.ts";
export type { ApprovalRow, ApprovalStatus, CallRow, CallStatus, LookupRecord, RunRow, StoreOptions } from "../../src/store.ts";
export type { AuditEntry, ChainReport } from "../../src/audit.ts";
export { compareWithLock, makeLock, readLock, toolHash, writeLock } from "../../src/pin.ts";
export type { LockFile, ToolDefinition } from "../../src/pin.ts";
export { Gateway } from "../../src/gateway.ts";
export type { ToolResult } from "../../src/gateway.ts";
export type { PeepalSummary } from "../../src/demo.ts";
export { DEMO_SCENARIOS_V2, PEEPAL_TOOLS_V2, makePeepalCartV2, readPeepalFixture } from "../../src/demo-v2.ts";
export type { DemoScenarioV2, DemoStepV2, PeepalCartV2, PeepalFixture, PeepalSummaryV2 } from "../../src/demo-v2.ts";
