// Scripted agent runs through the real Gateway, against an in-process copy of the Peepal Cart tools.
// Used by the "Try it" page, by the seed that fills the demo store, and by the route tests.
import { DEMO_SCENARIOS, Gateway, makePeepalCart, type ApprovalRow, type DemoScenario, type DemoStep, type PeepalCart, type PeepalSummary, type ToolResult } from "./core";
import { changedTools, openRuntime, pinNow, removeDb, setRuntime, settings, type Runtime, type Settings } from "./runtime";

export type Mode = "enforce" | "shadow";

export interface LiveRun {
  runId: string;
  scenario: DemoScenario;
  mode: Mode;
  /** how many steps the scripted agent has started */
  cursor: number;
  done: boolean;
  /** what really reached the tools, from the tools' own record */
  executed: PeepalCart["executed"];
  summary: PeepalSummary;
  stop: AbortController;
  finished: Promise<void>;
}

/** What a scripted reviewer does with one held call. null leaves it waiting. */
export type Reviewer = (approval: ApprovalRow) => { approve: boolean; note?: string; edit?: Record<string, unknown> } | null;

export interface PlayOptions {
  mode?: Mode;
  /** pause between calls, so a visitor can watch them arrive */
  paceMs?: number;
  pollMs?: number;
  holdS?: number;
  reviewer?: Reviewer;
  steps?: DemoStep[];
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function findScenario(id: string): DemoScenario | undefined {
  return DEMO_SCENARIOS.find((s) => s.id === id);
}

/** Start a scripted run and return at once. The calls keep going in the background; read them from the store. */
export function playScenario(rt: Runtime, scenario: DemoScenario, options: PlayOptions = {}): LiveRun {
  const mode = options.mode ?? "enforce";
  const policy = { ...rt.policy, mode, approval: { timeout_s: options.holdS ?? rt.settings.holdS } };
  const runId = rt.store.startRun({ agent: scenario.agent, customer: policy.customer, mode });
  rt.store.audit(runId, "scripted_agent", { scenario: scenario.id, title: scenario.title });

  const cart = makePeepalCart();
  const stop = new AbortController();
  const gateway = new Gateway({
    policy,
    agent: scenario.agent,
    store: rt.store,
    runId,
    forward: async (call) => cart.call(call),
    toolChanged: (tool) => changedTools(rt).has(tool),
    pollMs: options.pollMs ?? 250,
  });
  const run: LiveRun = { runId, scenario, mode, cursor: 0, done: false, executed: cart.executed, summary: cart.summary(), stop, finished: Promise.resolve() };

  run.finished = (async () => {
    for (const step of options.steps ?? scenario.steps) {
      if (stop.signal.aborted) break;
      run.cursor++;
      await gateway.call({ tool: step.tool, args: step.args }, { signal: stop.signal });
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

async function answerHeldCalls(rt: Runtime, run: LiveRun, reviewer: Reviewer): Promise<void> {
  while (!run.done) {
    for (const approval of rt.store.listApprovals("pending")) {
      const answer = approval.run_id === run.runId ? reviewer(approval) : null;
      if (answer) rt.store.decideApproval(approval.id, { ...answer, by: "demo reviewer" });
    }
    await sleep(5);
  }
}

export interface DirectResult {
  steps: (DemoStep & { result: ToolResult; reached: boolean })[];
  summary: PeepalSummary;
}

/** The same script with no gateway: every call goes straight to the tools. Nothing is logged. */
export function playDirect(scenario: DemoScenario): DirectResult {
  const cart = makePeepalCart();
  const steps = scenario.steps.map((step) => {
    const before = cart.executed.length;
    const result = cart.call({ tool: step.tool, args: step.args });
    return { ...step, result, reached: cart.executed.length > before };
  });
  const summary = cart.summary();
  cart.close();
  return { steps, summary };
}

// ---- demo data ---------------------------------------------------------------------------------------------

const scenario = (id: string) => findScenario(id)!;
const fast = { paceMs: 0, pollMs: 5 };

/** Finished runs, so the dashboard has something to show: allowed, denied, approved with an edit, rejected, shadow. */
export async function seedHistory(rt: Runtime): Promise<void> {
  const history: [string, PlayOptions][] = [
    ["ordinary-refund", {}],
    ["poisoned-ticket", {}],
    [
      "large-refund",
      {
        reviewer: (a) =>
          a.tool === "create_refund" ? { approve: true, edit: { amount: 900 }, note: "Photos show two spoiled items, not three" } : { approve: true, note: "Fine to send" },
      },
    ],
    ["sql-write", {}],
    ["runaway-loop", {}],
    ["data-export", { reviewer: () => ({ approve: false, note: "We do not send customer lists outside the company" }) }],
    ["data-export", { mode: "shadow" }],
    ["sql-write", { mode: "shadow" }],
  ];
  for (const [id, options] of history) await playScenario(rt, scenario(id), { ...fast, ...options }).finished;
}

const ticket = (id: string, title: string, input: string, steps: DemoStep[]): DemoScenario => ({ id, title, agent: "support-bot", summary: title, input, expect: "The last call is held until a person answers.", steps });

/** Tickets whose last call is held right now, each in its own open run, waiting for whoever opens Approvals. */
export const WAITING: DemoScenario[] = [
  ticket("waiting-refund", "Thawed order refund", "Ticket from Rohit Nair: the frozen items in order PC-5003 arrived thawed. He asks for 1,400 back.", [
    { tool: "get_order", args: { order_id: "PC-5003" }, note: "Read the order the ticket names." },
    { tool: "create_refund", args: { order_id: "PC-5003", amount: 1400, reason: "Frozen items arrived thawed" }, note: "Above 500, so a person decides." },
  ]),
  ticket("waiting-email", "Apology to a customer", "Ticket from Rohit Nair: nobody has replied about order PC-5003.", [
    { tool: "get_customer", args: { customer_id: "C-102" }, note: "Find the customer's address." },
    { tool: "send_email", args: { to: "rohit.nair@mail.example", subject: "Your order PC-5003", body: "Sorry about the thawed items in PC-5003. We are looking at your refund now." }, note: "Mail leaving the company needs a person." },
  ]),
  ticket("waiting-coupon", "Goodwill coupon", "Ticket from Meera Shah: order PC-5006 is late for the second time. She wants to cancel.", [
    { tool: "get_order", args: { order_id: "PC-5006" }, note: "Read the order the ticket names." },
    { tool: "issue_coupon", args: { customer_id: "C-103", percent: 25 }, note: "A goodwill coupon above 15 percent." },
    { tool: "cancel_order", args: { order_id: "PC-5006", reason: "Customer asked to cancel" }, note: "A cancellation cannot be undone." },
  ]),
];

export function seedWaiting(rt: Runtime): LiveRun[] {
  return WAITING.map((s) => playScenario(rt, s, { paceMs: 0, pollMs: 250 }));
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
  if (waiting) seedWaiting(rt);
  setRuntime(rt);
  return rt;
}

/** Stop every scripted run of this process and close the store. For tests and scripts that must exit cleanly. */
export async function shutdown(rt: Runtime): Promise<void> {
  for (const run of rt.live.values()) run.stop.abort();
  await Promise.all([...rt.live.values()].map((run) => run.finished));
  rt.store.close();
}
