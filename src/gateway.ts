// One run of one agent: every tool call comes through call(), which decides it, logs it, waits for a person
// when it is held, and only then lets it reach the real tool. No MCP wiring here (see proxy.ts), so every
// failure path can be tested with a plain function standing in for the tool.
import { addMoney, afterAttempt, afterForward, checkCaps, decide, newRunState, type Call, type RunState, type Verdict } from "./engine.ts";
import type { Policy } from "./policy.ts";
import { makeRedactor, type Redactor } from "./redact.ts";
import { onApproval } from "./run.ts";
import { dayOf, type ApprovalRow, type CallStatus, type Store } from "./store.ts";

/** An MCP tool result. Only the parts the gateway itself writes are spelled out. */
export interface ToolResult {
  content?: unknown[];
  isError?: boolean;
  [key: string]: unknown;
}

export interface CallContext {
  /** the agent gave up on this call */
  signal?: AbortSignal;
  /** called while a held call waits, so the agent's client knows it is still alive */
  progress?: (elapsedS: number, totalS: number, message: string) => void;
}

export interface GatewayOptions {
  policy: Policy;
  agent: string;
  store: Store;
  runId: string;
  /** send the call to the real tool */
  forward: (call: Call, ctx: CallContext) => Promise<ToolResult>;
  /** has this tool's definition changed since it was pinned? */
  toolChanged?: (tool: string) => boolean;
  /** is the real server still there? */
  upstreamAlive?: () => boolean;
  /** why the policy on disk is no longer the one this gateway runs, or null while it still is (see watch.ts) */
  policyProblem?: () => string | null;
  /** how often to ask the store whether a person answered */
  pollMs?: number;
  log?: (line: string) => void;
}

const MAX_LOGGED_RESULT = 64_000;

export class Gateway {
  private state: RunState = newRunState();
  private redact: Redactor;
  private o: GatewayOptions;
  private loggedStale: string | null = null;

  constructor(options: GatewayOptions) {
    this.o = options;
    this.redact = makeRedactor(options.policy.redact);
  }

  /** Decide one call and carry the decision out. Always answers; never throws. */
  async call(call: Call, ctx: CallContext = {}): Promise<ToolResult> {
    const { policy, agent, store, runId } = this.o;
    const shadow = policy.mode === "shadow";
    let verdict: Verdict;
    let callId: string;
    const stale = this.stalePolicy();
    if (stale) return this.failClosed(call, stale);
    try {
      this.loadDayBudgets();
      verdict = decide(policy, agent, this.state, call, this.o.toolChanged?.(call.tool) ?? false);
    } catch (e) {
      return this.failClosed(call, `it could not check the call (${message(e)})`);
    }
    this.state = afterAttempt(this.state, call);
    try {
      const status: CallStatus = !shadow && verdict.decision === "deny" ? "blocked" : "decided";
      callId = store.recordCall({ runId, step: this.state.steps, tool: call.tool, args: call.args, verdict, status });
    } catch (e) {
      return this.failClosed(call, `it could not write its log (${message(e)})`);
    }
    this.o.log?.(`#${this.state.steps} ${call.tool}: ${verdict.decision} (${verdict.reason})${shadow && verdict.decision !== "allow" ? " [shadow: forwarded anyway]" : ""}`);

    if (shadow || verdict.decision === "allow") return this.send(callId, call, verdict, ctx);
    if (verdict.decision === "deny") return blocked(because(verdict));
    return this.hold(callId, call, verdict, ctx);
  }

  /** `per: day` budgets are shared by every run on the same store, so they are read fresh each time. */
  private loadDayBudgets(): void {
    const used = this.o.store.dayUsage(this.today());
    const usage = { ...this.state.usage };
    for (const b of this.o.policy.budgets) if (b.per === "day") usage[b.name] = used[b.name] ?? 0;
    this.state = { ...this.state, usage };
  }

  /** The reason this gateway may no longer decide calls, when the policy file is not the one it loaded. Logged once. */
  private stalePolicy(): string | null {
    let why: string | null;
    try {
      why = this.o.policyProblem?.() ?? null;
    } catch (e) {
      why = `the policy file could not be checked (${message(e)})`;
    }
    if (why && why !== this.loggedStale) {
      this.loggedStale = why;
      this.tryLog(() => this.o.store.audit(this.o.runId, "policy_changed", { why }));
    }
    return why;
  }

  /** Today in the policy's time zone: the day a `per: day` budget is counted against. */
  private today(): string {
    return dayOf(new Date(), this.o.policy.timezone);
  }

  /** Park the call, wait for a person, and act on the answer. Anything but a clean approval is not forwarded. */
  private async hold(callId: string, call: Call, verdict: Verdict, ctx: CallContext): Promise<ToolResult> {
    const { policy, store, runId, agent } = this.o;
    const timeoutS = policy.approval.timeout_s;
    let row: ApprovalRow;
    try {
      row = store.createApproval({ callId, runId, agent, tool: call.tool, args: call.args, verdict, timeoutS });
      this.o.log?.(`held as ${row.id}: ${verdict.detail}  ->  checkpost approve ${row.id} | checkpost reject ${row.id}`);
      row = await this.waitForAnswer(row, timeoutS, ctx);
    } catch (e) {
      return this.failClosed(call, `it could not reach a person for approval (${message(e)})`, callId);
    }

    if (row.status !== "approved") {
      const why = row.status === "rejected" ? `a person rejected it${row.note ? ` (${row.note})` : ""}` : row.status === "timeout" ? `nobody approved it within ${timeoutS} seconds` : "the request was cancelled while it waited for approval";
      return this.finish(callId, row.status as CallStatus, `"${call.tool}" needed approval and ${why}`);
    }
    try {
      this.loadDayBudgets();
      const answer = onApproval(policy, this.state, call, store.takeEdit(row.id) ?? undefined);
      if (!answer.ok) return this.finish(callId, "refused", `"${call.tool}" was approved, but it can no longer go through: ${because(answer.verdict)}`);
      return await this.send(callId, answer.call, verdict, ctx, answer.call !== call);
    } catch (e) {
      return this.failClosed(call, `it could not act on the approval (${message(e)})`, callId);
    }
  }

  private async waitForAnswer(row: ApprovalRow, timeoutS: number, ctx: CallContext): Promise<ApprovalRow> {
    const { store } = this.o;
    const started = Date.now();
    const deadline = started + timeoutS * 1000;
    while (row.status === "pending") {
      if (ctx.signal?.aborted) return store.closeApproval(row.id, "cancelled");
      if (Date.now() >= deadline) return store.closeApproval(row.id, "timeout");
      await sleep(Math.min(this.o.pollMs ?? 500, deadline - Date.now()));
      ctx.progress?.(Math.round((Date.now() - started) / 1000), timeoutS, `Waiting for a person to approve ${row.id}`);
      const fresh = store.getApproval(row.id);
      if (!fresh) throw new Error(`approval ${row.id} disappeared from the store`);
      row = fresh;
    }
    return row;
  }

  /**
   * The point of no return. In one store transaction: read the day budgets again, check the caps one last time
   * (another run may have used the budget a moment ago), book the usage and log that the call is going out.
   * Only after that commit does the call reach the tool.
   */
  private async send(callId: string, call: Call, verdict: Verdict, ctx: CallContext, edited = false): Promise<ToolResult> {
    const { policy, store } = this.o;
    if (this.o.upstreamAlive && !this.o.upstreamAlive()) {
      return this.failClosed(call, "the tool server behind it is not running", callId);
    }
    const stale = this.stalePolicy(); // a held call may have waited through a policy change
    if (stale) return this.failClosed(call, stale, callId);
    let late: Verdict | null;
    try {
      late = store.transaction(() => {
        this.loadDayBudgets();
        const no = policy.mode === "shadow" ? null : checkCaps(policy, this.state, call);
        if (no) return no;
        const next = afterForward(policy, this.state, call, verdict);
        for (const b of policy.budgets) {
          if (b.per === "day" && b.tool === call.tool) store.addUsage(this.today(), b.name, addMoney(next.usage[b.name]!, -(this.state.usage[b.name] ?? 0)));
        }
        store.updateCall(callId, "call_forwarded", { status: "forwarded", forwarded: true, ...(edited ? { sentArgs: call.args } : {}) });
        this.state = next;
        return null;
      });
    } catch (e) {
      return this.failClosed(call, `it could not write its log (${message(e)})`, callId);
    }
    if (late) return this.finish(callId, "refused", because(late));

    let result: ToolResult;
    try {
      result = this.redact(await this.o.forward(call, ctx));
    } catch (e) {
      const text = `checkpost sent "${call.tool}" to the tool but got no answer (${message(e)}). It may or may not have run. Do not retry it; ask a person to check.`;
      this.tryLog(() => store.updateCall(callId, "call_failed", { status: "failed", error: message(e), done: true }));
      return errorResult(text);
    }
    try {
      store.updateCall(callId, "call_finished", { status: "forwarded", result: forLog(result), done: true });
    } catch (e) {
      return errorResult(`"${call.tool}" ran, but checkpost could not log its result (${message(e)}), so the result is withheld. Do not retry it.`);
    }
    return result;
  }

  /** A call that ends without reaching the tool: log where it ended and tell the agent. */
  private finish(callId: string, status: CallStatus, why: string): ToolResult {
    try {
      this.o.store.updateCall(callId, `call_${status}`, { status, error: why, done: true });
    } catch (e) {
      this.o.log?.(`could not log the end of ${callId}: ${message(e)}`);
    }
    this.o.log?.(`not forwarded: ${why}`);
    return blocked(why);
  }

  /** Something the gateway depends on is broken. The call does not go through. */
  private failClosed(call: Call, why: string, callId?: string): ToolResult {
    this.o.log?.(`FAIL CLOSED ${call.tool}: ${why}`);
    if (callId) this.tryLog(() => this.o.store.updateCall(callId, "call_failed", { status: "failed", error: why, done: true }));
    return errorResult(`checkpost did not run "${call.tool}" because ${why}. Nothing was sent to the tool. Do not retry it; tell a person the gateway needs attention.`);
  }

  private tryLog(write: () => void): void {
    try {
      write();
    } catch (e) {
      this.o.log?.(`could not write to the store: ${message(e)}`);
    }
  }
}

function blocked(why: string): ToolResult {
  return errorResult(`Blocked by checkpost: ${why}. The call was not run. Do not retry it.`);
}

function errorResult(text: string): ToolResult {
  return { content: [{ type: "text", text }], isError: true };
}

/** Results can be large; the log keeps the start of the big ones. */
function forLog(result: ToolResult): unknown {
  const text = JSON.stringify(result);
  return text.length <= MAX_LOGGED_RESULT ? result : { truncated: true, bytes: text.length, start: text.slice(0, 2000) };
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const because = (v: Verdict) => `${v.detail.replace(/\.$/, "")} (reason: ${v.reason})`;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
