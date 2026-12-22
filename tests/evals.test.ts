// The eval set is only worth something if it fails when the engine is wrong. These tests hold it to that.
import { afterEach, describe, expect, test } from "vitest";
import { join } from "node:path";
import { BUGS, parsePolicy, setBug, type BugName } from "../src/index.ts";
import { loadCases, scoreSet } from "../evals/lib.ts";
import { ROOT } from "./helpers.ts";

const dev = join(ROOT, "evals/dev");
afterEach(() => setBug(null));

describe("the dev eval set", () => {
  test("has at least 40 cases, with unique ids and valid policies", () => {
    const cases = loadCases(dev).map((c) => c.case);
    expect(cases.length).toBeGreaterThanOrEqual(40);
    expect(new Set(cases.map((c) => c.id)).size).toBe(cases.length);
    for (const c of cases) {
      expect(parsePolicy(c.policy).ok, c.id).toBe(true);
      expect(c.why.length, c.id).toBeGreaterThan(10);
    }
  });

  test("passes completely on the real engine, with nothing wrongly forwarded", () => {
    const score = scoreSet("dev", dev);
    expect(score.failed.map((f) => f.id)).toEqual([]);
    expect(score.wrongly_forwarded).toBe(0);
    expect(score.wrongly_blocked).toBe(0);
  });

  test.each(Object.keys(BUGS) as BugName[])("catches the seeded bug %s with more than one case", (bug) => {
    setBug(bug);
    expect(scoreSet("dev", dev).failed.length).toBeGreaterThanOrEqual(2);
  });

  test("an unknown seeded bug name is an error, not a silent clean run", () => {
    expect(() => setBug("off_by_two")).toThrow(/unknown seeded bug/);
  });

  test("a case whose policy does not validate is scored as denied and not forwarded", async () => {
    const { runCase } = await import("../evals/lib.ts");
    const r = runCase("x.json", { id: "x", title: "", why: "", policy: { version: 2 }, agent: "a", calls: [{ tool: "t", expect: { decision: "allow", reason: "effect_default", forwarded: true } }] });
    expect(r.ok).toBe(false);
    expect(r.calls[0]!.got).toEqual({ decision: "deny", reason: "invalid_policy", forwarded: false });
    expect(r.policy_errors!.length).toBeGreaterThan(0);
  });
});
