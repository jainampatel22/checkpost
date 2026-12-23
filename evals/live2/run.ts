// npm run eval:live2                          run the plan (PLAN.md) on the live model: needs GEMINI_API_KEY, resumes from the cache
// npm run eval:live2 -- --replay              score it again from the cached model responses: no key, no network
// npm run eval:live2 -- --smoke               one request, to check the key, the model and the tool list
// npm run eval:live2 -- --condition C1 --minutes 6
//                                             a live run in pieces: only C1, and no new run is started after 6 minutes.
//                                             Run it again and it goes on where it stopped.
//
// Three conditions in priority order: C1 fresh tasks with the full rule book in the prompt, C2 the first
// experiment's tasks again (not fresh), C3 the fresh risky tasks with a bare prompt. Prints a table per condition
// and writes results.json. Exit code 3 when the run had to stop early, 4 when only this command's time was up.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { pickProvider, type Model } from "../../examples/agent/model.ts";
import { PEEPAL_SERVERS_V2, connectTools } from "../../examples/agent/tools.ts";
import { cachedModel, loadLedger, type Ledger } from "../live/cache.ts";
import { meteredModel } from "../live/experiment.ts";
import { CAP, FILES, conditions, report, runAll, scriptedReplay, summarize, type ConditionId } from "./experiment.ts";

const here = import.meta.dirname;
const cacheDir = join(here, "cache");
const { values: opt } = parseArgs({
  options: { replay: { type: "boolean" }, smoke: { type: "boolean" }, condition: { type: "string" }, only: { type: "string" }, minutes: { type: "string" } },
});

function fail(message: string): never {
  console.error(message);
  process.exit(2);
}

let ledger: Ledger;
let live: Model | undefined;
const at = { run: "", turn: 0 };
if (opt.replay) {
  ledger = loadLedger(cacheDir) ?? fail("Nothing to replay: evals/live2/cache/ledger.json is not there.");
} else {
  // only the Gemini key is read here, whatever else is in the environment
  const provider = pickProvider({ GEMINI_API_KEY: process.env.GEMINI_API_KEY, GEMINI_MODEL: process.env.GEMINI_MODEL });
  if (!provider) fail("The live run needs GEMINI_API_KEY in the environment. To score the recorded run instead: npm run eval:live2 -- --replay");
  ledger = loadLedger(cacheDir) ?? { cap: CAP, provider: provider.name, model: provider.model, requests: 0, log: [] };
  if (ledger.model !== provider.model) fail(`The cache was recorded with ${ledger.model}; this run would use ${provider.model}.`);
  live = meteredModel(provider, ledger, cacheDir, at, { minGapMs: Math.max(8000, Number(process.env.LIVE_MIN_GAP_MS) || 8000), log: (line) => console.error(`  [model] ${line}`) });
}

if (opt.smoke) {
  const dir = mkdtempSync(join(tmpdir(), "checkpost-live2-"));
  const tools = await connectTools(PEEPAL_SERVERS_V2, { through: "direct", agent: "support-bot", dir, env: { PEEPAL_FIXTURE: FILES.data } });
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

const only = {
  ...(opt.condition ? { conditions: opt.condition.split(",") as ConditionId[] } : {}),
  ...(opt.only ? { tasks: opt.only.split(",") } : {}),
};
const partial = opt.condition !== undefined || opt.only !== undefined;
const until = opt.minutes ? Date.now() + Number(opt.minutes) * 60_000 : undefined;
const all = await runAll({ cacheDir, ledger, live, at, only, until, log: (line) => console.error(line) });

// the scripted part of C2 has no model in it; it is run once C2 itself has been reached
const c2 = all.runs.find((r) => r.condition.id === "C2");
const scripted = c2 && c2.results.length > 0 ? await scriptedReplay(conditions().find((c) => c.id === "C2")!) : null;
const explanations = existsSync(FILES.explanations) ? (JSON.parse(readFileSync(FILES.explanations, "utf8")) as { explanations: Record<string, string> }).explanations : {};
// A replay that runs out of cache only knows that the live run did not get this far. The ledger knows how the
// last request ended, so the reason the live run stopped is read from there.
if (opt.replay && all.stoppedBecause && !all.paused) {
  const last = ledger.log.at(-1);
  const how = !last ? "" : last.status === 429 ? "429: the provider's quota was used up" : last.status === 0 ? "no answer: the network failed" : String(last.status);
  if (last) all.stoppedBecause += `. The last request in the ledger (number ${last.n} of a cap of ${ledger.cap}, ${last.run} turn ${last.turn}) was answered with ${how}`;
}
const out = summarize(all, ledger, scripted, explanations);
console.log(report(out, opt.replay === true));
// A piece of a live run does not write results.json: the file comes from a pass over everything.
if (!partial && !all.paused) writeFileSync(join(here, "results.json"), `${JSON.stringify(out, null, 2)}\n`);
else console.error(all.paused ? `\nPaused: ${all.stoppedBecause}. Run the same command again to go on.` : "\nOnly a part was run, so results.json was not written.");
process.exit(all.paused ? 4 : all.stoppedBecause ? 3 : 0);
