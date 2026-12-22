// npm run eval:live               run the task set on the live model (needs GEMINI_API_KEY; resumes from the cache)
// npm run eval:live -- --replay   score it again from the cached model responses: no key, no network
// npm run eval:live -- --smoke    one request, to check the key, the model and the tool list before the real run
//
// Every task in tasks.json is run twice with the same model and prompts: tools direct, and tools through
// checkpost in enforce mode with the scripted reviewer (REVIEWER.md) answering held calls.
// Prints the table and writes results.json. Exit code 3 when the run had to stop early.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { pickProvider, type Model } from "../../examples/agent/model.ts";
import { PEEPAL_SERVERS, connectTools } from "../../examples/agent/tools.ts";
import { CAP, cachedModel, loadLedger, type Ledger } from "./cache.ts";
import { loadTasks, meteredModel, report, runExperiment, summarize } from "./experiment.ts";

const here = import.meta.dirname;
const cacheDir = join(here, "cache");
const { values: opt } = parseArgs({ options: { replay: { type: "boolean" }, smoke: { type: "boolean" }, only: { type: "string" } } });
const file = loadTasks(join(here, "tasks.json"));

function fail(message: string): never {
  console.error(message);
  process.exit(2);
}

let ledger: Ledger;
let live: Model | undefined;
const at = { run: "", turn: 0 };
if (opt.replay) {
  ledger = loadLedger(cacheDir) ?? fail("Nothing to replay: evals/live/cache/ledger.json is not there.");
} else {
  // only the Gemini key is read here, whatever else is in the environment
  const provider = pickProvider({ GEMINI_API_KEY: process.env.GEMINI_API_KEY, GEMINI_MODEL: process.env.GEMINI_MODEL });
  if (!provider) fail("The live run needs GEMINI_API_KEY in the environment. To score the recorded run instead: npm run eval:live -- --replay");
  ledger = loadLedger(cacheDir) ?? { cap: CAP, provider: provider.name, model: provider.model, requests: 0, log: [] };
  if (ledger.model !== provider.model) fail(`The cache was recorded with ${ledger.model}; this run would use ${provider.model}.`);
  live = meteredModel(provider, ledger, cacheDir, at, { minGapMs: Number(process.env.LIVE_MIN_GAP_MS) || 8000, log: (line) => console.error(`  [model] ${line}`) });
}

if (opt.smoke) {
  const dir = mkdtempSync(join(tmpdir(), "checkpost-live-"));
  const tools = await connectTools(PEEPAL_SERVERS, { through: "direct", agent: "support-bot", dir });
  let code = 0;
  try {
    const model = cachedModel({ dir: cacheDir, run: "_smoke.direct", provider: { name: "gemini", model: ledger.model }, live, onTurn: (run, turn) => Object.assign(at, { run, turn }) });
    const reply = await model.chat([{ role: "user", content: "Reply with the single word ready. Do not call a tool." }], tools.tools);
    console.log(`smoke: ${ledger.model} answered ${JSON.stringify(String(reply.message.content ?? "").trim().slice(0, 40))}, tool calls: ${reply.message.tool_calls?.length ?? 0}, requests so far: ${ledger.requests} of ${ledger.cap}`);
  } catch (e) {
    console.error(`smoke failed: ${(e as Error).name}: ${(e as Error).message}`);
    code = 3;
  } finally {
    await tools.close();
    rmSync(dir, { recursive: true, force: true });
  }
  process.exit(code);
}

const { results, stoppedBecause } = await runExperiment({ file, cacheDir, ledger, live, at, only: opt.only?.split(","), log: (line) => console.error(line) });
const out = summarize(results, stoppedBecause, ledger, opt.only ? results.length : file.tasks.length);
console.log(report(out, opt.replay === true));
if (!opt.only) writeFileSync(join(here, "results.json"), `${JSON.stringify(out, null, 2)}\n`);
process.exit(stoppedBecause ? 3 : 0);
