// The one door to the core. Everything the dashboard decides, stores or replays comes from ../src.
// This lists the files instead of importing ../src/index.ts because that also pulls in the stdio proxy and the
// MCP SDK, which a dashboard does not use (and Next reads any file called src/proxy.ts as its own request proxy).
export { loadPolicyFile, parsePolicy, patternMatches } from "../../src/policy.ts";
export type { Policy, PolicyProblem, Rule, Tool } from "../../src/policy.ts";
export { afterAttempt, afterForward, checkArguments, checkCaps, decide, newRunState } from "../../src/engine.ts";
export type { Call, Decision, Reason, RunState, Verdict } from "../../src/engine.ts";
export { applyEdit, onApproval, simulate } from "../../src/run.ts";
export { makeRedactor } from "../../src/redact.ts";
export { Store, dayOf } from "../../src/store.ts";
export type { ApprovalRow, ApprovalStatus, CallRow, CallStatus, RunRow } from "../../src/store.ts";
export type { AuditEntry, ChainReport } from "../../src/audit.ts";
export { compareWithLock, makeLock, readLock, toolHash, writeLock } from "../../src/pin.ts";
export type { LockFile, ToolDefinition } from "../../src/pin.ts";
export { Gateway } from "../../src/gateway.ts";
export type { ToolResult } from "../../src/gateway.ts";
export { DEMO_SCENARIOS, PEEPAL_TOOLS, makePeepalCart } from "../../src/demo.ts";
export type { DemoScenario, DemoStep, PeepalCart, PeepalSummary } from "../../src/demo.ts";
