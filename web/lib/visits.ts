// The hosted demo, where any request can land on any server process. Each visitor has their own store. A
// process that has never seen the visitor, or is behind, builds it from the journal in the visitor's cookies:
// a copy of the seeded history, the three waiting tickets, then every action of the journal in order. Ids and
// timestamps do not depend on which process does it or when (see Replayed in runtime.ts), so two processes
// that replay the same journal hold the same rows, down to the hashes of the audit chain.
// Node only: this opens SQLite.
import fs from "node:fs";
import path from "node:path";
import { answerApproval, type AnswerBody, type AnswerResult } from "./approve";
import { WAITING, findScenario, playScenario, seedHistory, shutdown, type LiveRun, type Mode, type Rules } from "./demo";
import { MAX_ENTRIES, atOf, bucketOf, forgetCookies, newSid, readVisit, visitCookies, type Entry, type Visit } from "./journal";
import { newReplayed, openRuntime, pinNow, ready, removeDb, settings, type Runtime, type Settings } from "./runtime";

/** How often a held scripted run asks the store whether its answer came. Also the longest an answer waits to be picked up. */
const POLL_MS = 15;
/** How many visitors one process keeps a runtime for. The one used longest ago goes first. */
const MAX_SLOTS = 10;
/** A runtime that was replaced is closed a little later, so a page that is still reading it can finish. */
const GRACE_MS = 5000;
const SEED = "seed";

interface Template {
  base: number;
  dbPath: string;
  /** how many ids the seeded history used: a copy carries on from here */
  ids: number;
}

interface Slot {
  key: string;
  base: number;
  rt: Runtime;
  /** the journal entries this runtime has replayed, each as its JSON text */
  applied: string[];
  /** how long this process took to build it, the copy of the seed and the waiting tickets included */
  builtMs: number;
}

const box = globalThis as { __checkpostVisits?: { slots: Map<string, Slot>; templates: Map<number, Promise<Template>>; locks: Map<string, Promise<unknown>>; holders: Map<string, number>; retired: { rt: Runtime; at: number }[]; files: number } };
box.__checkpostVisits ??= { slots: new Map(), templates: new Map(), locks: new Map(), holders: new Map(), retired: [], files: 0 };
const state = box.__checkpostVisits;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const folder = (s: Settings) => path.join(/* turbopackIgnore: true */ path.dirname(/* turbopackIgnore: true */ s.dbPath), "checkpost-visits");
const settingsAt = (s: Settings, dbPath: string): Settings => ({ ...s, dbPath, lockPath: `${dbPath}.lock.json` });

/** One request at a time per visitor on this process: a second one waits until the first has left the runtime alone. */
function locked<T>(key: string, work: () => Promise<T>): Promise<T> {
  state.holders.set(key, (state.holders.get(key) ?? 0) + 1);
  const turn = (state.locks.get(key) ?? Promise.resolve()).then(work);
  const tail = turn.then(
    () => {},
    () => {},
  );
  state.locks.set(key, tail);
  void tail.then(() => {
    const left = (state.holders.get(key) ?? 1) - 1;
    if (left > 0) return void state.holders.set(key, left);
    state.holders.delete(key);
    if (state.locks.get(key) === tail) state.locks.delete(key);
  });
  return turn;
}

/**
 * Wait until nothing is moving: every scripted run is finished or parked on a call that waits for a person.
 * A response is only given after this, so nothing the visitor sees depends on work that goes on afterwards.
 */
export async function settle(rt: Runtime, limitMs = 15_000): Promise<boolean> {
  const started = Date.now();
  for (;;) {
    const open = [...rt.live.values()].filter((run) => !run.done || run.moving > 0);
    if (open.length === 0) return true;
    const parked = new Set(rt.store.listApprovals("pending").map((a) => a.run_id));
    if (open.every((run) => run.moving === 0 && !run.done && parked.has(run.runId))) return true;
    if (Date.now() - started > limitMs) {
      console.warn(`checkpost demo: ${open.length} scripted run(s) did not settle within ${limitMs} ms`);
      return false;
    }
    await sleep(1);
  }
}

/** The seeded history, built once per process for each hour a visit began in. Visitors get a copy of the file. */
function template(s: Settings, base: number): Promise<Template> {
  let made = state.templates.get(base);
  if (!made) {
    made = (async () => {
      const dbPath = path.join(/* turbopackIgnore: true */ folder(s), `seed-${base}.db`);
      removeDb(dbPath);
      const replayed = newReplayed(SEED, base * 1000);
      const rt = openRuntime(settingsAt(s, dbPath), replayed);
      pinNow(rt);
      // ten finished runs, four minutes apart, the last one four minutes before the hour
      await seedHistory(rt, (index, total) => (replayed.clock.ms = (base - (total - index) * 240) * 1000));
      await shutdown(rt);
      return { base, dbPath, ids: replayed.ids.n };
    })();
    state.templates.set(base, made);
    made.catch(() => state.templates.delete(base));
    // keep the two newest hours; a visit from an older hour builds its seed again when it comes back
    for (const old of [...state.templates.keys()].sort((a, b) => b - a).slice(2)) {
      const gone = state.templates.get(old)!;
      state.templates.delete(old);
      void gone.then((t) => removeFiles(t.dbPath)).catch(() => {});
    }
  }
  return made;
}

function removeFiles(dbPath: string): void {
  removeDb(dbPath);
  fs.rmSync(/* turbopackIgnore: true */ `${dbPath}.lock.json`, { force: true });
}

async function build(s: Settings, key: string, base: number, sid: string | null): Promise<Slot> {
  const started = performance.now();
  const seed = await template(s, base);
  // a file name of its own for every build: a runtime that was put aside may still have the older file open
  const dbPath = path.join(/* turbopackIgnore: true */ folder(s), `visit-${key}-${++state.files}.db`);
  removeFiles(dbPath);
  fs.copyFileSync(/* turbopackIgnore: true */ seed.dbPath, /* turbopackIgnore: true */ dbPath);
  const replayed = newReplayed(SEED, base * 1000, seed.ids);
  const rt = openRuntime(settingsAt(s, dbPath), replayed);
  pinNow(rt);
  // the three tickets that wait in the Approvals queue: the same ids for every visitor, so a link to one holds
  for (const [index, ticket] of WAITING.entries()) {
    replayed.clock.ms = (base - (WAITING.length - index) * 60) * 1000;
    playScenario(rt, ticket, { paceMs: 0, pollMs: POLL_MS });
    await settle(rt);
  }
  replayed.clock.ms = base * 1000;
  // from here on the ids belong to this visitor
  replayed.ids.name = sid ?? "nobody";
  replayed.ids.n = 0;
  return { key, base, rt, applied: [], builtMs: Math.round(performance.now() - started) };
}

/** Take a runtime out of use. It is stopped and its files are deleted after a short while, or at once. */
function retire(slot: Slot): void {
  if (state.slots.get(slot.key) === slot) state.slots.delete(slot.key);
  state.retired.push({ rt: slot.rt, at: Date.now() });
  const timer = setTimeout(() => void sweep(), GRACE_MS + 50);
  timer.unref?.();
}

async function stop(rt: Runtime): Promise<void> {
  try {
    await shutdown(rt);
  } catch {
    // already closed
  }
  if (rt.settings.dbPath) removeFiles(rt.settings.dbPath);
}

async function sweep(all = false): Promise<void> {
  const due = state.retired.filter((r) => all || Date.now() - r.at >= GRACE_MS);
  state.retired = state.retired.filter((r) => !due.includes(r));
  for (const { rt } of due) await stop(rt);
}

const isPrefix = (short: string[], long: string[]) => short.length <= long.length && short.every((text, i) => text === long[i]);

/** Start a scripted run the way a replay will start it again: no pauses, and the run id is whatever comes next. */
export function startRun(rt: Runtime, scenarioId: string, rules: Rules, mode: Mode): LiveRun | null {
  const scenario = findScenario(scenarioId);
  return scenario ? playScenario(rt, scenario, { rules, mode, paceMs: 0, pollMs: POLL_MS }) : null;
}

/** The switch on the Tools page. */
export function toolsAction(rt: Runtime, action: "drift" | "restore" | "accept"): void {
  if (action === "drift") rt.drift = true;
  else if (action === "restore") rt.drift = false;
  else pinNow(rt);
}

const answerOf = (entry: Extract<Entry, ["a", ...unknown[]]>): AnswerBody => ({ action: entry[2] === 1 ? "approve" : "reject", by: entry[3], ...(entry[4] === null ? {} : { note: entry[4] }), ...(entry[5] === null ? {} : { args: entry[5] }) });

/** Do one journal entry again. It never throws: every process replays the same way, so they still agree. */
async function replay(rt: Runtime, base: number, entry: Entry): Promise<void> {
  rt.replayed!.clock.ms = (base + atOf(entry)) * 1000;
  try {
    if (entry[0] === "r") {
      const run = startRun(rt, entry[1], entry[2], entry[3]);
      if (run?.runId !== entry[5]) console.warn(`checkpost demo: a replayed run came out as ${run?.runId}, the journal says ${entry[5]}`);
    } else if (entry[0] === "a") {
      const result = answerApproval(rt, entry[1], answerOf(entry));
      if (result.status !== 200) console.warn(`checkpost demo: a replayed answer to ${entry[1]} was not accepted (${result.status})`);
    } else toolsAction(rt, entry[1]);
  } catch (e) {
    console.warn(`checkpost demo: a journal entry could not be replayed (${(e as Error).message})`);
  }
  await settle(rt);
}

/** This process's runtime for the visit, built or caught up as needed. Call it with the visitor's lock held. */
async function sync(s: Settings, key: string, visit: Visit): Promise<Slot> {
  void sweep();
  const want = visit.entries.map((e) => JSON.stringify(e));
  let slot = state.slots.get(key);
  // The cookie is the truth. A runtime that is ahead of it, or on another branch, is put aside and built again.
  if (slot && (slot.base !== visit.base || !isPrefix(slot.applied, want))) {
    retire(slot);
    slot = undefined;
  }
  if (!slot) {
    slot = await build(s, key, visit.base, visit.sid);
    state.slots.set(key, slot);
    for (const [otherKey, other] of state.slots) {
      if (state.slots.size <= MAX_SLOTS) break;
      if (otherKey !== key && !state.holders.has(otherKey)) retire(other);
    }
  } else {
    state.slots.delete(key);
    state.slots.set(key, slot); // most recently used goes last
  }
  for (let i = slot.applied.length; i < want.length; i++) {
    await replay(slot.rt, visit.base, visit.entries[i]!);
    slot.applied.push(want[i]!);
  }
  await settle(slot.rt);
  return slot;
}

const keyOf = (visit: Visit) => visit.sid ?? `nobody-${visit.base}`;

/** The runtime a read is answered from. A browser with no cookie gets the seeded demo, which nobody can change. */
export function visitRuntime(s: Settings, cookieHeader: string | null): Promise<Runtime> {
  const visit = readVisit(cookieHeader);
  return locked(keyOf(visit), async () => (await sync(s, keyOf(visit), visit)).rt);
}

/** What this process knows about the visit, for /api/health and the probe. */
export function visitInfo(s: Settings, cookieHeader: string | null): { known: boolean; entries: number; room: number; built_ms: number | null; kept_here: number } {
  const visit = readVisit(cookieHeader);
  return { known: visit.sid !== null, entries: visit.entries.length, room: MAX_ENTRIES - visit.entries.length, built_ms: state.slots.get(keyOf(visit))?.builtMs ?? null, kept_here: state.slots.size };
}

/** How many visitors this process may keep a runtime for. */
export const KEPT_AT_MOST = MAX_SLOTS;

export interface Journal {
  /** Record one thing the visitor did. Without this a change is lost the moment another server answers. */
  add(entry: (at: number) => Entry): void;
}

const NOT_KEPT: Journal = { add: () => {} };

const FULL = "This demo is full for this visit: it keeps a limited list of what you did, in your browser. Reset the demo data to start again.";
const full = () => Response.json({ error: FULL, full: true }, { status: 409, headers: { "cache-control": "no-store" } });

function withHeaders(response: Response, cookies: string[], timing: string): Response {
  const headers = new Headers(response.headers);
  for (const line of cookies) headers.append("set-cookie", line);
  headers.set("server-timing", timing);
  return new Response(response.body, { status: response.status, headers });
}

/**
 * Run a request that changes the demo. Without sessions it simply runs on the shared runtime. With sessions it
 * holds the visitor's lock, brings their runtime up to date, runs `work`, waits until nothing moves, and hands
 * the longer journal back in cookies. When the journal has no room left the change is undone and the answer says so.
 */
export async function change(request: Request, work: (rt: Runtime, journal: Journal) => Promise<Response> | Response): Promise<Response> {
  const s = settings();
  if (!s.sessions) return work(await ready(request), NOT_KEPT);
  const started = performance.now();
  const seen = readVisit(request.headers.get("cookie"));
  // a browser's first change is where its visit begins
  const visit: Visit = seen.sid ? seen : { sid: newSid(), base: bucketOf(Date.now()), entries: [] };
  const key = visit.sid!;
  return locked(key, async () => {
    if (visit.entries.length >= MAX_ENTRIES) return full();
    const hadSlot = state.slots.has(key);
    const slot = await sync(s, key, visit);
    const synced = performance.now();
    // the time of this action, to the second, and never before the action before it
    const last = visit.entries.length ? atOf(visit.entries[visit.entries.length - 1]!) : 0;
    const at = Math.max(last, Math.floor(Date.now() / 1000) - visit.base);
    slot.rt.replayed!.clock.ms = (visit.base + at) * 1000;
    const added: Entry[] = [];
    let response: Response;
    try {
      response = await work(slot.rt, { add: (entry) => added.push(entry(at)) });
      await settle(slot.rt);
    } catch (e) {
      retire(slot); // whatever was half done is not in the journal
      throw e;
    }
    const timing = `sync;dur=${(synced - started).toFixed(1)};desc="${hadSlot ? "kept" : `built in ${slot.builtMs} ms`}", work;dur=${(performance.now() - synced).toFixed(1)}`;
    if (added.length === 0) {
      if (!seen.sid) retire(slot); // nothing happened, so the browser gets no cookie and this runtime has no owner
      return withHeaders(response, [], timing);
    }
    const cookies = visitCookies({ ...visit, entries: [...visit.entries, ...added] }, s.publicDemo);
    if (!cookies) {
      retire(slot);
      return full();
    }
    slot.applied.push(...added.map((e) => JSON.stringify(e)));
    return withHeaders(response, cookies, timing);
  });
}

/** Reset on the hosted demo: the browser forgets its visit and is back on the seeded demo. Nobody else is touched. */
export async function resetVisit(cookieHeader: string | null): Promise<string[]> {
  const s = settings();
  const visit = readVisit(cookieHeader);
  if (visit.sid) {
    await locked(visit.sid, async () => {
      const slot = state.slots.get(visit.sid!);
      if (slot) retire(slot);
    });
  }
  return forgetCookies(s.publicDemo);
}

/**
 * Forget everything this process holds: every visitor's runtime, the seeded copies, the files. The next request
 * finds a process that has never seen anybody, which is what landing on another server looks like. For tests.
 */
export async function forgetEverything(): Promise<void> {
  await Promise.all([...state.locks.values()]);
  for (const slot of [...state.slots.values()]) retire(slot);
  await sweep(true);
  for (const made of state.templates.values()) await made.then((t) => removeFiles(t.dbPath)).catch(() => {});
  state.templates.clear();
  state.slots.clear();
}
