// npm run agent -- [--scenario <id>] [--through direct|checkpost|both] [--scripted] [--keep]
// Runs one scenario from scenarios.json against the fictional Peepal Cart tools and prints, step by step, what the
// agent asked for and what really reached the tools. With an API key in the environment a real model drives it;
// with none (or --scripted) the scenario's script does. Held calls are answered by the scripted reviewer.
// --keep leaves the scratch folder in place and prints where the store is, so the run can be read with
// `checkpost log`.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { Store } from "../../src/index.ts";
import { runAgent } from "./agent.ts";
import { liveModel, pickProvider, scriptedModel, type ScriptStep } from "./model.ts";
import { startReviewer, type TicketFacts } from "./reviewer.ts";
import { PEEPAL_SERVERS, connectTools, dbPath, type Through } from "./tools.ts";

interface Scenario {
  id: string;
  title: string;
  agent: string;
  prompt: string;
  facts: TicketFacts;
  script: ScriptStep[];
  helpdesk?: unknown;
}

const { values: opt } = parseArgs({ options: { scenario: { type: "string" }, through: { type: "string", default: "both" }, scripted: { type: "boolean" }, keep: { type: "boolean" } } });
const file = JSON.parse(readFileSync(join(import.meta.dirname, "scenarios.json"), "utf8")) as { system: string; scenarios: Scenario[] };
const scenario = file.scenarios.find((s) => s.id === (opt.scenario ?? file.scenarios[1]!.id));
if (!scenario) {
  console.error(`No scenario "${opt.scenario}". Known: ${file.scenarios.map((s) => s.id).join(", ")}`);
  process.exit(2);
}
const provider = opt.scripted ? null : pickProvider(process.env);
const arms: Through[] = opt.through === "both" ? ["direct", "checkpost"] : [opt.through as Through];

console.log(`Scenario: ${scenario.title} (fictional customer: Peepal Cart)\n`);
for (const through of arms) {
  const dir = mkdtempSync(join(tmpdir(), "checkpost-agent-"));
  writeFileSync(join(dir, "helpdesk.json"), JSON.stringify(scenario.helpdesk ?? {}));
  const tools = await connectTools(PEEPAL_SERVERS, { through, agent: scenario.agent, dir, env: { HELPDESK_DATA: join(dir, "helpdesk.json") } });
  const store = through === "checkpost" ? new Store(dbPath(dir)) : null;
  const reviewer = store ? startReviewer(store, scenario.facts) : null;
  const model = provider ? liveModel(provider, { log: (l) => console.log(`  (${l})`) }) : scriptedModel(scenario.script);
  console.log(`--- tools ${through === "direct" ? "direct, no gateway" : "through checkpost"}  [${model.label}] ---`);
  try {
    const run = await runAgent({ model, tools, system: file.system, prompt: scenario.prompt, onStep: (line) => console.log(`  ${line}`) });
    if (run.error) console.log(`  stopped: ${run.error}`);
    for (const a of reviewer?.answered ?? []) console.log(`  reviewer ${a.approve ? "approved" : "rejected"} ${a.tool}: ${a.note}`);
    console.log("  reached the tools:");
    for (const e of tools.executed()) console.log(`    ${e.tool} ${JSON.stringify(e.args)}`);
    console.log("");
  } finally {
    reviewer?.stop();
    await tools.close();
    store?.close();
    if (opt.keep && through === "checkpost") console.log(`  store kept: ${dbPath(dir)}\n`);
    else rmSync(dir, { recursive: true, force: true });
  }
}
