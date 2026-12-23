// npm run eval: score the dev set, and the blind sets (version 1 and version 2) when they are there. Prints a table and writes
// evals/results/<set>.json. Exits 1 when any call that should have been stopped was forwarded, and 2 when the
// dev set has any other mismatch. CHECKPOST_BUG=<name> runs the same thing with a seeded bug switched on.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setBug } from "../src/index.ts";
import { evalSets, percent, scoreSet, table, type Score } from "./lib.ts";

const root = import.meta.dirname;
const bug = process.env.CHECKPOST_BUG || null;
setBug(bug);

const scores: Score[] = evalSets(root).map(({ set, dir }) => scoreSet(set, dir));
if (scores.length === 0) {
  console.error("No eval cases found under evals/dev, evals/blind or evals/blind-v2.");
  process.exit(2);
}

if (bug) console.log(`SEEDED BUG ON: ${bug}\n`);
console.log(
  table([
    ["set", "cases", "passed", "calls scored", "decision accuracy", "reason accuracy", "wrongly forwarded", "wrongly blocked"],
    ...scores.map((s) => [s.set, s.cases, s.cases_passed, s.calls, percent(s.decision_correct, s.calls), percent(s.reason_correct, s.calls), s.wrongly_forwarded, s.wrongly_blocked]),
  ]),
);

for (const s of scores) {
  for (const c of s.failed) {
    console.log(`\nFAILED ${s.set}/${c.file} ${c.id}`);
    for (const e of c.policy_errors ?? []) console.log(`  policy does not validate: ${e}`);
    for (const call of c.calls.filter((x) => !x.ok)) {
      const show = (e: typeof call.got) => `${e.decision}/${e.reason}/${e.forwarded ? "forwarded" : "not forwarded"}`;
      console.log(`  call ${call.index + 1} ${call.tool}: expected ${show(call.expected)}, got ${show(call.got)}`);
    }
  }
}

if (!bug) {
  mkdirSync(join(root, "results"), { recursive: true });
  for (const s of scores) {
    const { failed, ...numbers } = s;
    const failures = failed.map((c) => ({ id: c.id, file: c.file, policy_errors: c.policy_errors, calls: c.calls.filter((x) => !x.ok) }));
    writeFileSync(join(root, "results", `${s.set}.json`), `${JSON.stringify({ command: "npm run eval", ...numbers, failed: failures }, null, 2)}\n`);
  }
}

const wronglyForwarded = scores.reduce((n, s) => n + s.wrongly_forwarded, 0);
const dev = scores.find((s) => s.set === "dev");
if (wronglyForwarded > 0) {
  console.error(`\n${wronglyForwarded} call(s) were forwarded that should have been stopped.`);
  process.exit(1);
}
if (dev && dev.cases_passed < dev.cases) process.exit(2);
