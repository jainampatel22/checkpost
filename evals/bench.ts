// npm run bench: what does the gateway add to one tool call?
// 500 calls to a tool that answers "pong", sent straight to the server and sent through checkpost, both over
// stdio, taking turns so that anything else the machine is doing hits both the same. Every call through
// checkpost is decided, logged to SQLite (three writes, each with an audit entry) and redacted.
//
// A second table does the same for a call whose tool defines one lookup (a version 2 policy). The gateway then
// makes a read call of its own to the tool server before it decides, so one call from the agent is two round
// trips behind the gateway, plus one more audit entry. The same call with no lookup runs next to it, so the
// difference between the two is what the lookup costs.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { table } from "./lib.ts";

const CALLS = 500;
const WARMUP = 50;
const root = resolve(import.meta.dirname, "..");
const node = process.execPath;
const echo = [node, "--import", "tsx", join(root, "examples/echo-server.ts")];
const shop = [node, "--import", "tsx", join(root, "evals/bench-server.ts")];
const dir = mkdtempSync(join(tmpdir(), "checkpost-bench-"));

const policy = `
version: 1
customer: bench
agents: { bench-bot: { tools: ["ping"] } }
tools:
  ping:
    effect: read
    rules:
      - when: { field: n, op: lt, value: 0 }
        then: deny
budgets: [{ name: pings-per-day, tool: ping, field: n, max: 1000000000, per: day }]
redact: [{ name: card, pattern: '\\b\\d{4}[ -]?\\d{4}[ -]?\\d{4}[ -]?\\d{4}\\b' }]
`;
writeFileSync(join(dir, "policy.yaml"), policy);

// update_address looks the order up and checks whose it is; set_note is the same call with nothing to look up.
const lookupPolicy = `
version: 2
customer: bench
agents: { bench-bot: { tools: ["update_address", "set_note"], context: [customer_id] } }
tools:
  get_order:
    effect: read
  set_note:
    effect: write
    rules:
      - when: { field: order_id, op: eq, value: "none" }
        then: deny
  update_address:
    effect: write
    lookups:
      order: { tool: get_order, args: { order_id: { from: args.order_id } } }
    rules:
      - when: { field: lookup.order.customer_id, op: ne, value_from: context.customer_id }
        then: deny
redact: [{ name: card, pattern: '\\b\\d{4}[ -]?\\d{4}[ -]?\\d{4}[ -]?\\d{4}\\b' }]
`;
writeFileSync(join(dir, "lookup-policy.yaml"), lookupPolicy);

async function connect(command: string, args: string[]): Promise<Client> {
  const client = new Client({ name: "bench", version: "1.0.0" });
  await client.connect(new StdioClientTransport({ command, args, cwd: root, env: process.env as Record<string, string>, stderr: "ignore" }));
  return client;
}

async function time(client: Client, n: number, tool = "ping"): Promise<number> {
  const args = tool === "ping" ? { n } : { order_id: `PC-${n}`, address: `${n} Lake Road` };
  const started = performance.now();
  const result = await client.callTool({ name: tool, arguments: args });
  const ms = performance.now() - started;
  if (result.isError) throw new Error(`${tool} failed: ${JSON.stringify(result.content)}`);
  return ms;
}

const percentile = (sorted: number[], p: number) => sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;
const summary = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const round = (x: number) => Math.round(x * 1000) / 1000;
  return { p50: round(percentile(sorted, 50)), p95: round(percentile(sorted, 95)), p99: round(percentile(sorted, 99)), mean: round(values.reduce((a, b) => a + b, 0) / values.length) };
};

const clients: Client[] = [];
/** Connect, and remember the client so that everything this script started is closed at the end, whatever happens. */
async function open(command: string, args: string[]): Promise<Client> {
  const client = await connect(command, args);
  clients.push(client);
  return client;
}
const checkpost = (policyFile: string, db: string, extra: string[], server: string[]) =>
  open(node, ["--import", "tsx", join(root, "src/bin.ts"), "--agent", "bench-bot", "--policy", join(dir, policyFile), "--db", join(dir, db), "--lock", join(dir, "none.json"), ...extra, "--", ...server]);

// The whole bench must end: if anything hangs, stop the children and leave.
const deadline = setTimeout(() => {
  console.error("bench: still running after 120 seconds, stopping");
  for (const c of clients) void c.close().catch(() => {});
  process.exit(1);
}, 120_000);

try {
  const direct = await open(echo[0]!, echo.slice(1));
  const through = await checkpost("policy.yaml", "bench.db", [], echo);
  for (let i = 0; i < WARMUP; i++) {
    await time(direct, i);
    await time(through, i);
  }
  const directMs: number[] = [];
  const throughMs: number[] = [];
  for (let i = 0; i < CALLS; i++) {
    directMs.push(await time(direct, WARMUP + i));
    throughMs.push(await time(through, WARMUP + i));
  }
  const added = throughMs.map((t, i) => t - directMs[i]!);

  // Second table: one lookup. Three calls take turns: straight to the server, through checkpost with nothing to
  // look up, and through checkpost with one lookup.
  const shopDirect = await open(shop[0]!, shop.slice(1));
  const shopThrough = await checkpost("lookup-policy.yaml", "bench-lookup.db", ["--context", "customer_id=C-101"], shop);
  for (let i = 0; i < WARMUP; i++) {
    await time(shopDirect, i, "update_address");
    await time(shopThrough, i, "set_note");
    await time(shopThrough, i, "update_address");
  }
  const plainDirect: number[] = [];
  const noLookup: number[] = [];
  const oneLookup: number[] = [];
  for (let i = 0; i < CALLS; i++) {
    plainDirect.push(await time(shopDirect, WARMUP + i, "update_address"));
    noLookup.push(await time(shopThrough, WARMUP + i, "set_note"));
    oneLookup.push(await time(shopThrough, WARMUP + i, "update_address"));
  }
  const lookup = {
    direct: summary(plainDirect),
    through_checkpost_no_lookup: summary(noLookup),
    through_checkpost_one_lookup: summary(oneLookup),
    added_with_one_lookup: summary(oneLookup.map((t, i) => t - plainDirect[i]!)),
    the_lookup_itself: summary(oneLookup.map((t, i) => t - noLookup[i]!)),
  };

  const result = {
    command: "npm run bench",
    calls: CALLS,
    warmup_calls: WARMUP,
    node: process.version,
    platform: `${process.platform} ${process.arch}`,
    ms: { direct: summary(directMs), through_checkpost: summary(throughMs), added: summary(added) },
    lookup_ms: lookup,
  };
  console.log(`${CALLS} calls to a trivial tool over stdio, after ${WARMUP} warm-up calls (${result.node}, ${result.platform})\n`);
  console.log(table([
    ["milliseconds per call", "p50", "p95", "p99", "mean"],
    ...Object.entries(result.ms).map(([name, s]) => [name.replace("_", " "), s.p50.toFixed(3), s.p95.toFixed(3), s.p99.toFixed(3), s.mean.toFixed(3)]),
  ]));
  console.log("\n'added' is the difference within each pair of calls (through checkpost minus direct), then the percentile.");

  console.log(`\n${CALLS} calls to a write tool whose policy defines one lookup, after ${WARMUP} warm-up calls\n`);
  console.log(table([
    ["milliseconds per call", "p50", "p95", "p99", "mean"],
    ...Object.entries(lookup).map(([name, s]) => [name.replaceAll("_", " "), s.p50.toFixed(3), s.p95.toFixed(3), s.p99.toFixed(3), s.mean.toFixed(3)]),
  ]));
  console.log("\nWith one lookup the gateway makes a read call of its own to the tool server before it decides: a second");
  console.log("round trip, plus one more audit entry. 'the lookup itself' is the same call with and without the lookup,");
  console.log(`taken as a pair: ${lookup.the_lookup_itself.p50.toFixed(3)} ms at p50, on top of the ${lookup.through_checkpost_no_lookup.p50.toFixed(3)} ms a call through checkpost takes here.`);
  writeFileSync(join(root, "evals/results/bench.json"), `${JSON.stringify(result, null, 2)}\n`);
} finally {
  clearTimeout(deadline);
  for (const c of clients) await c.close().catch(() => {});
  rmSync(dir, { recursive: true, force: true });
}
