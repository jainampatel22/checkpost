// npm run bench: what does the gateway add to one tool call?
// 500 calls to a tool that answers "pong", sent straight to the server and sent through checkpost, both over
// stdio, taking turns so that anything else the machine is doing hits both the same. Every call through
// checkpost is decided, logged to SQLite (three writes, each with an audit entry) and redacted.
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

async function connect(command: string, args: string[]): Promise<Client> {
  const client = new Client({ name: "bench", version: "1.0.0" });
  await client.connect(new StdioClientTransport({ command, args, cwd: root, env: process.env as Record<string, string>, stderr: "ignore" }));
  return client;
}

async function time(client: Client, n: number): Promise<number> {
  const started = performance.now();
  const result = await client.callTool({ name: "ping", arguments: { n } });
  const ms = performance.now() - started;
  if (result.isError) throw new Error(`ping failed: ${JSON.stringify(result.content)}`);
  return ms;
}

const percentile = (sorted: number[], p: number) => sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;
const summary = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const round = (x: number) => Math.round(x * 1000) / 1000;
  return { p50: round(percentile(sorted, 50)), p95: round(percentile(sorted, 95)), p99: round(percentile(sorted, 99)), mean: round(values.reduce((a, b) => a + b, 0) / values.length) };
};

const direct = await connect(echo[0]!, echo.slice(1));
const through = await connect(node, ["--import", "tsx", join(root, "src/bin.ts"), "--agent", "bench-bot", "--policy", join(dir, "policy.yaml"), "--db", join(dir, "bench.db"), "--lock", join(dir, "none.json"), "--", ...echo]);
try {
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
  const result = {
    command: "npm run bench",
    calls: CALLS,
    warmup_calls: WARMUP,
    node: process.version,
    platform: `${process.platform} ${process.arch}`,
    ms: { direct: summary(directMs), through_checkpost: summary(throughMs), added: summary(added) },
  };
  console.log(`${CALLS} calls to a trivial tool over stdio, after ${WARMUP} warm-up calls (${result.node}, ${result.platform})\n`);
  console.log(table([
    ["milliseconds per call", "p50", "p95", "p99", "mean"],
    ...Object.entries(result.ms).map(([name, s]) => [name.replace("_", " "), s.p50.toFixed(3), s.p95.toFixed(3), s.p99.toFixed(3), s.mean.toFixed(3)]),
  ]));
  console.log("\n'added' is the difference within each pair of calls (through checkpost minus direct), then the percentile.");
  writeFileSync(join(root, "evals/results/bench.json"), `${JSON.stringify(result, null, 2)}\n`);
} finally {
  await direct.close();
  await through.close();
  rmSync(dir, { recursive: true, force: true });
}
