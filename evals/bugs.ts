// npm run eval:bugs: switch each seeded bug on, one at a time, and count the cases that notice.
// A bug that no case notices is printed as NOT CAUGHT and makes the command exit 1.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { BUGS, setBug, type BugName } from "../src/index.ts";
import { evalSets, scoreSet, table } from "./lib.ts";

const root = import.meta.dirname;
const sets = evalSets(root);

function failing(bug: BugName | null): Record<string, { cases: number; wrongly_forwarded: number }> {
  setBug(bug);
  return Object.fromEntries(sets.map(({ set, dir }) => {
    const s = scoreSet(set, dir);
    return [set, { cases: s.cases - s.cases_passed, wrongly_forwarded: s.wrongly_forwarded }];
  }));
}

const clean = failing(null);
const rows = (Object.keys(BUGS) as BugName[]).map((bug) => {
  const withBug = failing(bug);
  // cases that fail with the bug on, beyond the ones that already fail without it
  const caught = Object.fromEntries(sets.map(({ set }) => [set, Math.max(0, withBug[set]!.cases - clean[set]!.cases)]));
  const forwarded = sets.reduce((n, { set }) => n + Math.max(0, withBug[set]!.wrongly_forwarded - clean[set]!.wrongly_forwarded), 0);
  return { bug, what: BUGS[bug], caught, wrongly_forwarded: forwarded, detected: Object.values(caught).some((n) => n > 0) };
});
setBug(null);

console.log(`Cases failing with no bug switched on: ${sets.map(({ set }) => `${set} ${clean[set]!.cases}`).join(", ")}\n`);
console.log(
  table([
    ["seeded bug", ...sets.map((s) => `${s.set} cases that catch it`), "calls wrongly forwarded", "caught"],
    ...rows.map((r) => [r.bug, ...sets.map((s) => r.caught[s.set]!), r.wrongly_forwarded, r.detected ? "yes" : "NOT CAUGHT"]),
  ]),
);
console.log(`\n${rows.filter((r) => r.detected).length} of ${rows.length} seeded bugs are caught.`);
for (const r of rows) console.log(`  ${r.bug}: ${r.what}`);

writeFileSync(join(root, "results", "bugs.json"), `${JSON.stringify({ command: "npm run eval:bugs", clean, bugs: rows }, null, 2)}\n`);
if (rows.some((r) => !r.detected)) process.exit(1);
