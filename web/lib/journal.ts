// What one visitor of the hosted demo did, as a short list that travels in their cookies. A server that has
// never seen the visitor rebuilds their demo from it: seed, then replay the list in order. Pure: no store here.
import { randomBytes } from "node:crypto";
import { deflateRawSync, inflateRawSync } from "node:zlib";

/** Bump when a replay of an old list would no longer give the same demo. Older cookies then count as no visit. */
export const JOURNAL_VERSION = 1;
/** How many actions one visit can hold. Every one is replayed by a server that sees the visitor for the first time. */
export const MAX_ENTRIES = 40;
const CHUNK = 3500;
const CHUNKS = 2;
/** The list is packed and split over this many cookies, each well under the 4096 bytes a browser keeps. */
export const MAX_PACKED = CHUNK * CHUNKS;
/** The seeded history is stamped with the start of the hour the visit began in, so every server stamps it alike. */
const BUCKET_S = 3600;
const VISIT_S = 12 * 3600;

export const SID_COOKIE = "cp_sid";
export const JOURNAL_COOKIE = "cp_j";

/** Seconds since the visit's base. */
type At = number;
export type Entry =
  /** a scripted run was started, and was given this run id */
  | ["r", scenario: string, rules: "v1" | "v2", mode: "enforce" | "shadow", at: At, runId: string]
  /** a held call was answered: 1 approve, 0 reject; `args` are the edited arguments when the person changed them */
  | ["a", approval: string, approve: 0 | 1, by: string, note: string | null, args: Record<string, unknown> | null, at: At]
  /** the switch on the Tools page */
  | ["t", action: "drift" | "restore" | "accept", at: At];

export interface Visit {
  /** null for a browser that has done nothing yet: it sees the seeded demo and has no cookie */
  sid: string | null;
  /** the hour the visit began in, in seconds since 1970 */
  base: number;
  entries: Entry[];
}

export const bucketOf = (nowMs: number) => Math.floor(nowMs / 1000 / BUCKET_S) * BUCKET_S;
export const newSid = () => randomBytes(8).toString("hex");
export const atOf = (entry: Entry): At => entry[entry.length - 1 - (entry[0] === "r" ? 1 : 0)] as At;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isAt = (v: unknown): v is At => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= VISIT_S * 2;

function isEntry(e: unknown): e is Entry {
  if (!Array.isArray(e)) return false;
  if (e[0] === "r") return e.length === 6 && typeof e[1] === "string" && (e[2] === "v1" || e[2] === "v2") && (e[3] === "enforce" || e[3] === "shadow") && isAt(e[4]) && typeof e[5] === "string";
  if (e[0] === "a") return e.length === 7 && typeof e[1] === "string" && (e[2] === 0 || e[2] === 1) && typeof e[3] === "string" && (e[4] === null || typeof e[4] === "string") && (e[5] === null || isObject(e[5])) && isAt(e[6]);
  if (e[0] === "t") return e.length === 3 && (e[1] === "drift" || e[1] === "restore" || e[1] === "accept") && isAt(e[2]);
  return false;
}

function cookiesOf(header: string | null): Map<string, string> {
  const jar = new Map<string, string>();
  for (const part of (header ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0) jar.set(part.slice(0, at).trim(), part.slice(at + 1).trim());
  }
  return jar;
}

/** The list as one cookie-safe string, or null when it does not fit. */
export function pack(visit: Visit): string | null {
  const packed = deflateRawSync(JSON.stringify({ v: JOURNAL_VERSION, b: visit.base, e: visit.entries })).toString("base64url");
  return packed.length <= MAX_PACKED ? packed : null;
}

function unpack(packed: string): { base: number; entries: Entry[] } | null {
  try {
    const body: unknown = JSON.parse(inflateRawSync(Buffer.from(packed, "base64url"), { maxOutputLength: 256_000 }).toString("utf8"));
    if (!isObject(body) || body.v !== JOURNAL_VERSION || !Number.isInteger(body.b) || !Array.isArray(body.e)) return null;
    if (body.e.length > MAX_ENTRIES || !body.e.every(isEntry)) return null;
    return { base: body.b as number, entries: body.e as Entry[] };
  } catch {
    return null;
  }
}

/**
 * Who is asking, from the Cookie header. Anything that cannot be read (no cookie, an old version, a cookie that
 * was cut or edited, a visit that began too long ago) is a browser that has done nothing yet.
 */
export function readVisit(cookieHeader: string | null, nowMs = Date.now()): Visit {
  const nobody: Visit = { sid: null, base: bucketOf(nowMs), entries: [] };
  const jar = cookiesOf(cookieHeader);
  const sid = jar.get(SID_COOKIE);
  if (!sid || !/^[0-9a-f]{16}$/.test(sid)) return nobody;
  let packed = "";
  for (let i = 0; i < CHUNKS; i++) packed += jar.get(`${JOURNAL_COOKIE}${i}`) ?? "";
  const body = packed ? unpack(packed) : null;
  if (!body || body.base % BUCKET_S !== 0 || body.base > nowMs / 1000 || body.base < nowMs / 1000 - VISIT_S * 2) return nobody;
  return { sid, base: body.base, entries: body.entries };
}

const attrs = (secure: boolean, maxAge: number) => `Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;

/** The Set-Cookie lines that hand the visit back to the browser. null when the list no longer fits. */
export function visitCookies(visit: Visit, secure: boolean): string[] | null {
  const packed = pack(visit);
  if (packed === null || visit.sid === null || visit.entries.length > MAX_ENTRIES) return null;
  const lines = [`${SID_COOKIE}=${visit.sid}; ${attrs(secure, VISIT_S)}`];
  for (let i = 0; i < CHUNKS; i++) {
    const chunk = packed.slice(i * CHUNK, (i + 1) * CHUNK);
    lines.push(chunk ? `${JOURNAL_COOKIE}${i}=${chunk}; ${attrs(secure, VISIT_S)}` : `${JOURNAL_COOKIE}${i}=; ${attrs(secure, 0)}`);
  }
  return lines;
}

/** The Set-Cookie lines that forget the visit: the browser is back to the seeded demo. */
export function forgetCookies(secure: boolean): string[] {
  return [SID_COOKIE, ...Array.from({ length: CHUNKS }, (_, i) => `${JOURNAL_COOKIE}${i}`)].map((name) => `${name}=; ${attrs(secure, 0)}`);
}
