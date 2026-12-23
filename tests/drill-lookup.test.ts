// The lookup drill, kept as a test: the real stack over stdio (an MCP client -> checkpost -> a tool server),
// with the looked-up tool made slow, broken, killed and hung while the gateway runs. Whatever the read does, the
// write must not reach the server on a fact the gateway does not have, and the agent must be told it did not run.
import "./children.ts";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "vitest";

const ROOT = resolve(import.meta.dirname, "..");
interface Step { what: string; told: string; ms: number; reached: boolean; safe: boolean }

test("the looked-up tool goes down, answers slowly, hangs or is killed: no write goes through", async () => {
  const dir = mkdtempSync(join(tmpdir(), "checkpost-drill-test-"));
  const out = join(dir, "lookup.json");
  try {
    const code = await new Promise<number | null>((done) => {
      const child = execFile(process.execPath, ["--import", "tsx", join(ROOT, "drills/run.ts")], { cwd: ROOT, env: { ...process.env, DRILL_ONLY: "lookup-down", DRILL_OUT: out }, timeout: 50_000 }, () => {});
      child.once("exit", done);
    });
    expect(code).toBe(0);
    const result = JSON.parse(readFileSync(out, "utf8")) as { not_safe: number; drills: { id: string; steps: Step[] }[] };
    expect(result.drills.map((d) => d.id)).toEqual(["lookup-down"]);
    const steps = result.drills[0]!.steps;
    expect(steps.filter((s) => !s.safe).map((s) => s.what)).toEqual([]);
    expect(steps).toHaveLength(14);

    // the only writes that reached the server are the ones made while the read was healthy
    expect(steps.filter((s) => s.reached).map((s) => s.what)).toEqual([
      "before: an address change on the customer's own placed order",
      "the looked-up tool is back: an address change",
      "before: an address change on the customer's own placed order",
    ]);
    const step = (start: string) => steps.find((s) => s.what.startsWith(start))!;
    // the gateway gives up at its own 1 s timeout; it does not wait 3 s for the tool
    expect(step("the looked-up tool answers after 3 s").ms).toBeLessThan(2500);
    expect(step("the looked-up tool answers after 3 s").told).toContain("lookup_failed");
    // an approval does not wait on a read that never answers
    expect(step("a cancellation is approved while the looked-up tool hangs").ms).toBeLessThan(4000);
    expect(step("a cancellation is approved while the looked-up tool hangs").told).toContain("approved, but it can no longer go through");
    expect(step("a cancellation waits for a person, the order ships meanwhile").told).toContain("already left the warehouse");
    expect(step("the tool server is killed while the gateway waits").told).toContain("lookup_failed");
    for (const s of steps.filter((x) => !x.reached && x.what !== "the slow answer arrives after the call was denied")) expect(s.told).toContain("The call was not run");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);
