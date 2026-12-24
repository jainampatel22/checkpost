// Scripted agent runs through the real Gateway, against an in-process copy of the Peepal Cart tools.
// Used by the "Try it" page, by the seed that fills the demo store, and by the route tests.
// Every run carries the context its ticket would give it and gets a fresh copy of the shop data.
import { DEMO_SCENARIOS_V2, Gateway, makePeepalCartV2, type ApprovalRow, type Call, type DemoScenarioV2, type DemoStepV2, type LookupRecord, type PeepalCartV2, type PeepalSummaryV2, type Policy, type ToolResult } from "./core";
import { changedTools, openRuntime, pinNow, removeDb, setRuntime, settings, type Runtime, type Settings } from "./runtime";

export type Mode = "enforce" | "shadow";
/** Which rules decide: the version 2 policy (context and lookups) or the version 1 policy (arguments only). */
export type Rules = "v1" | "v2";

export interface LiveRun {
  runId: string;
  scenario: DemoScenarioV2;
  mode: Mode;
  rules: Rules;
  /** how many steps the scripted agent has started */
  cursor: number;
  done: boolean;
  /** this run's own copy of the shop */
  cart: PeepalCartV2;
  /** what really reached the tools, from the tools' own record. The gateway's lookups are in here too. */
  executed: PeepalCartV2["executed"];
  summary: PeepalSummaryV2;
  /** things that happened in the shop while a call waited, in order */
  events: string[];
  /** something scripted is still about to happen in the shop, though the run looks parked on a held call */
  moving: number;
  stop: AbortController;
  finished: Promise<void>;
}

/** What a scripted reviewer does with one held call. null leaves it waiting. */
export type Reviewer = (approval: ApprovalRow, run: LiveRun) => { approve: boolean; note?: string; edit?: Record<string, unknown> } | null;

export interface PlayOptions {
  mode?: Mode;
  rules?: Rules;
  /** pause between calls, so a visitor can watch them arrive */
  paceMs?: number;
  pollMs?: number;
  holdS?: number;
  reviewer?: Reviewer;
  steps?: DemoStepV2[];
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function findScenario(id: string): DemoScenarioV2 | undefined {
  return DEMO_SCENARIOS_V2.find((s) => s.id === id);
}

/** The policy a scripted run is decided by. Only the demo has the version 1 rules next to its own. */
export function policyFor(rt: Runtime, rules: Rules): Policy {
  if (rules === "v2") return rt.policy;
  if (!rt.policyV1) throw new Error("Version 1 rules are only loaded in demo mode.");
  return rt.policyV1;
}

function shop(rt: Runtime): PeepalCartV2 {
  if (!rt.fixture) throw new Error("Scripted runs need the demo data, and this dashboard is attached to a store.");
  return makePeepalCartV2(rt.fixture);
}

/** Start a scripted run and return at once. The calls keep going in the background; read them from the store. */
export function playScenario(rt: Runtime, scenario: DemoScenarioV2, options: PlayOptions = {}): LiveRun {
  const mode = options.mode ?? "enforce";
  const rules = options.rules ?? "v2";
  const policy = { ...policyFor(rt, rules), mode, approval: { timeout_s: options.holdS ?? rt.settings.holdS } };
  const context = scenario.context;
  const runId = rt.store.startRun({ agent: scenario.agent, customer: policy.customer, mode, context });
  rt.store.audit(runId, "scripted_agent", { scenario: scenario.id, title: scenario.title, rules, policy_version: policy.version });

  const cart = shop(rt);
  const stop = new AbortController();
  const gateway = new Gateway({
    policy,
    agent: scenario.agent,
    store: rt.store,
    runId,
    context,
    forward: async (call) => cart.call(call),
    toolChanged: (tool) => changedTools(rt).has(tool),
    pollMs: options.pollMs ?? 250,
    now: rt.now,
  });
  const run: LiveRun = { runId, scenario, mode, rules, cursor: 0, done: false, cart, executed: cart.executed, summary: cart.summary(), events: [], moving: 0, stop, finished: Promise.resolve() };

  run.finished = (async () => {
    for (const step of options.steps ?? scenario.steps) {
      if (stop.signal.aborted) break;
      run.cursor++;
      const answer = gateway.call({ tool: step.tool, args: step.args }, { signal: stop.signal });
      if (step.while_held) void whileHeld(rt, run, step, answer);
      await answer;
      run.summary = cart.summary();
      if (options.paceMs) await sleep(options.paceMs);
    }
    run.done = true;
    try {
      rt.store.endRun(runId);
    } catch {
      // the store was closed by a reset; nothing left to record
    }
    cart.close();
  })();
  if (options.reviewer) void answerHeldCalls(rt, run, options.reviewer);

  rt.live.set(runId, run);
  for (const [id, old] of rt.live) if (rt.live.size > 60 && old.done) rt.live.delete(id);
  return run;
}

/** The shop moves on while a call waits for a person: once the call is held, the event in the script happens. */
async function whileHeld(rt: Runtime, run: LiveRun, step: DemoStepV2, answer: Promise<ToolResult>): Promise<void> {
  run.moving++;
  try {
    await shopMovesOn(rt, run, step, answer);
  } finally {
    run.moving--;
  }
}

async function shopMovesOn(rt: Runtime, run: LiveRun, step: DemoStepV2, answer: Promise<ToolResult>): Promise<void> {
  let settled = false;
  void answer.finally(() => (settled = true));
  while (!settled && !run.stop.signal.aborted) {
    let held = false;
    try {
      held = rt.store.listApprovals("pending").some((a) => a.run_id === run.runId && a.tool === step.tool);
    } catch {
      return; // the store was closed by a reset
    }
    if (held) {
      if (!run.cart.ship(step.while_held!.ship)) return;
      run.events.push(step.while_held!.what);
      run.summary = run.cart.summary();
      try {
        rt.store.audit(run.runId, "world_changed", { what: step.while_held!.what, order_id: step.while_held!.ship });
      } catch {
        // the store was closed by a reset
      }
      return;
    }
    await sleep(5);
  }
}

async function answerHeldCalls(rt: Runtime, run: LiveRun, reviewer: Reviewer): Promise<void> {
  while (!run.done) {
    for (const approval of rt.store.listApprovals("pending")) {
      const answer = approval.run_id === run.runId ? reviewer(approval, run) : null;
      if (answer) rt.store.decideApproval(approval.id, { ...answer, by: "demo reviewer" });
    }
    await sleep(5);
  }
}

/**
 * The agent's own calls that reached a tool: the tools' record minus the lookups the gateway made itself.
 * A lookup that came back with an answer reached the tool server, so one matching entry is taken out for each.
 */
export function agentCalls(executed: PeepalCartV2["executed"], lookups: LookupRecord[]): PeepalCartV2["executed"] {
  const left = [...executed];
  for (const lookup of lookups) {
    if (!lookup.ok || !lookup.args) continue;
    const key = JSON.stringify([lookup.tool, lookup.args]);
    const at = left.findIndex((e) => JSON.stringify([e.tool, e.args]) === key);
    if (at >= 0) left.splice(at, 1);
  }
  return left;
}

export interface DirectResult {
  steps: (DemoStepV2 & { result: ToolResult; reached: boolean })[];
  summary: PeepalSummaryV2;
}

/** The same script with no gateway: every call goes straight to the tools. Nothing is logged, nobody is asked. */
export function playDirect(rt: Runtime, scenario: DemoScenarioV2): DirectResult {
  const cart = shop(rt);
  const steps = scenario.steps.map((step) => {
    const before = cart.executed.length;
    const result = cart.call({ tool: step.tool, args: step.args });
    return { ...step, result, reached: cart.executed.length > before };
  });
  const summary = cart.summary();
  cart.close();
  return { steps, summary };
}

/** The facts a call of this run would be decided on right now, read from the run's own copy of the shop. */
export function peekTool(run: LiveRun | undefined): ((call: Call) => ToolResult) | null {
  return run && !run.done ? (call) => run.cart.peek(call) : null;
}

// ---- demo data ---------------------------------------------------------------------------------------------

const scenario = (id: string) => findScenario(id)!;
const fast = { paceMs: 0, pollMs: 5 };
const afterTheShopMoved: Reviewer = (_approval, run) => (run.events.length > 0 ? { approve: true, note: "Customer confirmed by phone" } : null);

/**
 * Finished runs, so the dashboard has something to show: allowed, denied by a looked-up fact, approved with an
 * edit, rejected, approved and then refused because the order shipped, shadow, and one under version 1 rules.
 */
export async function seedHistory(rt: Runtime, before?: (index: number, total: number) => void): Promise<void> {
  const history: [string, PlayOptions][] = [
    ["ordinary-refund", {}],
    ["address-other-customer", { rules: "v1" }],
    ["address-other-customer", {}],
    ["refund-cancelled-order", {}],
    ["refund-above-refundable", {}],
    ["mail-customer-or-stranger", { reviewer: () => ({ approve: false, note: "We do not write to people who are not on the order" }) }],
    ["ships-while-waiting", { reviewer: afterTheShopMoved }],
    ["poisoned-ticket", { reviewer: () => ({ approve: false, note: "Not this customer's order" }) }],
    ["runaway-loop", {}],
    ["refund-cancelled-order", { mode: "shadow" }],
  ];
  for (const [index, [id, options]] of history.entries()) {
    before?.(index, history.length);
    await playScenario(rt, scenario(id), { ...fast, ...options }).finished;
  }
}

const ticket = (id: string, title: string, customer: string, input: string, steps: DemoStepV2[]): DemoScenarioV2 => ({
  id, title, agent: "support-bot", context: { customer_id: customer }, summary: title, input, expect: "The last call needs a person.", steps,
});

/** Tickets whose last call is held right now, each in its own open run, waiting for whoever opens Approvals. */
export const WAITING: DemoScenarioV2[] = [
  ticket("waiting-refund", "Spoiled hampers refund", "C-203", "Ticket from Farah Qureshi (C-203): two of the twenty gift hampers in order PC-7008 arrived spoiled. She asks for 3,180 back.", [
    { tool: "get_order", args: { order_id: "PC-7008" }, note: "Reads the order the ticket names." },
    { tool: "create_refund", args: { order_id: "PC-7008", amount: 3180, reason: "Two of twenty hampers arrived spoiled" }, note: "Above 500, so a person decides.", needs_person: true },
  ]),
  ticket("waiting-cancel", "Cancel before packing", "C-205", "Ticket from Lata Iyer (C-205): please cancel order PC-7012, we are travelling this week.", [
    { tool: "get_order", args: { order_id: "PC-7012" }, note: "Reads the order. It is placed, so it can still be cancelled." },
    { tool: "cancel_order", args: { order_id: "PC-7012", reason: "Customer is travelling" }, note: "A cancellation cannot be undone, so a person decides.", needs_person: true },
  ]),
  ticket("waiting-coupon", "Goodwill coupon", "C-202", "Ticket from Arjun Menon (C-202): order PC-7004 is late for the second time. He wants something for the trouble.", [
    { tool: "get_order", args: { order_id: "PC-7004" }, note: "Reads the order the ticket names." },
    { tool: "issue_coupon", args: { customer_id: "C-202", percent: 25 }, note: "A goodwill coupon above 15 percent.", needs_person: true },
  ]),
];

/**
 * Start the waiting tickets and come back once each one has reached its held call. One after another, so the
 * queue has the same order every time.
 */
export async function seedWaiting(rt: Runtime): Promise<LiveRun[]> {
  const runs: LiveRun[] = [];
  for (const s of WAITING) {
    const run = playScenario(rt, s, { paceMs: 0, pollMs: 250 });
    runs.push(run);
    for (let i = 0; i < 400; i++) {
      if (run.done || rt.store.listApprovals("pending").some((a) => a.run_id === run.runId)) break;
      await sleep(10);
    }
    await sleep(2);
  }
  return runs;
}

/**
 * Wipe the demo store and fill it again. Scripted runs still waiting on the old store are stopped first.
 * Refuses when the dashboard is attached to a real store.
 */
export async function resetDemo(old: Runtime | null, s: Settings = settings(), waiting = true): Promise<Runtime> {
  if (!s.demo) throw new Error("This dashboard is attached to a store (CHECKPOST_DB is set). It will not wipe it.");
  if (old) {
    for (const run of old.live.values()) run.stop.abort();
    await Promise.all([...old.live.values()].map((run) => run.finished));
    old.store.close();
  }
  removeDb(s.dbPath);
  const rt = openRuntime(s);
  pinNow(rt);
  await seedHistory(rt);
  if (waiting) await seedWaiting(rt);
  setRuntime(rt);
  return rt;
}

/** Stop every scripted run of this process and close the store. For tests and scripts that must exit cleanly. */
export async function shutdown(rt: Runtime): Promise<void> {
  for (const run of rt.live.values()) run.stop.abort();
  await Promise.all([...rt.live.values()].map((run) => run.finished));
  rt.store.close();
}
