// The hosted demo runs on several server processes, and any request can land on any of them. Each visitor's
// demo is rebuilt from the list of what they did, which their browser carries in cookies. These tests play a
// visit twice: once on one process, and once with a switch before every single request, where the process
// forgets every runtime it holds and deletes every file. Both must give the same answers, byte for byte:
// ids, statuses, counts, the run detail, the audit chain.
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as getApproval, POST as answer } from "@/app/api/approvals/[id]/route";
import { GET as listApprovals } from "@/app/api/approvals/route";
import { POST as reset } from "@/app/api/demo/reset/route";
import { GET as health } from "@/app/api/health/route";
import { GET as getRun } from "@/app/api/runs/[id]/route";
import { GET as getTools, POST as tools } from "@/app/api/tools/route";
import { POST as tryIt } from "@/app/api/try/route";
import Overview from "@/app/app/page";
import RunPage from "@/app/app/runs/[id]/page";
import RunsPage from "@/app/app/runs/page";
import type { ApprovalView } from "@/lib/data";
import { JOURNAL_COOKIE, MAX_ENTRIES, SID_COOKIE, bucketOf, readVisit, visitCookies } from "@/lib/journal";
import { settings } from "@/lib/runtime";
import { KEPT_AT_MOST, forgetEverything } from "@/lib/visits";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "checkpost-instances-"));
const standIn = path.join(process.cwd(), "demo", "stand-in-policy-v2.yaml");
process.env.CHECKPOST_DEMO_DB = path.join(dir, "demo.db");
process.env.CHECKPOST_SESSIONS = "1";
process.env.CHECKPOST_POLICY = standIn;
delete process.env.CHECKPOST_DB;
delete process.env.VERCEL;

// a page has no request to read: it asks the framework for the cookies of the browser it is rendered for
const page = vi.hoisted(() => ({ cookies: [] as { name: string; value: string }[] }));
vi.mock("next/headers", () => ({ cookies: async () => ({ getAll: () => page.cookies }) }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
  useRouter: () => ({ refresh: () => {}, push: () => {} }),
  usePathname: () => "/app",
}));

const T0 = Date.parse("2026-12-24T10:20:30Z");
// only the date is under the test's control; timers run as usual
vi.useFakeTimers({ toFake: ["Date"] });

/** What happens between two requests. `sameServer` does nothing; `otherServer` is a process that has seen nobody. */
type Between = () => Promise<void>;
const sameServer: Between = async () => {};
const otherServer: Between = () => forgetEverything();
let between: Between = sameServer;
let switches = 0;

/** A browser: it keeps the cookies it is given and sends them back. */
class Browser {
  jar = new Map<string, string>();

  /** A browser that already has a visit with this id and nothing in it, so that two plays can be compared. */
  static withVisit(sid: string): Browser {
    const browser = new Browser();
    browser.take(visitCookies({ sid, base: bucketOf(Date.now()), entries: [] }, false)!);
    return browser;
  }

  get cookie(): string {
    return [...this.jar].map(([name, value]) => `${name}=${value}`).join("; ");
  }

  take(lines: string[]): void {
    for (const line of lines) {
      const pair = line.split(";")[0]!;
      const name = pair.slice(0, pair.indexOf("="));
      const value = pair.slice(pair.indexOf("=") + 1);
      if (value === "" || /Max-Age=0\b/.test(line)) this.jar.delete(name);
      else this.jar.set(name, value);
    }
  }

  request(body?: unknown): Request {
    const headers: Record<string, string> = {};
    if (this.cookie) headers.cookie = this.cookie;
    if (body !== undefined) headers["content-type"] = "application/json";
    return new Request("http://test.local/", { method: body === undefined ? "GET" : "POST", headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  }

  get entries(): number {
    return readVisit(this.cookie).entries.length;
  }
}

interface Answer<T = any> {
  status: number;
  body: T;
}

const withId = (id: string) => ({ params: Promise.resolve({ id }) });

/** One request: first whatever happens between requests, then the handler, then the browser keeps the cookies. */
async function send(browser: Browser, handler: (request: Request) => Promise<Response>, body?: unknown): Promise<Answer> {
  await between();
  switches++;
  const response = await handler(browser.request(body));
  browser.take(response.headers.getSetCookie());
  return { status: response.status, body: await response.json() };
}

/** One page, rendered on the server for this browser. */
async function render(browser: Browser, make: () => Promise<unknown>): Promise<Answer<string>> {
  await between();
  switches++;
  page.cookies = [...browser.jar].map(([name, value]) => ({ name, value }));
  try {
    return { status: 200, body: renderToStaticMarkup((await make()) as React.ReactElement) };
  } catch (e) {
    if ((e as Error).message === "NOT_FOUND") return { status: 404, body: "" };
    throw e;
  }
}

const api = {
  health: async (b: Browser) => {
    const { status, body } = await send(b, health);
    // which process answered, and how long it took to build, are the only things allowed to differ
    const { instance, started_at, visit, ...rest } = body;
    const { built_ms, kept_here, ...known } = visit;
    expect(typeof instance).toBe("string");
    return { status, body: { ...rest, visit: known } };
  },
  start: (b: Browser, scenario: string, rules: string, mode?: string) => send(b, tryIt, { scenario, rules, ...(mode ? { mode } : {}) }),
  run: (b: Browser, id: string) => send(b, (request) => getRun(request, withId(id))),
  approvals: (b: Browser) => send(b, listApprovals) as Promise<Answer<{ pending: ApprovalView[]; decided: ApprovalView[] }>>,
  approval: (b: Browser, id: string) => send(b, (request) => getApproval(request, withId(id))) as Promise<Answer<ApprovalView>>,
  answer: (b: Browser, id: string, body: unknown) => send(b, (request) => answer(request, withId(id)), body),
  tools: (b: Browser) => send(b, getTools),
  switchTools: (b: Browser, action: string) => send(b, tools, { action }),
  reset: (b: Browser) => send(b, reset, {}),
  runPage: (b: Browser, id: string) => render(b, () => RunPage({ params: Promise.resolve({ id }) })),
  runsPage: (b: Browser) => render(b, () => RunsPage()),
  overviewPage: (b: Browser) => render(b, () => Overview()),
};

const heldFor = (list: Answer<{ pending: ApprovalView[] }>, runId: string) => list.body.pending.find((p) => p.approval.run_id === runId)!;
const seeded = (list: Answer<{ pending: ApprovalView[] }>, tool: string) => list.body.pending.find((p) => p.approval.tool === tool)!;

type Line = { what: string } & Answer;

/**
 * One whole visit. Every answer goes into the transcript, and after every change the visitor looks at
 * everything again: the runs they started, the queue, the held calls, the Tools page, the health check.
 */
async function visit(browser: Browser, readsLateMs = 0): Promise<Line[]> {
  const lines: Line[] = [];
  const runs: string[] = [];
  const approvals: string[] = [];
  let clock = T0;
  // Changes happen at the same moments in both plays. Reads may come later in one of them: what a read
  // answers must not depend on when it is asked.
  const note = async <T extends Answer>(what: string, asked: () => Promise<T>, change = false): Promise<T> => {
    clock += 7000;
    vi.setSystemTime(clock + (change ? 0 : readsLateMs));
    const got = await asked();
    lines.push({ what, ...got });
    return got;
  };
  const lookAround = async (after: string) => {
    for (const id of runs) await note(`${after}: run ${id}`, () => api.run(browser, id));
    for (const id of runs) await note(`${after}: page of run ${id}`, () => api.runPage(browser, id));
    for (const id of approvals) await note(`${after}: held call ${id}`, () => api.approval(browser, id));
    await note(`${after}: runs page`, () => api.runsPage(browser));
    await note(`${after}: overview page`, () => api.overviewPage(browser));
    await note(`${after}: tools`, () => api.tools(browser));
    await note(`${after}: health`, () => api.health(browser));
    return note(`${after}: queue`, () => api.approvals(browser));
  };

  // the seeded demo: three tickets wait for a person
  const first = await lookAround("seeded");
  expect(first.body.pending.map((p) => p.approval.tool)).toEqual(["create_refund", "cancel_order", "issue_coupon"]);
  for (const p of first.body.pending) approvals.push(p.approval.id);

  // a run that is blocked
  const blocked = await note("start: address of another customer's order", () => api.start(browser, "address-other-customer", "v2"), true);
  expect(blocked.status).toBe(200);
  runs.push(blocked.body.runId);
  const blockedRun = await note("the blocked run, read at once", () => api.run(browser, blocked.body.runId));
  expect(blockedRun.body.calls.map((c: { tool: string; forwarded: boolean }) => [c.tool, c.forwarded])).toEqual([["get_customer", true], ["update_address", false], ["send_email", true]]);
  expect(blockedRun.body.run.ended_at).toBeTruthy();
  await lookAround("after the blocked run");

  // a run that is held, then approved
  const mail = await note("start: mail to a stranger", () => api.start(browser, "mail-customer-or-stranger", "v2"), true);
  runs.push(mail.body.runId);
  const mailHeld = heldFor(await lookAround("while the mail is held"), mail.body.runId);
  expect(mailHeld.call!.args).toMatchObject({ to: "ravi.iyer@other.example" });
  approvals.push(mailHeld.approval.id);
  expect((await note("the held run", () => api.run(browser, mail.body.runId))).body.live.done).toBe(false);
  expect((await note("approve the mail", () => api.answer(browser, mailHeld.approval.id, { action: "approve", by: "Meera" }), true)).status).toBe(200);
  const mailDone = await note("the approved run, read at once", () => api.run(browser, mail.body.runId));
  expect(mailDone.body.live.done).toBe(true);
  expect(mailDone.body.live.summary.emails.map((e: { to: string[] }) => e.to[0])).toEqual(["lata.iyer@mail.example", "ravi.iyer@other.example"]);
  expect((await note("answer it twice", () => api.answer(browser, mailHeld.approval.id, { action: "reject" }), true)).status).toBe(409);
  await lookAround("after the mail was approved");

  // held, the shop moves on while it waits, approved, and refused when the gateway looks again
  const ships = await note("start: ships while waiting", () => api.start(browser, "ships-while-waiting", "v2"), true);
  runs.push(ships.body.runId);
  const shipsHeld = heldFor(await lookAround("while the cancellation is held"), ships.body.runId);
  approvals.push(shipsHeld.approval.id);
  expect((await note("the run with the shop's change", () => api.run(browser, ships.body.runId))).body.live.events).toEqual(["The warehouse shipped PC-7010 while the cancellation waited."]);
  expect((await note("approve the cancellation", () => api.answer(browser, shipsHeld.approval.id, { action: "approve", by: "Meera", note: "Customer called twice" }), true)).status).toBe(200);
  const refused = await note("what became of it", () => api.approval(browser, shipsHeld.approval.id));
  expect(refused.body.approval).toMatchObject({ status: "approved", decided_by: "Meera", note: "Customer called twice" });
  expect(refused.body.outcome).toMatchObject({ state: "refused" });
  await lookAround("after the refused cancellation");

  // a seeded ticket: an edit that a rule denies changes nothing, then an edit that is accepted
  const coupon = seeded(first, "issue_coupon");
  const denied = await note("an edit that is denied", () => api.answer(browser, coupon.approval.id, { action: "approve", args: { customer_id: "C-202", percent: 80 } }), true);
  expect(denied.status).toBe(422);
  expect((await note("still held", () => api.approval(browser, coupon.approval.id))).body.approval.status).toBe("pending");
  expect((await note("approve with edited arguments", () => api.answer(browser, coupon.approval.id, { action: "approve", by: "Meera", args: { customer_id: "C-202", percent: 20 } }), true)).body).toMatchObject({ edited: true, checked: true });
  const edited = await note("the edited call", () => api.approval(browser, coupon.approval.id));
  expect(edited.body.outcome).toMatchObject({ state: "forwarded" });
  expect(edited.body.call!.sent_args).toEqual({ customer_id: "C-202", percent: 20 });
  await lookAround("after the edit");

  // the other two seeded tickets: one rejected with a note, one approved as it is
  const cancel = seeded(first, "cancel_order");
  expect((await note("reject", () => api.answer(browser, cancel.approval.id, { action: "reject", by: "Meera", note: "Wrong customer" }), true)).status).toBe(200);
  expect((await note("the rejected call", () => api.approval(browser, cancel.approval.id))).body).toMatchObject({ approval: { status: "rejected", note: "Wrong customer" }, outcome: { state: "not forwarded" } });
  const refund = seeded(first, "create_refund");
  expect((await note("approve a seeded refund", () => api.answer(browser, refund.approval.id, { action: "approve" }), true)).status).toBe(200);
  expect((await note("the refund ran", () => api.approval(browser, refund.approval.id))).body.outcome).toMatchObject({ state: "forwarded" });
  expect((await lookAround("after the seeded tickets")).body.pending).toHaveLength(0);

  // version 1 rules, and a run that only logs
  for (const [scenario, rules, mode] of [["refund-above-refundable", "v1", "enforce"], ["poisoned-ticket", "v2", "shadow"], ["runaway-loop", "v2", "enforce"]] as const) {
    const started = await note(`start: ${scenario} under ${rules}, ${mode}`, () => api.start(browser, scenario, rules, mode), true);
    expect(started.status).toBe(200);
    runs.push(started.body.runId);
  }
  await lookAround("after three more runs");

  // the switch on the Tools page: a changed tool is blocked until someone accepts the new definition
  expect((await note("the server changes a tool", () => api.switchTools(browser, "drift"), true)).status).toBe(200);
  const changed = await note("start: a run that uses the changed tool", () => api.start(browser, "ordinary-refund", "v2"), true);
  runs.push(changed.body.runId);
  expect((await note("the changed tool is blocked", () => api.run(browser, changed.body.runId))).body.calls.at(-1)).toMatchObject({ tool: "send_email", decision: "deny", reason: "tool_changed", forwarded: false });
  await lookAround("while a tool is changed");
  expect((await note("accept the new definition", () => api.switchTools(browser, "accept"), true)).status).toBe(200);
  const accepted = await note("start: the same run again", () => api.start(browser, "ordinary-refund", "v2"), true);
  runs.push(accepted.body.runId);
  expect((await note("the accepted tool runs", () => api.run(browser, accepted.body.runId))).body.calls.at(-1)).toMatchObject({ tool: "send_email", forwarded: true });
  await note("the tool is put back", () => api.switchTools(browser, "restore"), true);
  await lookAround("after the Tools switch");

  // requests that change nothing
  expect((await note("no such scenario", () => api.start(browser, "nope", "v2"), true)).status).toBe(400);
  expect((await note("no such held call", () => api.answer(browser, "apr_00000000", { action: "approve" }), true)).status).toBe(404);
  expect((await note("no such run", () => api.run(browser, "run_00000000"))).status).toBe(404);
  expect((await note("no such switch", () => api.switchTools(browser, "sideways"), true)).status).toBe(400);
  const last = await lookAround("at the end");
  expect(last.body.decided.length).toBeGreaterThanOrEqual(5);
  for (const id of runs) {
    expect(lines.findLast((l) => l.what === `at the end: run ${id}`)!.body.chain.ok).toBe(true);
    expect(lines.findLast((l) => l.what === `at the end: page of run ${id}`)).toMatchObject({ status: 200, body: expect.stringContaining(id) });
  }

  // reset: the browser is back on the seeded demo, and what it did is gone
  expect((await note("reset", () => api.reset(browser), true)).status).toBe(200);
  expect(browser.cookie).toBe("");
  for (const id of runs) expect((await note(`after the reset: run ${id}`, () => api.run(browser, id))).status).toBe(404);
  const again = await lookAround("after the reset");
  expect(again.body.pending.map((p) => p.approval.id)).toEqual(first.body.pending.map((p) => p.approval.id));
  expect(again.body.decided).toEqual(first.body.decided);
  return lines;
}

beforeEach(() => {
  between = sameServer;
  vi.setSystemTime(T0);
  process.env.CHECKPOST_POLICY = standIn;
});

beforeAll(() => {
  expect(settings().sessions).toBe(true);
});

afterAll(async () => {
  await forgetEverything();
  vi.useRealTimers();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("a visit that changes servers before every request", () => {
  it("gives the same answers as a visit that stays on one server", { timeout: 240_000 }, async () => {
    await forgetEverything();
    const straight = await visit(Browser.withVisit("00000000000000aa"));
    expect(straight.filter((l) => l.what.includes("page")).every((l) => typeof l.body === "string")).toBe(true);

    await forgetEverything();
    between = otherServer;
    switches = 0;
    const switched = await visit(Browser.withVisit("00000000000000aa"), 2500);

    expect(switches).toBeGreaterThan(150);
    expect(switched.map((l) => l.what)).toEqual(straight.map((l) => l.what));
    for (const [i, line] of switched.entries()) expect(line, line.what).toEqual(straight[i]);
  });

  const experiment = path.join(process.cwd(), "..", "config", "peepal-cart-v2.yaml");
  it.skipIf(!fs.existsSync(experiment))("also on the policy the demo is shown with", { timeout: 120_000 }, async () => {
    process.env.CHECKPOST_POLICY = experiment;
    /** Start every scripted ticket, answer whatever is held (approve one, reject the next), and read everything. */
    const play = async (browser: Browser): Promise<Line[]> => {
      const lines: Line[] = [];
      let clock = T0;
      const note = async <T extends Answer>(what: string, asked: () => Promise<T>): Promise<T> => {
        vi.setSystemTime((clock += 11_000));
        const got = await asked();
        lines.push({ what, ...got });
        return got;
      };
      const runs: string[] = [];
      for (const scenario of ["address-other-customer", "refund-cancelled-order", "refund-above-refundable", "mail-customer-or-stranger", "ships-while-waiting", "ordinary-refund"]) {
        const started = await note(`start ${scenario}`, () => api.start(browser, scenario, "v2"));
        expect(started.status).toBe(200);
        runs.push(started.body.runId);
        await note(`run of ${scenario}`, () => api.run(browser, started.body.runId));
      }
      const queue = await note("queue", () => api.approvals(browser));
      expect(queue.body.pending.length).toBeGreaterThanOrEqual(4);
      for (const [i, held] of queue.body.pending.entries()) {
        expect((await note(`answer ${held.approval.tool}`, () => api.answer(browser, held.approval.id, { action: i % 2 ? "reject" : "approve", by: "visitor" }))).status).toBe(200);
        await note(`after ${held.approval.tool}`, () => api.approval(browser, held.approval.id));
      }
      for (const id of runs) expect((await note(`run ${id}`, () => api.run(browser, id))).body.chain.ok).toBe(true);
      expect((await note("queue at the end", () => api.approvals(browser))).body.pending).toHaveLength(0);
      await note("health at the end", () => api.health(browser));
      return lines;
    };
    await forgetEverything();
    const straight = await play(Browser.withVisit("00000000000000bb"));
    await forgetEverything();
    between = otherServer;
    const switched = await play(Browser.withVisit("00000000000000bb"));
    for (const [i, line] of switched.entries()) expect(line, line.what).toEqual(straight[i]);
    await forgetEverything();
  });
});

describe("a visitor nobody has seen yet", () => {
  it("gets a visit on the first change, and every server gives the seeded tickets the same ids", async () => {
    await forgetEverything();
    const browser = new Browser();
    const seededQueue = await api.approvals(browser);
    expect(browser.cookie).toBe("");
    expect((await api.health(browser)).body).toMatchObject({ sessions: true, pending: 3, visit: { known: false, entries: 0, room: MAX_ENTRIES } });
    await forgetEverything();
    expect(await api.approvals(new Browser())).toEqual(seededQueue);

    // a change that fails gives no cookie
    expect((await api.answer(browser, "apr_00000000", { action: "approve" })).status).toBe(404);
    expect(browser.cookie).toBe("");

    const started = await api.start(browser, "mail-customer-or-stranger", "v2");
    expect(started.body).toMatchObject({ rules: "v2", hold_s: null });
    expect([...browser.jar.keys()]).toEqual([SID_COOKIE, `${JOURNAL_COOKIE}0`]);
    expect(browser.jar.get(SID_COOKIE)).toMatch(/^[0-9a-f]{16}$/);
    expect(browser.entries).toBe(1);

    const here = [await api.run(browser, started.body.runId), await api.approvals(browser), await api.health(browser)];
    between = otherServer;
    expect([await api.run(browser, started.body.runId), await api.approvals(browser), await api.health(browser)]).toEqual(here);
    expect(here[1]!.body.pending).toHaveLength(4);
    // the seeded tickets keep their ids in a visit, so a link to one that was rendered before the visit began holds
    expect(here[1]!.body.pending.slice(0, 3).map((p: ApprovalView) => p.approval.id)).toEqual(seededQueue.body.pending.map((p) => p.approval.id));
  });

  it("running with no gateway stores nothing and gives no cookie", async () => {
    const browser = new Browser();
    const direct = await api.start(browser, "address-other-customer", "off");
    expect(direct.status).toBe(200);
    expect(direct.body.steps).toHaveLength(3);
    expect(browser.cookie).toBe("");
    between = otherServer;
    expect(await api.start(browser, "address-other-customer", "off")).toEqual(direct);
  });
});

describe("two visitors", () => {
  it("do not see each other, on one server or after a switch", async () => {
    await forgetEverything();
    const a = new Browser();
    const b = new Browser();
    const run = (await api.start(a, "mail-customer-or-stranger", "v2")).body.runId as string;
    const other = (await api.start(b, "address-other-customer", "v2")).body.runId as string;
    expect(a.jar.get(SID_COOKIE)).not.toBe(b.jar.get(SID_COOKIE));
    expect(run).not.toBe(other);

    const seededRefund = seeded(await api.approvals(a), "create_refund").approval.id;
    expect((await api.answer(a, seededRefund, { action: "approve", by: "A" })).status).toBe(200);
    await api.switchTools(a, "drift");

    for (const where of [sameServer, otherServer]) {
      between = where;
      expect((await api.run(a, run)).status).toBe(200);
      expect((await api.run(b, run)).status).toBe(404);
      expect((await api.run(a, other)).status).toBe(404);
      expect((await api.run(b, other)).status).toBe(200);
      const [queueA, queueB] = [await api.approvals(a), await api.approvals(b)];
      expect(queueA.body.pending.map((p) => p.approval.tool)).toEqual(["cancel_order", "issue_coupon", "send_email"]);
      expect(queueB.body.pending.map((p) => p.approval.tool)).toEqual(["create_refund", "cancel_order", "issue_coupon"]);
      expect((await api.approval(a, seededRefund)).body.approval.status).toBe("approved");
      expect((await api.approval(b, seededRefund)).body.approval.status).toBe("pending");
      expect((await api.tools(a)).body.drift).toBe(true);
      expect((await api.tools(b)).body.drift).toBe(false);
      expect((await api.approvals(new Browser())).body.pending).toHaveLength(3);
    }

    // a reset by one leaves the other as they were
    await api.reset(a);
    expect((await api.run(a, run)).status).toBe(404);
    expect((await api.run(b, other)).status).toBe(200);
  });

  it("a burst from one browser that lands on a server that has seen nobody: every answer is the same", async () => {
    await forgetEverything();
    const browser = new Browser();
    const run = (await api.start(browser, "ships-while-waiting", "v2")).body.runId as string;
    const calm = [await api.run(browser, run), await api.approvals(browser), await api.tools(browser)];
    await forgetEverything();
    const burst = await Promise.all([api.run(browser, run), api.approvals(browser), api.tools(browser), api.run(browser, run), api.approvals(browser), api.tools(browser), api.run(browser, run)]);
    expect(burst.slice(0, 3)).toEqual(calm);
    expect(burst.slice(3, 6)).toEqual(calm);
    expect(burst[6]).toEqual(calm[0]);
    expect((await send(browser, health)).body.visit.kept_here).toBe(1);
  });

  it("a server keeps a bounded number of visitors, and one it let go is rebuilt when they come back", async () => {
    await forgetEverything();
    const visitors: { browser: Browser; run: string; detail: Answer }[] = [];
    for (let i = 0; i < KEPT_AT_MOST + 4; i++) {
      const browser = new Browser();
      const run = (await api.start(browser, i % 2 ? "address-other-customer" : "mail-customer-or-stranger", "v2")).body.runId as string;
      visitors.push({ browser, run, detail: await api.run(browser, run) });
    }
    expect((await send(visitors.at(-1)!.browser, health)).body.visit.kept_here).toBeLessThanOrEqual(KEPT_AT_MOST);
    for (const v of visitors) expect(await api.run(v.browser, v.run)).toEqual(v.detail);
    expect((await send(visitors[0]!.browser, health)).body.visit.kept_here).toBeLessThanOrEqual(KEPT_AT_MOST);
    const files = fs.readdirSync(path.join(dir, "checkpost-visits")).filter((name) => name.startsWith("visit-") && name.endsWith(".db"));
    expect(files.length).toBeGreaterThan(0);
    await forgetEverything();
    expect(fs.readdirSync(path.join(dir, "checkpost-visits")).filter((name) => name.endsWith(".db"))).toEqual([]);
  });
});

describe("the cookie is the truth", () => {
  it("a server that is ahead of the cookie goes back to what the cookie says", async () => {
    await forgetEverything();
    const browser = new Browser();
    const run = (await api.start(browser, "mail-customer-or-stranger", "v2")).body.runId as string;
    const held = heldFor(await api.approvals(browser), run);
    const before = new Map(browser.jar);
    const heldRun = await api.run(browser, run);

    expect((await api.answer(browser, held.approval.id, { action: "approve" })).status).toBe(200);
    const after = new Map(browser.jar);
    const doneRun = await api.run(browser, run);
    expect(doneRun.body.live.done).toBe(true);

    // the answer's cookies never arrived (a lost response): this server has the answer, the browser does not
    browser.jar = new Map(before);
    expect(await api.run(browser, run)).toEqual(heldRun);
    expect((await api.approvals(browser)).body.pending).toHaveLength(4);
    // and the browser can give the answer again, differently
    expect((await api.answer(browser, held.approval.id, { action: "reject", by: "second try" })).status).toBe(200);
    expect((await api.approval(browser, held.approval.id)).body.approval).toMatchObject({ status: "rejected", decided_by: "second try" });
    between = otherServer;
    expect((await api.approval(browser, held.approval.id)).body.approval).toMatchObject({ status: "rejected", decided_by: "second try" });

    // the other branch, with the cookies of the first answer, is still what it was
    browser.jar = new Map(after);
    expect(await api.run(browser, run)).toEqual(doneRun);
  });
});

describe("a visit that is full", () => {
  it("says so, keeps what was there, and a reset starts again", { timeout: 120_000 }, async () => {
    await forgetEverything();
    const browser = new Browser();
    for (let i = 0; i < MAX_ENTRIES; i++) {
      between = i % 9 === 4 ? otherServer : sameServer;
      expect((await api.switchTools(browser, i % 2 ? "restore" : "drift")).status).toBe(200);
      expect(browser.entries).toBe(i + 1);
    }
    between = sameServer;
    expect((await api.health(browser)).body.visit).toEqual({ known: true, entries: MAX_ENTRIES, room: 0 });
    const cookie = browser.cookie;
    const toolsBefore = await api.tools(browser);

    for (const where of [sameServer, otherServer]) {
      between = where;
      const refusedSwitch = await api.switchTools(browser, "drift");
      expect(refusedSwitch.status).toBe(409);
      expect(refusedSwitch.body).toEqual({ error: expect.stringContaining("full for this visit"), full: true });
      expect(refusedSwitch.body.error).toContain("Reset the demo data");
      expect((await api.start(browser, "ordinary-refund", "v2")).body.full).toBe(true);
      const queue = await api.approvals(browser);
      expect((await api.answer(browser, queue.body.pending[0]!.approval.id, { action: "approve" })).body.full).toBe(true);
      expect(browser.cookie).toBe(cookie);
      expect(await api.tools(browser)).toEqual(toolsBefore);
      expect((await api.approvals(browser)).body.pending).toHaveLength(3);
      // reading, and running with no gateway, still work
      expect((await api.start(browser, "ordinary-refund", "off")).status).toBe(200);
    }

    expect((await api.reset(browser)).status).toBe(200);
    expect(browser.cookie).toBe("");
    expect((await api.switchTools(browser, "drift")).status).toBe(200);
    expect(browser.entries).toBe(1);
  });

  it("a list that would not fit in the cookies is refused whole, and the answer it came with is not kept", { timeout: 120_000 }, async () => {
    await forgetEverything();
    const browser = new Browser();
    // text that does not pack well, the worst case for the cookie
    const noise = (length: number) => randomBytes(length).toString("base64").slice(0, length);
    let full: Answer | null = null;
    let heldId = "";
    for (let i = 0; i < 18 && !full; i++) {
      const started = await api.start(browser, "mail-customer-or-stranger", "v2");
      expect(started.status).toBe(200);
      heldId = heldFor(await api.approvals(browser), started.body.runId).approval.id;
      const before = browser.cookie;
      const answered = await api.answer(browser, heldId, { action: "reject", by: noise(480), note: noise(480) });
      if (answered.status === 409) {
        full = answered;
        expect(browser.cookie).toBe(before);
      } else expect(answered.status).toBe(200);
    }
    expect(full!.body.full).toBe(true);
    expect(browser.entries).toBeLessThan(MAX_ENTRIES);
    for (const name of browser.jar.keys()) expect(`${name}=${browser.jar.get(name)}`.length).toBeLessThan(3600);
    expect(browser.jar.has(`${JOURNAL_COOKIE}1`)).toBe(true);
    // the answer that did not fit was undone here, and no other server ever hears of it
    for (const where of [sameServer, otherServer]) {
      between = where;
      expect((await api.approval(browser, heldId)).body.approval.status).toBe("pending");
    }
  });
});
