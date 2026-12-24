// SQLite store: runs, calls, approvals, daily budget usage and the audit log. Built on node:sqlite, so there is
// nothing native to compile. Every write also appends an audit entry in the same transaction: if the log cannot
// be written, the write fails and the caller must not forward the call.
import { randomBytes } from "node:crypto";
import { mkdirSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { GENESIS, entryHash, verifyEntries, type AuditEntry, type ChainReport } from "./audit.ts";
import type { Verdict } from "./engine.ts";
import type { Redactor } from "./redact.ts";

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY, agent TEXT NOT NULL, customer TEXT NOT NULL, mode TEXT NOT NULL,
  started_at TEXT NOT NULL, ended_at TEXT, context TEXT
);
CREATE TABLE IF NOT EXISTS calls (
  id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id), step INTEGER NOT NULL,
  tool TEXT NOT NULL, args TEXT NOT NULL,
  decision TEXT NOT NULL, reason TEXT NOT NULL, detail TEXT NOT NULL, check_no INTEGER NOT NULL,
  rule TEXT, budget TEXT,
  status TEXT NOT NULL, forwarded INTEGER NOT NULL DEFAULT 0,
  sent_args TEXT, result TEXT, error TEXT, approval_id TEXT,
  created_at TEXT NOT NULL, finished_at TEXT, lookups TEXT
);
CREATE INDEX IF NOT EXISTS calls_by_run ON calls (run_id, step);
CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY, call_id TEXT NOT NULL REFERENCES calls(id), run_id TEXT NOT NULL, agent TEXT NOT NULL,
  tool TEXT NOT NULL, args TEXT NOT NULL, reason TEXT NOT NULL, detail TEXT NOT NULL,
  status TEXT NOT NULL, edit TEXT, note TEXT, decided_by TEXT,
  created_at TEXT NOT NULL, expires_at TEXT NOT NULL, decided_at TEXT
);
CREATE TABLE IF NOT EXISTS budget_usage (
  day TEXT NOT NULL, budget TEXT NOT NULL, used REAL NOT NULL, PRIMARY KEY (day, budget)
);
CREATE TABLE IF NOT EXISTS audit (
  seq INTEGER PRIMARY KEY, ts TEXT NOT NULL, run_id TEXT, kind TEXT NOT NULL, body TEXT NOT NULL,
  prev_hash TEXT NOT NULL, hash TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

/** Columns added after the first release. A store file written before them gets them when it is opened. */
const ADDED_COLUMNS: [table: string, column: string][] = [["runs", "context"], ["calls", "lookups"]];

/**
 * Where a call ended up.
 *   decided    the verdict is logged, nothing else happened yet
 *   waiting    held, a person has not answered
 *   forwarded  it reached the real tool
 *   blocked    denied by the policy
 *   rejected   a person said no          timeout    nobody answered in time
 *   refused    a person said yes, but the caps or the edited arguments no longer pass
 *   cancelled  the agent gave up while it was held
 *   failed     the gateway could not forward it, or the tool did not answer
 */
export type CallStatus = "decided" | "waiting" | "forwarded" | "blocked" | "rejected" | "timeout" | "refused" | "cancelled" | "failed";
export type ApprovalStatus = "pending" | "approved" | "rejected" | "timeout" | "cancelled";

export interface RunRow {
  id: string; agent: string; customer: string; mode: string; started_at: string; ended_at: string | null;
  /** what the run is about, as given when it started (redacted like everything stored); null when nothing was given */
  context: Record<string, string> | null;
}

/**
 * One lookup the gateway made for a call: which tool it asked, with what, and what came back. `at` says whether
 * it was made for the decision or again when a person approved. `result` is stored after redaction.
 */
export interface LookupRecord {
  name: string;
  tool: string;
  args?: Record<string, unknown>;
  ok: boolean;
  /** why it failed, when it did */
  why?: string;
  result?: unknown;
  at: "decision" | "approval";
}
export interface CallRow {
  id: string; run_id: string; step: number; tool: string; args: unknown;
  decision: Verdict["decision"]; reason: Verdict["reason"]; detail: string; check_no: number;
  rule: Verdict["rule"] | null; budget: Verdict["budget"] | null;
  status: CallStatus; forwarded: boolean;
  sent_args: unknown; result: unknown; error: string | null; approval_id: string | null;
  created_at: string; finished_at: string | null;
  /** the facts that decided it: every lookup made for this call, in order; null when the tool defines none */
  lookups: LookupRecord[] | null;
}
export interface ApprovalRow {
  id: string; call_id: string; run_id: string; agent: string; tool: string; args: unknown;
  reason: string; detail: string; status: ApprovalStatus;
  edit: Record<string, unknown> | null; note: string | null; decided_by: string | null;
  created_at: string; expires_at: string; decided_at: string | null;
}

/**
 * Where the store gets its ids and its time. Both have a default: random ids and the system clock. A caller that
 * needs the same store contents twice (a demo rebuilt from a recorded list of actions) gives its own.
 */
export interface StoreOptions {
  /** an id for a new row, starting with the prefix: "run", "call" or "ap" */
  newId?: (prefix: string) => string;
  /** the time every timestamp and every expiry check is read from */
  now?: () => Date;
}

const randomId = (prefix: string) => `${prefix}_${randomBytes(4).toString("hex")}`;
const json = (v: unknown) => (v === undefined || v === null ? null : JSON.stringify(v));
const parse = (s: unknown) => (typeof s === "string" ? JSON.parse(s) : null);

/**
 * The calendar day a `per: day` budget belongs to, as YYYY-MM-DD in the policy's time zone (UTC by default).
 * Every gateway on the same database reads the same policy, so they agree on when the day turns over.
 */
export function dayOf(date = new Date(), timeZone = "UTC"): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date);
  const part = (type: string) => parts.find((p) => p.type === type)!.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

export class Store {
  private db: DatabaseSync;
  private redact: Redactor;
  private depth = 0;
  /** the database file as it was when it was opened: its path and its identity on disk */
  private file: { path: string; id: string } | null = null;
  private newId: (prefix: string) => string;
  private clock: () => Date;

  /** `redact` is applied to arguments, results and audit bodies before they are written. */
  constructor(path: string, redact: Redactor = (v) => v, options: StoreOptions = {}) {
    this.newId = options.newId ?? randomId;
    this.clock = options.now ?? (() => new Date());
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;");
    this.db.exec(SCHEMA);
    for (const [table, column] of ADDED_COLUMNS) {
      const columns = this.db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
      if (!columns.some((c) => c.name === column)) this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT`);
    }
    this.redact = redact;
    if (path !== ":memory:") this.file = { path, id: fileId(path) };
  }

  close(): void {
    this.db.close();
  }

  private now(): string {
    return this.clock().toISOString();
  }

  /**
   * A deleted or replaced database file stays open and writable for the process that holds it, so writes would
   * "succeed" into a file nobody else can see: no approvals page, no audit log. Every write checks first.
   */
  private assertSameFile(): void {
    if (!this.file) return;
    let now: string;
    try {
      now = fileId(this.file.path);
    } catch {
      throw new Error(`the store file ${this.file.path} is gone`);
    }
    if (now !== this.file.id) throw new Error(`the store file ${this.file.path} was replaced by another file`);
  }

  /** Run `fn` as one write transaction. Other processes wait; a throw rolls everything back. */
  transaction<T>(fn: () => T): T {
    if (this.depth > 0) return fn(); // already inside one: join it
    this.assertSameFile();
    this.db.exec("BEGIN IMMEDIATE");
    this.depth++;
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    } finally {
      this.depth--;
    }
  }

  // ---- audit log -------------------------------------------------------------------------------------

  /** Append one entry to the chain. The entry and the new head are one write; inside a transaction it joins it. */
  audit(runId: string | null, kind: string, body: unknown): void {
    this.transaction(() => {
      const head = this.head();
      const entry = { seq: head.seq + 1, ts: this.now(), run_id: runId, kind, body: JSON.stringify(this.redact(body ?? {})), prev_hash: head.hash };
      const hash = entryHash(entry);
      this.db.prepare("INSERT INTO audit (seq, ts, run_id, kind, body, prev_hash, hash) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(entry.seq, entry.ts, entry.run_id, entry.kind, entry.body, entry.prev_hash, hash);
      this.db.prepare("INSERT INTO meta (key, value) VALUES ('audit_head', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value")
        .run(JSON.stringify({ seq: entry.seq, hash }));
    });
  }

  private head(): { seq: number; hash: string } {
    const row = this.db.prepare("SELECT value FROM meta WHERE key = 'audit_head'").get() as { value: string } | undefined;
    return row ? JSON.parse(row.value) : { seq: 0, hash: GENESIS };
  }

  listAudit(runId?: string): AuditEntry[] {
    const rows = runId
      ? this.db.prepare("SELECT * FROM audit WHERE run_id = ? ORDER BY seq").all(runId)
      : this.db.prepare("SELECT * FROM audit ORDER BY seq").all();
    return rows as unknown as AuditEntry[];
  }

  /** Recompute every hash. Finds a changed row, a deleted row, and rows cut off the end. */
  verifyChain(): ChainReport {
    return verifyEntries(this.listAudit(), this.head());
  }

  // ---- runs ------------------------------------------------------------------------------------------

  /** `context` is what the run is about (version 2 policies read it). It is fixed here, for the whole run. */
  startRun(run: { agent: string; customer: string; mode: string; context?: Record<string, string> }): string {
    const id = this.newId("run");
    const context = run.context && Object.keys(run.context).length > 0 ? (this.redact(run.context) as Record<string, string>) : null;
    this.transaction(() => {
      this.db.prepare("INSERT INTO runs (id, agent, customer, mode, started_at, context) VALUES (?, ?, ?, ?, ?, ?)").run(id, run.agent, run.customer, run.mode, this.now(), json(context));
      this.audit(id, "run_started", { agent: run.agent, customer: run.customer, mode: run.mode, ...(context ? { context } : {}) });
    });
    return id;
  }

  endRun(id: string): void {
    this.transaction(() => {
      this.db.prepare("UPDATE runs SET ended_at = ? WHERE id = ? AND ended_at IS NULL").run(this.now(), id);
      this.audit(id, "run_ended", {});
    });
  }

  listRuns(limit = 50): RunRow[] {
    return this.db.prepare("SELECT * FROM runs ORDER BY started_at DESC, rowid DESC LIMIT ?").all(limit).map(toRun);
  }

  getRun(id: string): RunRow | null {
    const row = this.db.prepare("SELECT * FROM runs WHERE id = ?").get(id);
    return row ? toRun(row) : null;
  }

  // ---- calls -----------------------------------------------------------------------------------------

  /** An id for a call that is about to be decided, so the lookups made for it can name it before its row exists. */
  newCallId(): string {
    return this.newId("call");
  }

  /**
   * Log a call and its verdict. This happens before anything is forwarded. `lookups` are the facts the gateway
   * fetched for the decision; each one already has its own `lookup` entry in the audit log (see logLookup).
   */
  recordCall(call: { id?: string; runId: string; step: number; tool: string; args: unknown; verdict: Verdict; status: CallStatus; lookups?: LookupRecord[] }): string {
    const id = call.id ?? this.newId("call");
    const v = call.verdict;
    const args = this.redact(call.args);
    const lookups = call.lookups?.length ? this.redact(call.lookups) : null;
    this.transaction(() => {
      this.db.prepare(
        "INSERT INTO calls (id, run_id, step, tool, args, decision, reason, detail, check_no, rule, budget, status, created_at, lookups) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      ).run(id, call.runId, call.step, call.tool, JSON.stringify(args), v.decision, v.reason, v.detail, v.check, json(v.rule), json(v.budget), call.status, this.now(), json(lookups));
      this.audit(call.runId, "call_decided", { call: id, step: call.step, tool: call.tool, args, verdict: v, status: call.status });
    });
    return id;
  }

  /**
   * Write one lookup to the audit log, as soon as it came back. When the call already has a row (the lookup was
   * made again at approval) it is added to the row as well, so a replay shows which facts decided the call.
   */
  logLookup(runId: string, callId: string, step: number, lookup: LookupRecord): void {
    const record = this.redact(lookup);
    this.transaction(() => {
      const row = this.db.prepare("SELECT lookups FROM calls WHERE id = ?").get(callId) as { lookups: string | null } | undefined;
      if (row) this.db.prepare("UPDATE calls SET lookups = ? WHERE id = ?").run(JSON.stringify([...((parse(row.lookups) as LookupRecord[] | null) ?? []), record]), callId);
      this.audit(runId, "lookup", { call: callId, step, ...record });
    });
  }

  /** Move a call to a new status, with whatever came with it. `kind` names the audit entry. */
  updateCall(id: string, kind: string, change: { status: CallStatus; forwarded?: boolean; sentArgs?: unknown; result?: unknown; error?: string; done?: boolean }): void {
    const sent = change.sentArgs === undefined ? undefined : this.redact(change.sentArgs);
    const result = change.result === undefined ? undefined : this.redact(change.result);
    this.transaction(() => {
      const row = this.db.prepare("SELECT run_id FROM calls WHERE id = ?").get(id) as { run_id: string } | undefined;
      if (!row) throw new Error(`no call with id ${id}`);
      this.db.prepare(
        "UPDATE calls SET status = ?, forwarded = MAX(forwarded, ?), sent_args = COALESCE(?, sent_args), result = COALESCE(?, result), error = COALESCE(?, error), finished_at = COALESCE(?, finished_at) WHERE id = ?",
      ).run(change.status, change.forwarded ? 1 : 0, json(sent), json(result), change.error ?? null, change.done ? this.now() : null, id);
      this.audit(row.run_id, kind, { call: id, status: change.status, ...(sent !== undefined ? { sent_args: sent } : {}), ...(result !== undefined ? { result } : {}), ...(change.error ? { error: change.error } : {}) });
    });
  }

  listCalls(runId: string): CallRow[] {
    return this.db.prepare("SELECT * FROM calls WHERE run_id = ? ORDER BY step").all(runId).map(toCall);
  }

  getCall(id: string): CallRow | null {
    const row = this.db.prepare("SELECT * FROM calls WHERE id = ?").get(id);
    return row ? toCall(row) : null;
  }

  // ---- approvals -------------------------------------------------------------------------------------

  /** Park a held call for a person. The call row moves to `waiting`. */
  createApproval(a: { callId: string; runId: string; agent: string; tool: string; args: unknown; verdict: Verdict; timeoutS: number }): ApprovalRow {
    const id = this.newId("ap");
    const created = this.clock();
    const expires = new Date(created.getTime() + a.timeoutS * 1000).toISOString();
    const args = this.redact(a.args);
    this.transaction(() => {
      this.db.prepare(
        "INSERT INTO approvals (id, call_id, run_id, agent, tool, args, reason, detail, status, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)",
      ).run(id, a.callId, a.runId, a.agent, a.tool, JSON.stringify(args), a.verdict.reason, a.verdict.detail, created.toISOString(), expires);
      this.db.prepare("UPDATE calls SET status = 'waiting', approval_id = ? WHERE id = ?").run(id, a.callId);
      this.audit(a.runId, "approval_requested", { approval: id, call: a.callId, tool: a.tool, expires_at: expires });
    });
    return this.getApproval(id)!;
  }

  getApproval(id: string): ApprovalRow | null {
    const row = this.db.prepare("SELECT * FROM approvals WHERE id = ?").get(id);
    return row ? toApproval(row) : null;
  }

  listApprovals(status?: ApprovalStatus): ApprovalRow[] {
    const rows = status
      ? this.db.prepare("SELECT * FROM approvals WHERE status = ? ORDER BY created_at, rowid").all(status)
      : this.db.prepare("SELECT * FROM approvals ORDER BY created_at DESC, rowid DESC LIMIT 200").all();
    return rows.map(toApproval);
  }

  /**
   * A person answers. Only a pending approval that has not expired can be answered; anything else throws.
   * `edit` is a JSON merge patch over the original arguments. It is kept as typed until the gateway picks it
   * up (takeEdit), because the gateway needs the real values to forward.
   */
  decideApproval(id: string, answer: { approve: boolean; by?: string; note?: string; edit?: Record<string, unknown> }): ApprovalRow {
    if (this.expireStale().includes(id)) throw new Error(`approval ${id} expired before anyone answered; the call was not forwarded`);
    return this.transaction(() => {
      const row = this.getApproval(id);
      if (!row) throw new Error(`no approval with id ${id}`);
      if (row.status !== "pending") throw new Error(`approval ${id} is already ${row.status}`);
      if (answer.edit && !answer.approve) throw new Error("an edit only makes sense with an approval");
      const status: ApprovalStatus = answer.approve ? "approved" : "rejected";
      this.db.prepare("UPDATE approvals SET status = ?, edit = ?, note = ?, decided_by = ?, decided_at = ? WHERE id = ?")
        .run(status, json(answer.edit), answer.note ?? null, answer.by ?? null, this.now(), id);
      this.audit(row.run_id, `approval_${status}`, { approval: id, call: row.call_id, by: answer.by, note: answer.note, edited: answer.edit !== undefined });
      return this.getApproval(id)!;
    });
  }

  /** The gateway stops waiting (timeout, or the agent cancelled). Returns the row as it now stands: a person may have answered a moment earlier. */
  closeApproval(id: string, status: "timeout" | "cancelled"): ApprovalRow {
    return this.transaction(() => {
      const done = this.db.prepare("UPDATE approvals SET status = ?, decided_at = ? WHERE id = ? AND status = 'pending'").run(status, this.now(), id);
      const row = this.getApproval(id);
      if (!row) throw new Error(`no approval with id ${id}`);
      if (done.changes > 0) this.audit(row.run_id, `approval_${status}`, { approval: id, call: row.call_id });
      return row;
    });
  }

  /** Close every pending approval whose time is up (its gateway may be gone). Returns the ids it closed. */
  expireStale(): string[] {
    const rows = this.db.prepare("SELECT id FROM approvals WHERE status = 'pending' AND expires_at <= ?").all(this.now()) as { id: string }[];
    return rows.map((r) => r.id).filter((id) => this.closeApproval(id, "timeout").status === "timeout");
  }

  /** The gateway reads the person's edit as typed, and leaves the redacted form behind. */
  takeEdit(id: string): Record<string, unknown> | null {
    const edit = this.getApproval(id)?.edit ?? null;
    if (edit) this.db.prepare("UPDATE approvals SET edit = ? WHERE id = ?").run(JSON.stringify(this.redact(edit)), id);
    return edit;
  }

  // ---- daily budgets ---------------------------------------------------------------------------------

  /** What each budget has used on that day, across all runs. */
  dayUsage(day: string): Record<string, number> {
    const rows = this.db.prepare("SELECT budget, used FROM budget_usage WHERE day = ?").all(day) as { budget: string; used: number }[];
    return Object.fromEntries(rows.map((r) => [r.budget, r.used]));
  }

  /** Kept to millionths, like every other sum of money, so 0.1 + 0.2 is stored as 0.3. */
  addUsage(day: string, budget: string, value: number): void {
    this.db.prepare("INSERT INTO budget_usage (day, budget, used) VALUES (?, ?, ?) ON CONFLICT (day, budget) DO UPDATE SET used = ROUND(used + excluded.used, 6)").run(day, budget, value);
  }
}

function fileId(path: string): string {
  const stat = statSync(path);
  return `${stat.dev}:${stat.ino}`;
}

function toRun(row: Record<string, unknown>): RunRow {
  return { ...row, context: parse(row.context) } as RunRow;
}

function toCall(row: Record<string, unknown>): CallRow {
  return {
    ...row, args: parse(row.args), rule: parse(row.rule), budget: parse(row.budget), forwarded: row.forwarded === 1,
    sent_args: parse(row.sent_args), result: parse(row.result), lookups: parse(row.lookups),
  } as CallRow;
}

function toApproval(row: Record<string, unknown>): ApprovalRow {
  return { ...row, args: parse(row.args), edit: parse(row.edit) } as ApprovalRow;
}
