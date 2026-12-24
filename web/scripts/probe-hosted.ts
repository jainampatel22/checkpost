/**
 * Check the hosted demo from the outside, the way one browser sees it while its requests land on different
 * server processes.
 *
 *   npx tsx scripts/probe-hosted.ts https://your-demo.example            (from web/)
 *   npx tsx scripts/probe-hosted.ts http://localhost:3501 --instances 1  (a local server is one process)
 *
 * It starts a run that is held for a person, makes bursts of requests until it has been answered by at least
 * three different processes, approves the held call, and then reads the run, the approvals list and the run's
 * page again and again, alone and in bursts. Any 404, and any answer that differs from the others, fails it.
 * It ends with a reset and checks that the reset holds everywhere too. Exit code 0 only when everything agreed.
 */
export {};

const args = process.argv.slice(2);
const base = (args.find((a) => /^https?:\/\//.test(a)) ?? "").replace(/\/+$/, "");
const option = (name: string, fallback: number) => {
  const at = args.indexOf(`--${name}`);
  return at >= 0 ? Number(args[at + 1]) : fallback;
};
const WANT_INSTANCES = option("instances", 3);
const READS = Math.max(30, option("reads", 36));
const BURST = option("burst", 6);
const MAX_BURSTS = option("max-bursts", 40);

if (!base) {
  console.error("usage: probe-hosted.ts <base-url> [--instances 3] [--reads 36] [--burst 6] [--max-bursts 40]");
  process.exit(2);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const jar = new Map<string, string>();
const seen = new Map<string, number>();
const failures: string[] = [];
let requests = 0;

const fail = (what: string) => {
  failures.push(what);
  console.log(`  FAIL ${what}`);
};
const check = (ok: boolean, what: string) => {
  if (!ok) fail(what);
  return ok;
};

interface Got {
  status: number;
  text: string;
  json: any;
  instance: string | null;
  timing: string | null;
}

/** One request with this probe's cookies. Cookies that come back are kept only when `keep` is set (a change). */
async function ask(path: string, init: { body?: unknown; keep?: boolean; cookies?: boolean } = {}): Promise<Got> {
  const headers: Record<string, string> = { "cache-control": "no-cache" };
  if (init.cookies !== false && jar.size) headers.cookie = [...jar].map(([name, value]) => `${name}=${value}`).join("; ");
  if (init.body !== undefined) headers["content-type"] = "application/json";
  const response = await fetch(base + path, { method: init.body === undefined ? "GET" : "POST", headers, body: init.body === undefined ? undefined : JSON.stringify(init.body), redirect: "manual" });
  requests++;
  const text = await response.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    // a page
  }
  // an API answer names its process in a header; the run page carries it in the markup
  const instance = response.headers.get("x-checkpost-instance") ?? json?.instance ?? /data-instance="([0-9a-f]+)"/.exec(text)?.[1] ?? null;
  if (instance) seen.set(instance, (seen.get(instance) ?? 0) + 1);
  if (init.keep) {
    for (const line of response.headers.getSetCookie()) {
      const pair = line.split(";")[0]!;
      const name = pair.slice(0, pair.indexOf("="));
      const value = pair.slice(pair.indexOf("=") + 1);
      if (value === "" || /Max-Age=0\b/i.test(line)) jar.delete(name);
      else jar.set(name, value);
    }
  }
  return { status: response.status, text, json, instance, timing: response.headers.get("server-timing") };
}

/**
 * What a person reads on a page: no scripts, no styles, no tags. A page is streamed, and the pieces do not
 * always arrive in the same order, so two pages are compared by their words, sorted.
 */
const words = (html: string) => visible(html).split(" ").sort().join(" ");
const visible = (html: string) =>
  html
    .replace(/<(script|style|template)[\s\S]*?<\/\1>/g, " ")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();

/** The health check without the parts that are allowed to differ: which process answered and how long it took. */
const healthView = (got: Got) => {
  const { instance, started_at, visit, ...rest } = got.json ?? {};
  const { built_ms, kept_here, ...known } = visit ?? {};
  return JSON.stringify({ ...rest, visit: known });
};

interface Read {
  name: string;
  path: string;
  view: (got: Got) => string;
  status?: number;
}

/**
 * Read the same things `count` times or more, some one at a time and some in bursts, and compare every answer
 * with the first one of its kind.
 */
async function readMany(label: string, reads: Read[], count: number): Promise<Map<string, Got>> {
  const first = new Map<string, Got>();
  const servedBy = new Set<string>();
  let done = 0;
  const one = async (read: Read) => {
    const got = await ask(read.path);
    done++;
    if (got.instance) servedBy.add(got.instance);
    const want = read.status ?? 200;
    if (!check(got.status === want, `${label}: ${read.name} answered ${got.status}, not ${want} (process ${got.instance ?? "?"})`)) return;
    const known = first.get(read.name);
    if (!known) return void first.set(read.name, got);
    if (read.view(got) !== read.view(known)) {
      const [a, b] = [read.view(known), read.view(got)];
      let at = 0;
      while (at < a.length && a[at] === b[at]) at++;
      fail(`${label}: ${read.name} from process ${got.instance ?? "?"} differs from process ${known.instance ?? "?"} at character ${at}: "${a.slice(Math.max(0, at - 40), at + 60)}" against "${b.slice(Math.max(0, at - 40), at + 60)}"`);
    }
  };
  for (let round = 0; done < count * reads.length; round++) {
    if (round % 2 === 0) for (const read of reads) await one(read);
    else await Promise.all(Array.from({ length: BURST }, (_, i) => one(reads[(i + round) % reads.length]!)));
  }
  console.log(`  ${label}: ${done} reads, answered by ${servedBy.size} process${servedBy.size === 1 ? "" : "es"}`);
  return first;
}

const started = Date.now();
console.log(`probe of ${base}`);

// 1. a browser nobody has seen starts a run that is held for a person
const health = await ask("/api/health");
if (!check(health.status === 200 && health.json?.ok === true, `the health check answered ${health.status}`)) process.exit(1);
check(health.json.sessions === true, "the server does not keep a demo per visitor (sessions is not on)");
const start = await ask("/api/try", { body: { scenario: "mail-customer-or-stranger", rules: "v2" }, keep: true });
if (!check(start.status === 200 && typeof start.json?.runId === "string", `starting the run answered ${start.status}: ${start.text.slice(0, 200)}`)) process.exit(1);
const runId: string = start.json.runId;
check(jar.size >= 2, "starting a run did not give the browser its cookies");
console.log(`1. started run ${runId} on process ${start.instance}; server time: ${start.timing ?? "not reported"}`);
console.log(`   cookies: ${[...jar].map(([name, value]) => `${name} ${value.length} bytes`).join(", ")}`);

// 2. bursts, until enough different processes have answered
let bursts = 0;
while (seen.size < WANT_INSTANCES && bursts < MAX_BURSTS) {
  await Promise.all(Array.from({ length: BURST }, () => ask("/api/health")));
  bursts++;
  if (seen.size < WANT_INSTANCES) await sleep(150);
}
console.log(`2. ${bursts} burst${bursts === 1 ? "" : "s"} of ${BURST}: ${seen.size} different process${seen.size === 1 ? "" : "es"} so far (${[...seen.keys()].join(", ")})`);
check(seen.size >= WANT_INSTANCES, `only ${seen.size} different process(es) answered after ${bursts} bursts; wanted ${WANT_INSTANCES}`);

// 3. while the call is held: every process shows it waiting
const runView = (got: Got) => JSON.stringify(got.json);
const pageView = (got: Got) => words(got.text);
const reads = (approvalId: string | null): Read[] => [
  { name: "the run", path: `/api/runs/${runId}`, view: runView },
  { name: "the approvals list", path: "/api/approvals", view: runView },
  { name: "the run page", path: `/app/runs/${runId}`, view: pageView },
  { name: "the health check", path: "/api/health", view: healthView },
  ...(approvalId ? [{ name: "the held call", path: `/api/approvals/${approvalId}`, view: runView }] : []),
];
console.log("3. while the call waits for a person");
const held = await readMany("held", reads(null), 12);
const heldRun = held.get("the run")?.json;
const pending = (held.get("the approvals list")?.json?.pending ?? []) as { approval: { id: string; run_id: string; tool: string } }[];
const mine = pending.find((p) => p.approval.run_id === runId);
check(heldRun?.live?.done === false && !heldRun?.run?.ended_at, "the held run does not show as still going");
check(visible(held.get("the run page")?.text ?? "").includes("still open"), "the run page does not show the held run as still open");
check(pending.length === 4, `the queue shows ${pending.length} waiting calls, not the 3 seeded ones and this one`);
if (!check(Boolean(mine), "the held call of this run is not in the approvals list")) process.exit(1);
const approvalId = mine!.approval.id;

// 4. answer it, then read everything at least READS times
const answered = await ask(`/api/approvals/${approvalId}`, { body: { action: "approve", by: "probe" }, keep: true });
check(answered.status === 200, `the answer was refused with ${answered.status}: ${answered.text.slice(0, 200)}`);
console.log(`4. approved ${approvalId} on process ${answered.instance}; server time: ${answered.timing ?? "not reported"}`);
const after = await readMany("approved", reads(approvalId), READS);
const doneRun = after.get("the run")?.json;
const doneCall = after.get("the held call")?.json;
const queue = after.get("the approvals list")?.json;
check(doneRun?.live?.done === true && Boolean(doneRun?.run?.ended_at), "the approved run does not show as finished");
check(doneRun?.calls?.at(-1)?.forwarded === true, "the approved call does not show as sent to the tool");
check(doneRun?.chain?.ok === true, "the audit chain of the run does not verify");
check(doneCall?.approval?.status === "approved" && doneCall?.approval?.decided_by === "probe", "the held call does not show the answer");
check(doneCall?.outcome?.state === "forwarded", `the outcome of the held call is ${doneCall?.outcome?.state}`);
check((queue?.pending ?? []).length === 3 && !(queue?.pending ?? []).some((p: { approval: { id: string } }) => p.approval.id === approvalId), "the answered call is still in the queue");
const pageText = visible(after.get("the run page")?.text ?? "");
check(pageText.includes(runId) && /ended \d\d:\d\d:\d\d/.test(pageText), "the run page does not show the run as ended");

// 5. somebody else does not see this run
const stranger = await ask(`/api/runs/${runId}`, { cookies: false });
check(stranger.status === 404, `a browser without the cookies got ${stranger.status} for this run`);

// 6. reset, and the reset holds everywhere
const reset = await ask("/api/demo/reset", { body: {}, keep: true });
check(reset.status === 200 && jar.size === 0, `the reset answered ${reset.status} and left ${jar.size} cookie(s)`);
console.log("6. after the reset");
const fresh = await readMany("reset", [{ name: "the run", path: `/api/runs/${runId}`, view: runView, status: 404 }, { name: "the approvals list", path: "/api/approvals", view: runView }, { name: "the health check", path: "/api/health", view: healthView }], 8);
check((fresh.get("the approvals list")?.json?.pending ?? []).length === 3, "after the reset the queue does not show the 3 seeded calls");

const seconds = ((Date.now() - started) / 1000).toFixed(1);
console.log(`instances seen: ${seen.size} (${[...seen].map(([id, n]) => `${id} x${n}`).join(", ")})`);
console.log(`${requests} requests in ${seconds} s, ${failures.length} failure${failures.length === 1 ? "" : "s"}`);
console.log(failures.length ? "PROBE FAILED" : "PROBE PASSED");
process.exit(failures.length ? 1 : 0);
