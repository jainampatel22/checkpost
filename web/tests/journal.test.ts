// The list of what one visitor did, as it travels in cookies: what goes in comes out, and anything that cannot
// be read counts as a browser that has done nothing yet.
import { deflateRawSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isFull, sendChange } from "@/lib/client";
import { JOURNAL_COOKIE, JOURNAL_VERSION, MAX_ENTRIES, MAX_PACKED, SID_COOKIE, atOf, bucketOf, forgetCookies, newSid, pack, readVisit, visitCookies, type Entry, type Visit } from "@/lib/journal";

const NOW = Date.parse("2026-12-24T10:20:30Z");
const base = bucketOf(NOW);
const sid = "0123456789abcdef";

/** What a browser sends back after it was given these Set-Cookie lines. */
const header = (lines: string[]) =>
  lines
    .filter((line) => !/Max-Age=0\b/.test(line))
    .map((line) => line.split(";")[0])
    .join("; ");

const noise = (length: number, seed: number) => Array.from({ length }, (_, i) => String.fromCharCode(33 + ((i * 7919 + seed * 104729 + ((i * i) % 89)) % 90))).join("");

const entries: Entry[] = [
  ["r", "mail-customer-or-stranger", "v2", "enforce", 12, "run_1a2b3c4d"],
  ["a", "apr_5e6f7a8b", 1, "Meera", "Looks right; go ahead", { customer_id: "C-202", percent: 20 }, 40],
  ["a", "apr_00112233", 0, "visitor", null, null, 41],
  ["t", "drift", 90],
];

describe("the journal cookies", () => {
  it("what goes in comes out: runs, answers with a note and edited arguments, the Tools switch", () => {
    const lines = visitCookies({ sid, base, entries }, false)!;
    expect(lines[0]).toMatch(new RegExp(`^${SID_COOKIE}=${sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=\\d+$`));
    expect(readVisit(header(lines), NOW)).toEqual({ sid, base, entries });
    expect(entries.map(atOf)).toEqual([12, 40, 41, 90]);
  });

  it("is marked Secure on the hosted demo, and a small journal fits one cookie", () => {
    const lines = visitCookies({ sid, base, entries }, true)!;
    expect(lines.every((line) => line.endsWith("; Secure"))).toBe(true);
    expect(lines[1]!.startsWith(`${JOURNAL_COOKIE}0=`)).toBe(true);
    expect(lines[2]).toMatch(new RegExp(`^${JOURNAL_COOKIE}1=; .*Max-Age=0`));
    expect(header(lines).length).toBeLessThan(400);
  });

  it("a long journal is split over two cookies, each under what a browser keeps, and reads back whole", () => {
    const long: Entry[] = Array.from({ length: 12 }, (_, i) => ["a", `apr_${String(i).padStart(8, "0")}`, 0, "visitor", noise(380, i), null, i]);
    const lines = visitCookies({ sid, base, entries: long }, true)!;
    expect(lines).toHaveLength(3);
    for (const line of lines) expect(line.length).toBeLessThan(4096);
    expect(lines[2]!.startsWith(`${JOURNAL_COOKIE}1=`) && !/Max-Age=0\b/.test(lines[2]!)).toBe(true);
    expect(readVisit(header(lines), NOW).entries).toEqual(long);
  });

  it("a journal that does not fit is refused, not cut", () => {
    const tooLong: Entry[] = Array.from({ length: 30 }, (_, i) => ["a", `apr_${String(i).padStart(8, "0")}`, 0, noise(400, i + 50), noise(500, i), null, i]);
    expect(pack({ sid, base, entries: tooLong })).toBeNull();
    expect(visitCookies({ sid, base, entries: tooLong }, true)).toBeNull();
    const tooMany: Entry[] = Array.from({ length: MAX_ENTRIES + 1 }, (_, i) => ["t", i % 2 ? "restore" : "drift", i]);
    expect(pack({ sid, base, entries: tooMany })!.length).toBeLessThan(MAX_PACKED);
    expect(visitCookies({ sid, base, entries: tooMany }, true)).toBeNull();
    expect(visitCookies({ sid, base, entries: tooMany.slice(1) }, true)).not.toBeNull();
  });

  it("nothing readable means a browser that has done nothing: no cookie, a bad id, a cut or edited list, half of two cookies", () => {
    const nobody: Visit = { sid: null, base, entries: [] };
    const good = header(visitCookies({ sid, base, entries }, false)!);
    const packed = good.split(`${JOURNAL_COOKIE}0=`)[1]!;
    expect(readVisit(null, NOW)).toEqual(nobody);
    expect(readVisit("theme=dark", NOW)).toEqual(nobody);
    expect(readVisit(`${JOURNAL_COOKIE}0=${packed}`, NOW)).toEqual(nobody);
    expect(readVisit(`${SID_COOKIE}=${sid}`, NOW)).toEqual(nobody);
    expect(readVisit(good.replace(sid, "NOT-AN-ID"), NOW)).toEqual(nobody);
    expect(readVisit(`${SID_COOKIE}=${sid}; ${JOURNAL_COOKIE}0=${packed.slice(0, -9)}`, NOW)).toEqual(nobody);
    expect(readVisit(`${SID_COOKIE}=${sid}; ${JOURNAL_COOKIE}0=${packed.slice(0, 20)}AAAA${packed.slice(24)}`, NOW).entries).not.toEqual(entries);
    const long: Entry[] = Array.from({ length: 12 }, (_, i) => ["a", `apr_${String(i).padStart(8, "0")}`, 0, "visitor", noise(380, i), null, i]);
    const [first] = header(visitCookies({ sid, base, entries: long }, false)!).split(`; ${JOURNAL_COOKIE}1=`);
    expect(readVisit(first!, NOW)).toEqual(nobody);
  });

  it("a list in another version, with an entry it does not know, or from too long ago is not replayed", () => {
    const nobody: Visit = { sid: null, base, entries: [] };
    const cookie = (body: unknown) => `${SID_COOKIE}=${sid}; ${JOURNAL_COOKIE}0=${deflateRawSync(JSON.stringify(body)).toString("base64url")}`;
    expect(readVisit(cookie({ v: JOURNAL_VERSION, b: base, e: entries }), NOW).entries).toEqual(entries);
    expect(readVisit(cookie({ v: JOURNAL_VERSION + 1, b: base, e: entries }), NOW)).toEqual(nobody);
    expect(readVisit(cookie({ v: JOURNAL_VERSION, b: base, e: [["x", "drift", 1]] }), NOW)).toEqual(nobody);
    expect(readVisit(cookie({ v: JOURNAL_VERSION, b: base, e: [["t", "drift", -1]] }), NOW)).toEqual(nobody);
    expect(readVisit(cookie({ v: JOURNAL_VERSION, b: base, e: [["r", "mail-customer-or-stranger", "v3", "enforce", 1, "run_1"]] }), NOW)).toEqual(nobody);
    expect(readVisit(cookie({ v: JOURNAL_VERSION, b: base + 1, e: [] }), NOW)).toEqual(nobody);
    expect(readVisit(cookie({ v: JOURNAL_VERSION, b: base + 7200, e: [] }), NOW)).toEqual(nobody);
    expect(readVisit(cookie({ v: JOURNAL_VERSION, b: base - 23 * 3600, e: [] }), NOW).sid).toBe(sid);
    expect(readVisit(cookie({ v: JOURNAL_VERSION, b: base - 25 * 3600, e: [] }), NOW)).toEqual(nobody);
    expect(readVisit(cookie({ v: JOURNAL_VERSION, b: base, e: Array.from({ length: MAX_ENTRIES + 1 }, (_, i) => ["t", "drift", i]) }), NOW)).toEqual(nobody);
  });

  it("a reset takes every cookie away, and a new visit gets an id of its own", () => {
    const lines = forgetCookies(true);
    expect(lines.map((line) => line.split("=")[0])).toEqual([SID_COOKIE, `${JOURNAL_COOKIE}0`, `${JOURNAL_COOKIE}1`]);
    expect(lines.every((line) => /=; .*Max-Age=0; Secure$/.test(line))).toBe(true);
    expect(header(lines)).toBe("");
    expect(newSid()).toMatch(/^[0-9a-f]{16}$/);
    expect(newSid()).not.toBe(newSid());
  });
});

describe("changes sent by the browser", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("go out one after another: the next one is not sent before the one before it was answered", async () => {
    const sent: string[] = [];
    const answers: (() => void)[] = [];
    vi.stubGlobal("fetch", (url: string) => {
      sent.push(url);
      return new Promise<Response>((resolve) => answers.push(() => resolve(Response.json({ url }))));
    });
    const turn = () => new Promise((r) => setTimeout(r, 5));
    const all = [sendChange("/api/try", { scenario: "a" }), sendChange("/api/try", { scenario: "b" }), sendChange("/api/demo/reset")];
    await turn();
    expect(sent).toEqual(["/api/try"]);
    answers[0]!();
    await turn();
    expect(sent).toEqual(["/api/try", "/api/try"]);
    answers[1]!();
    await turn();
    expect(sent).toEqual(["/api/try", "/api/try", "/api/demo/reset"]);
    answers[2]!();
    expect(await Promise.all(all.map(async (r) => ((await (await r).json()) as { url: string }).url))).toEqual(sent);
  });

  it("a change that fails does not hold up the next one, and sends its body as JSON", async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      seen.push({ url, init });
      if (seen.length === 1) throw new Error("offline");
      return Response.json({ ok: true });
    });
    await expect(sendChange("/api/tools", { action: "drift" })).rejects.toThrow("offline");
    expect((await sendChange("/api/tools", { action: "restore" })).status).toBe(200);
    expect(seen[1]!.init).toMatchObject({ method: "POST", headers: { "content-type": "application/json" }, body: '{"action":"restore"}' });
    await sendChange("/api/demo/reset");
    expect(seen[2]!.init).toEqual({ method: "POST" });
  });

  it("knows the answer that says the visit is full", () => {
    expect(isFull({ error: "…", full: true })).toBe(true);
    expect(isFull({ error: "…" })).toBe(false);
    expect(isFull(null)).toBe(false);
  });
});
