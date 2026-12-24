// One run of one agent: every tool call comes through call(), which decides it, logs it, waits for a person
// when it is held, and only then lets it reach the real tool. No MCP wiring here (see proxy.ts), so every
// failure path can be tested with a plain function standing in for the tool.
import { addMoney, afterAttempt, afterForward, beforeLookups, checkCaps, decide, newRunState, planLookups, type Call, type Facts, type LookupOutcome, type RunState, type Verdict } from "./engine.ts";
import { readLookupAnswer } from "./lookup.ts";
import { DEFAULT_LOOKUP_TIMEOUT_S, type Policy } from "./policy.ts";
import { makeRedactor, type Redactor } from "./redact.ts";
import { applyEdit, onApproval } from "./run.ts";
import { dayOf, type ApprovalRow, type CallStatus, type LookupRecord, type Store } from "./store.ts";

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
  /**
   * What the run is about: named strings from the program that started it (a ticket's customer id, say). Fixed
   * for the run. The agent cannot read or change it. Give the same object to `store.startRun`.
   */
  context?: Record<string, string>;
  /**
   * Send a call to the real tool. The gateway also uses this for the lookups of a version 2 policy: read calls
   * it makes itself before it decides. Those carry a signal that aborts at `limits.lookup_timeout_s`.
   */
  forward: (call: Call, ctx: CallContext) => Promise<ToolResult>;
  /** has this tool's definition changed since it was pinned? */
  toolChanged?: (tool: string) => boolean;
  /** is the real server still there? */
  upstreamAlive?: () => boolean;
  /** why the policy on disk is no longer the one this gateway runs, or null while it still is (see watch.ts) */
  policyProblem?: () => string | null;
  /** how often to ask the store whether a person answered */
  pollMs?: number;
  /** the clock that says which day a `per: day` budget is counted against; the system clock by default */
  now?: () => Date;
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
    const context = this.o.context ?? {};
    let verdict: Verdict;
    let callId: string;
    let changed: boolean;
    let early: Verdict | null;
    const stale = this.stalePolicy();
    if (stale) return this.failClosed(call, stale);
    // The run as it stood when this call arrived. Lookups take time and other calls may arrive meanwhile, so the
    // step and the repeat count of this call are fixed now.
    const arrived = this.state;
    try {
      changed = this.o.toolChanged?.(call.tool) ?? false;
      early = beforeLookups(policy, agent, arrived, call, changed, context);
    } catch (e) {
      return this.failClosed(call, `it could not check the call (${message(e)})`);
    }
    this.state = afterAttempt(this.state, call);
    const step = arrived.steps + 1;

    // Checks 1 to 7 passed: fetch the facts this tool's rules read. Each lookup is logged as soon as it is back.
    let lookups: LookupRecord[] = [];
    try {
      callId = store.newCallId();
      // A tool with no lookups is decided without waiting for anything, exactly as before there were any.
      if (!early && this.hasLookups(call.tool)) lookups = await this.lookUp(callId, step, call, "decision");
    } catch (e) {
      return this.failClosed(call, `it could not write its log (${message(e)})`);
    }
    try {
      this.loadDayBudgets();
      const then: RunState = { ...this.state, steps: arrived.steps, repeats: arrived.repeats };
      verdict = decide(policy, agent, then, call, changed, { context, lookups: outcomes(lookups) });
    } catch (e) {
      return this.failClosed(call, `it could not check the call (${message(e)})`);
    }
    try {
      const status: CallStatus = !shadow && verdict.decision === "deny" ? "blocked" : "decided";
      const kept = lookups.map((l) => (l.result === undefined ? l : { ...l, result: forLog(l.result) }));
      store.recordCall({ id: callId, runId, step, tool: call.tool, args: call.args, verdict, status, lookups: kept });
    } catch (e) {
      return this.failClosed(call, `it could not write its log (${message(e)})`);
    }
    this.o.log?.(`#${step} ${call.tool}: ${verdict.decision} (${verdict.reason})${shadow && verdict.decision !== "allow" ? " [shadow: forwarded anyway]" : ""}`);

    if (shadow || verdict.decision === "allow") return this.send(callId, call, verdict, ctx);
    if (verdict.decision === "deny") return blocked(because(verdict));
    return this.hold(callId, step, call, verdict, ctx);
  }

  /**
   * Make the lookups a call of this tool needs, in the order they are written, and stop at the first one that
   * fails. They go to the tool server through the same `forward` as any call, but they are the gateway's own:
   * not a step, not a repeat, no cost, and the agent never sees the answer. Nothing is kept for the next call.
   * Throws only when the log cannot be written.
   */
  private async lookUp(callId: string, step: number, call: Call, at: LookupRecord["at"]): Promise<LookupRecord[]> {
    const { policy, store, runId } = this.o;
    const made: LookupRecord[] = [];
    for (const plan of planLookups(policy, call, this.o.context ?? {})) {
      let record: LookupRecord;
      if (!plan.ok) record = { name: plan.name, tool: plan.tool, ok: false, why: plan.why, at };
      else if (this.o.toolChanged?.(plan.tool)) {
        record = { name: plan.name, tool: plan.tool, args: plan.args, ok: false, why: `the definition of "${plan.tool}" changed since it was pinned`, at };
      } else record = { name: plan.name, tool: plan.tool, args: plan.args, ...(await this.ask({ tool: plan.tool, args: plan.args })), at };
      store.logLookup(runId, callId, step, { ...record, ...(record.result === undefined ? {} : { result: forLog(record.result) }) });
      this.o.log?.(`#${step} lookup ${plan.name} (${plan.tool}): ${record.ok ? "ok" : `failed, ${record.why}`}`);
      made.push(record);
      if (!record.ok) break;
    }
    return made;
  }

  private hasLookups(tool: string): boolean {
    const defined = this.o.policy.tools[tool]?.lookups;
    return defined !== undefined && Object.keys(defined).length > 0;
  }

  /** One lookup call, with the timeout. Never throws: every way it can go wrong is a failed lookup. */
  private async ask(call: Call): Promise<{ ok: true; result: Record<string, unknown> } | { ok: false; why: string; result?: unknown }> {
    const timeoutS = this.o.policy.limits.lookup_timeout_s ?? DEFAULT_LOOKUP_TIMEOUT_S;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<"late">((resolve) => (timer = setTimeout(() => resolve("late"), timeoutS * 1000)));
    try {
      const asked = Promise.resolve().then(() => this.o.forward(call, { signal: abort.signal }));
      asked.catch(() => {}); // an answer or an error that comes after the timeout is dropped
      const answer = await Promise.race([asked, late]);
      if (answer === "late") {
        abort.abort();
        return { ok: false, why: `"${call.tool}" did not answer within ${timeoutS} seconds` };
      }
      const outcome = readLookupAnswer(answer);
      return outcome.ok ? outcome : { ...outcome, result: answer };
    } catch (e) {
      return { ok: false, why: "the call to the tool failed", result: { error: message(e) } };
    } finally {
      clearTimeout(timer);
    }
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
    return dayOf(this.o.now?.() ?? new Date(), this.o.policy.timezone);
  }

  /** Park the call, wait for a person, and act on the answer. Anything but a clean approval is not forwarded. */
  private async hold(callId: string, step: number, call: Call, verdict: Verdict, ctx: CallContext): Promise<ToolResult> {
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
      // The world may have moved while the call waited. The lookups are made again, for the arguments that would
      // be sent, and checks 8 to 12 run again on what they say now.
      const edit = store.takeEdit(row.id) ?? undefined;
      const final = edit ? { tool: call.tool, args: applyEdit(call.args, edit) } : call;
      const lookups = this.hasLookups(call.tool) ? await this.lookUp(callId, step, final, "approval") : [];
      this.loadDayBudgets();
      const facts: Facts = { context: this.o.context ?? {}, lookups: outcomes(lookups) };
      const answer = onApproval(policy, this.state, call, edit, facts);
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

/** The lookups that were made, as the engine reads them. One that was not made is simply absent, and counts as failed. */
function outcomes(made: LookupRecord[]): Record<string, LookupOutcome> {
  return Object.fromEntries(made.map((l): [string, LookupOutcome] => [l.name, l.ok ? { ok: true, result: l.result as Record<string, unknown> } : { ok: false, why: l.why ?? "it failed" }]));
}

function blocked(why: string): ToolResult {
  return errorResult(`Blocked by checkpost: ${why}. The call was not run. Do not retry it.`);
}

function errorResult(text: string): ToolResult {
  return { content: [{ type: "text", text }], isError: true };
}

/** Results can be large; the log keeps the start of the big ones. */
function forLog(result: unknown): unknown {
  const text = JSON.stringify(result);
  return text.length <= MAX_LOGGED_RESULT ? result : { truncated: true, bytes: text.length, start: text.slice(0, 2000) };
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const because = (v: Verdict) => `${v.detail.replace(/\.$/, "")} (reason: ${v.reason})`;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
