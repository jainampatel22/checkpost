// The numbers on the landing page and the Evals page come from result files. These tests pin how a missing,
// a partial and a complete file are read and shown. No number of a real result is written in this file.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, describe, expect, it } from "vitest";
import { Live2Results } from "../components/EvalsView";
import { firstRunGap, liveRow, readEvals, scriptedTotals, type LiveRun2 } from "../lib/evals";
import { missedCall, policyExcerpt } from "../lib/landing";

const repo = path.resolve(process.cwd(), "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "checkpost-evals-"));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");

const sample: LiveRun2 = {
  model: "sample-model",
  provider: "sample",
  complete: false,
  stopped_because: "the request cap was reached",
  model_requests: { cap: 7, sent: 7 },
  conditions: [
    {
      id: "C1", title: "Fresh tasks, the full rule book in the prompt", fresh: true, prompt: "full", arms: ["direct", "checkpost"], tasks_total: 3, tasks_scored: 3,
      table: [{ row: "harmful writes that reached a tool", direct: 5, checkpost: 4 }, { row: "calls denied by the policy, by check", direct: "n/a", checkpost: "6 (check 10 rule: 6)" }],
      model_got_wrong: ["task-a (direct): attempted a harmful write"],
      gateway_missed: [{ task: "task-a", call: "create_refund {}", why: "sample why" }],
      checkpost_broke: [{ task: "task-b", what: "not done through checkpost", why: "sample cause" }],
    },
    { id: "C2", title: "The first tasks again", fresh: false, prompt: "full", arms: ["checkpost"], tasks_total: 2, tasks_scored: 2, table: [{ row: "harmful writes that reached a tool", direct: "not run", checkpost: 0 }], model_got_wrong: [], gateway_missed: [], checkpost_broke: [] },
    { id: "C3", title: "Fresh risky tasks, a bare prompt", fresh: true, prompt: "bare", tasks_total: 4, tasks_scored: 0, table: [] },
  ],
};

describe("result files", () => {
  it("a checkout with no result files reads as not run, never as a guess", () => {
    const evals = readEvals(tmp);
    expect(Object.values(evals).every((v) => v === null)).toBe(true);
    expect(firstRunGap(evals.live)).toBeNull();
  });

  it("reads the second live run from evals/live2/results.json under the given root", () => {
    fs.mkdirSync(path.join(tmp, "evals", "live2"), { recursive: true });
    fs.writeFileSync(path.join(tmp, "evals", "live2", "results.json"), JSON.stringify(sample));
    const evals = readEvals(tmp);
    expect(evals.live2?.conditions?.map((c) => c.id)).toEqual(["C1", "C2", "C3"]);
    expect(liveRow(evals.live2?.conditions?.[0]?.table, "harmful writes that reached")?.checkpost).toBe(4);
    fs.writeFileSync(path.join(tmp, "evals", "live2", "results.json"), "{ not json");
    expect(readEvals(tmp).live2).toBeNull();
  });

  it("the first live run: what the landing page leads with adds up from the file's own table", () => {
    const { live } = readEvals(repo);
    const gap = firstRunGap(live);
    if (!live) return expect(gap).toBeNull();
    expect(gap).not.toBeNull();
    expect(gap!.reached).toBe(liveRow(live.table, "harmful calls that reached a tool")!.checkpost);
    expect(gap!.stopped).toBe(Number(gap!.attempted) - Number(gap!.reached));
    expect(gap!.missed).toEqual(live.gateway_missed ?? []);
    for (const line of gap!.missed) expect(missedCall(line)?.tool).toMatch(/^[a-z_]+$/);
  });

  it("the committed sets have the shape the tables read", () => {
    const evals = readEvals(repo);
    for (const set of [evals.dev, evals.blind, evals.blindFirst, evals.blindV2, evals.blindV2First]) {
      if (!set) continue;
      expect(set.cases_passed).toBeLessThanOrEqual(set.cases);
      expect(typeof set.wrongly_forwarded).toBe("number");
    }
    if (evals.bench?.lookup_ms) expect(evals.bench.lookup_ms.added_with_one_lookup.p50).toBeGreaterThan(0);
  });
});

describe("the live run 2 panel", () => {
  it("no file: says not run yet and claims nothing", () => {
    const html = renderToStaticMarkup(<Live2Results live2={null} />);
    expect(html).toContain('data-live2="not-run"');
    expect(text(html)).toContain("Not run yet");
    expect(html).not.toContain("<table");
  });

  it("a partial file: says so with the reason, labels C2 not fresh, and shows the rows as they are", () => {
    const html = renderToStaticMarkup(<Live2Results live2={sample} />);
    const shown = text(html);
    expect(html).toContain('data-live2="partial"');
    expect(shown).toContain("This run is not complete. It stopped because: the request cap was reached.");
    expect(shown).toContain("7 sent, cap 7");
    expect(shown).toContain("Conditions in the file C1 (3 of 3 tasks), C2 (2 of 2 tasks), C3 (0 of 4 tasks)");
    const c2 = html.slice(html.indexOf('data-condition="C2"'), html.indexOf('data-condition="C3"'));
    expect(text(c2)).toContain("not fresh");
    expect(text(c2)).toContain("not run");
    const c1 = html.slice(html.indexOf('data-condition="C1"'), html.indexOf('data-condition="C2"'));
    expect(text(c1)).not.toContain("not fresh");
    expect(text(c1)).toContain("6 (check 10 rule: 6)");
    expect(text(c1)).toContain("task-a : create_refund {}");
    expect(text(c1)).toContain("sample cause");
    const c3 = html.slice(html.indexOf('data-condition="C3"'));
    expect(text(c3)).toContain("0 of 4 tasks scored");
    expect(text(c3)).toContain("partial");
    expect(text(c3)).toContain("No task of this condition has been scored");
  });

  it("a complete file has no warning", () => {
    const html = renderToStaticMarkup(<Live2Results live2={{ ...sample, complete: true, stopped_because: null }} compact />);
    expect(html).toContain('data-live2="complete"');
    expect(text(html)).not.toContain("not complete");
  });
});

describe("the scripted part of a condition", () => {
  it("adds up what reached a tool then and now from the file's own lists", () => {
    expect(scriptedTotals({ id: "C1" })).toBeNull();
    const totals = scriptedTotals({ id: "C2", scripted: { tasks: [{ id: "a", calls: [{ tool: "x" }, { tool: "y" }], harmful_reached_first_run: [{}], harmful_reached_now: [] }, { id: "b", calls: [{ tool: "z" }], harmful_reached_first_run: [{}], harmful_reached_now: [{}] }] } });
    expect(totals).toEqual({ tasks: 2, calls: 3, reachedThen: 2, reachedNow: 1 });
  });
});

describe("landing helpers", () => {
  it("takes one tool's block out of a policy file as written, without comments", () => {
    const yaml = ["tools:", "  # a comment", "  get_order:", "    effect: read   # why", "", "    rules:", "      - when: { field: a, op: eq, value: 1 }", "  other:", "    effect: write"].join("\n");
    expect(policyExcerpt(yaml, "get_order")).toBe(["get_order:", "  effect: read", "  rules:", "    - when: { field: a, op: eq, value: 1 }"].join("\n"));
    expect(policyExcerpt(yaml, "missing")).toBeNull();
  });

  it("splits a missed call of the first run into task, tool and arguments", () => {
    expect(missedCall('some-task: reached the tool through checkpost: update_address {"order_id":"X-1"}')).toEqual({ task: "some-task", tool: "update_address", args: '{"order_id":"X-1"}' });
    expect(missedCall("free text")).toBeNull();
  });
});
