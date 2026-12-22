/**
 * Fill the demo store with finished runs: allowed, denied, approved with an edit, rejected, and two in shadow mode.
 *   npm run seed
 * The dashboard does the same when it starts in demo mode, so this is for looking at the data from the CLI:
 *   CHECKPOST_DB=web/var/demo.db npx tsx src/bin.ts log        (from the repo root)
 */
import { resetDemo, shutdown } from "../lib/demo";
import { settings } from "../lib/runtime";

const s = settings();
if (!s.demo) {
  console.error("CHECKPOST_DB is set, so this is a real store. The seed only writes the demo store.");
  process.exit(1);
}
const rt = await resetDemo(null, s, false);
const runs = rt.store.listRuns();
const calls = runs.flatMap((r) => rt.store.listCalls(r.id));
const count = (decision: string) => calls.filter((c) => c.decision === decision).length;
console.log(`Seeded ${s.dbPath}`);
console.log(`${runs.length} runs, ${calls.length} calls: ${count("allow")} allowed, ${count("hold")} held, ${count("deny")} denied, ${calls.filter((c) => c.forwarded).length} reached a tool`);
console.log(`audit chain: ${rt.store.verifyChain().ok ? "intact" : "BROKEN"}, ${rt.store.verifyChain().entries} entries`);
await shutdown(rt);
