// The audit log is a hash chain: every entry carries the hash of the entry before it, so a changed or deleted
// row breaks every hash after it. This file is the arithmetic; store.ts does the reading and writing.
import { createHash } from "node:crypto";

export const GENESIS = "0".repeat(64);

export interface AuditEntry {
  seq: number;
  ts: string;
  run_id: string | null;
  kind: string;
  /** JSON text, already redacted */
  body: string;
  prev_hash: string;
  hash: string;
}

export interface ChainReport {
  ok: boolean;
  entries: number;
  /** hash of the last entry; keep a copy somewhere else to detect a log that was rewritten from scratch */
  head: string;
  problems: { seq: number; problem: string }[];
}

export function entryHash(e: Omit<AuditEntry, "hash">): string {
  return createHash("sha256").update(JSON.stringify([e.prev_hash, e.seq, e.ts, e.run_id, e.kind, e.body])).digest("hex");
}

/**
 * Walk the chain in order. `head` is the last sequence number and hash the store recorded when it wrote, which
 * is how entries deleted from the end are noticed.
 */
export function verifyEntries(entries: AuditEntry[], head: { seq: number; hash: string }): ChainReport {
  const problems: ChainReport["problems"] = [];
  let expectedSeq = 1;
  let prev = GENESIS;
  for (const e of entries) {
    if (e.seq !== expectedSeq) problems.push({ seq: expectedSeq, problem: `entries ${expectedSeq} to ${e.seq - 1} are missing` });
    else if (e.prev_hash !== prev) problems.push({ seq: e.seq, problem: "does not point at the entry before it" });
    if (entryHash(e) !== e.hash) problems.push({ seq: e.seq, problem: "content does not match its hash" });
    expectedSeq = e.seq + 1;
    prev = e.hash;
  }
  const last = entries.at(-1);
  if ((last?.seq ?? 0) !== head.seq) problems.push({ seq: (last?.seq ?? 0) + 1, problem: `entries up to ${head.seq} were written, the log ends at ${last?.seq ?? 0}` });
  else if ((last?.hash ?? GENESIS) !== head.hash) problems.push({ seq: head.seq, problem: "last entry does not match the recorded head" });
  return { ok: problems.length === 0, entries: entries.length, head: last?.hash ?? GENESIS, problems };
}
