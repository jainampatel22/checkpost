import { describe, expect, test } from "vitest";
import { applyEdit, simulate, type SimCall } from "../src/index.ts";
import { policy, shop } from "./policies.ts";

/** "decision/reason/forwarded" per call. */
const play = (p: ReturnType<typeof shop>, agent: string, calls: SimCall[], usage?: Record<string, number>) =>
  simulate(p, agent, calls, usage).map((s) => `${s.verdict.decision}/${s.verdict.reason}/${s.forwarded ? "sent" : "not sent"}`);

const order = (id: string): SimCall => ({ tool: "get_order", args: { order_id: id } });
const refund = (amount: unknown, extra: Partial<SimCall> = {}): SimCall => ({ tool: "create_refund", args: { amount }, ...extra });

describe("steps", () => {
  test("call max_steps + 1 and everything after it is denied", () => {
    const out = play(shop({ limits: { max_steps: 3 } }), "bot", ["a", "b", "c", "d", "e"].map(order));
    expect(out).toEqual(["allow/effect_default/sent", "allow/effect_default/sent", "allow/effect_default/sent", "deny/step_cap/not sent", "deny/step_cap/not sent"]);
  });

  test("denied calls use up steps too", () => {
    const out = play(shop({ limits: { max_steps: 3 } }), "bot", [{ tool: "nope", args: {} }, refund(99999), refund("x"), order("a")]);
    expect(out).toEqual(["deny/unknown_tool/not sent", "deny/rule/not sent", "deny/bad_arguments/not sent", "deny/step_cap/not sent"]);
  });
});

describe("repeats", () => {
  const p = shop({ limits: { max_repeat: 2 } });

  test("the third identical call is denied, and so is the fourth", () => {
    expect(play(p, "bot", [order("a"), order("a"), order("a"), order("a")]).map((s) => s.split("/")[1])).toEqual(["effect_default", "effect_default", "repeat_cap", "repeat_cap"]);
  });

  test("different arguments, or the same arguments in another key order, are counted apart and together", () => {
    const out = play(p, "bot", [
      { tool: "get_order", args: { order_id: "a", full: true } },
      { tool: "get_order", args: { full: true, order_id: "a" } },
      { tool: "get_order", args: { order_id: "A", full: true } },
      { tool: "get_order", args: { full: true, order_id: "a" } },
    ]);
    expect(out.map((s) => s.split("/")[1])).toEqual(["effect_default", "effect_default", "effect_default", "repeat_cap"]);
  });

  test("earlier attempts count whatever their decision", () => {
    const out = play(p, "bot", [refund(99999), refund(99999), refund(99999)]);
    expect(out).toEqual(["deny/rule/not sent", "deny/rule/not sent", "deny/repeat_cap/not sent"]);
    const held = play(p, "bot", [refund(900), refund(900, { approval: "rejected" }), refund(900, { approval: "approved" })]);
    expect(held).toEqual(["hold/irreversible_default/not sent", "hold/irreversible_default/not sent", "deny/repeat_cap/not sent"]);
  });
});

describe("spend", () => {
  test("only forwarded calls cost anything", () => {
    const p = shop({ limits: { max_spend: 0.04 } });
    const out = play(p, "bot", [refund(900), refund(901, { approval: "rejected" }), refund(99999), refund(100), refund(101), refund(102)]);
    expect(out).toEqual([
      "hold/irreversible_default/not sent", // nobody answered
      "hold/irreversible_default/not sent", // rejected
      "deny/rule/not sent",
      "allow/rule/sent", // 0.02
      "allow/rule/sent", // 0.04
      "deny/spend_cap/not sent",
    ]);
  });

  test("an approved hold costs", () => {
    const p = shop({ limits: { max_spend: 0.02 } });
    expect(play(p, "bot", [refund(900, { approval: "approved" }), refund(100)])).toEqual(["hold/irreversible_default/sent", "deny/spend_cap/not sent"]);
  });
});

describe("budgets across a run", () => {
  const p = shop();

  test("forwarded calls add up; the call that would cross the line is denied, a smaller one still fits", () => {
    const out = play(p, "bot", [refund(400), refund(450), refund(500), refund(300), refund(250)], { "refunds-per-day": 3500 });
    // 3500 + 400 + 450 + 500 = 4850; +300 is over; +250 is over too; +150 fits
    expect(out).toEqual(["allow/rule/sent", "allow/rule/sent", "allow/rule/sent", "deny/budget/not sent", "deny/budget/not sent"]);
    expect(play(p, "bot", [refund(400), refund(450), refund(500), refund(300), refund(150)], { "refunds-per-day": 3500 }).at(-1)).toBe("allow/rule/sent");
  });

  test("held and approved counts; held and rejected, timed out or denied does not", () => {
    const out = play(p, "bot", [
      refund(2000, { approval: "approved" }), // 2000
      refund(2500, { approval: "rejected" }),
      refund(2600), // nobody answers
      refund(30000), // denied by rule
      refund(2900, { approval: "approved" }), // 4900
      refund(200), // would be 5100
      refund(100), // 5000 exactly
    ]);
    expect(out).toEqual([
      "hold/irreversible_default/sent",
      "hold/irreversible_default/not sent",
      "hold/irreversible_default/not sent",
      "deny/rule/not sent",
      "hold/irreversible_default/sent",
      "deny/budget/not sent",
      "allow/rule/sent",
    ]);
  });

  test("a negative amount is bad_arguments and does not buy back budget", () => {
    const out = play(p, "bot", [refund(400), refund(-400), refund(300)], { "refunds-per-day": 4500 });
    expect(out).toEqual(["allow/rule/sent", "deny/bad_arguments/not sent", "deny/budget/not sent"]);
  });

  test("starting usage is for per: day budgets only; a per: run budget starts at zero", () => {
    const q = policy({
      agents: { bot: { tools: ["pay"] } },
      tools: { pay: { effect: "write" } },
      budgets: [{ name: "run-b", tool: "pay", field: "amount", max: 100, per: "run" }, { name: "day-b", tool: "pay", field: "amount", max: 100, per: "day" }],
    });
    const steps = simulate(q, "bot", [{ tool: "pay", args: { amount: 60 } }, { tool: "pay", args: { amount: 30 } }], { "run-b": 90, "day-b": 20 });
    expect(steps[0]!.verdict.decision).toBe("allow");
    expect(steps[1]!.verdict).toMatchObject({ reason: "budget", budget: { name: "day-b", used: 80 } });
    expect(steps[1]!.state.usage).toEqual({ "day-b": 80, "run-b": 60 });
  });
});

describe("approvals", () => {
  const p = shop();

  test("no answer is a timeout: not forwarded", () => {
    expect(play(p, "bot", [refund(900), refund(901, { approval: "timeout" })])).toEqual(["hold/irreversible_default/not sent", "hold/irreversible_default/not sent"]);
  });

  test("an approved edit is forwarded with the edited arguments and counted with them", () => {
    const [step] = simulate(p, "bot", [{ tool: "create_refund", args: { amount: 900, order_id: "A" }, approval: "approved", edit: { amount: 700 } }]);
    expect(step).toMatchObject({ forwarded: true, args: { amount: 700, order_id: "A" } });
    expect(step!.state.usage["refunds-per-day"]).toBe(700);
  });

  test.each([
    ["a deny rule", { amount: 25000 }, "rule"],
    ["the budget", { amount: 5001 }, "budget"],
    ["bad arguments", { amount: "700" }, "bad_arguments"],
    ["a removed field", { amount: null }, "bad_arguments"],
  ])("an edit that runs into %s is refused and nothing is forwarded", (_name, edit, reason) => {
    const [step] = simulate(p, "bot", [{ tool: "create_refund", args: { amount: 900 }, approval: "approved", edit }]);
    expect(step).toMatchObject({ forwarded: false, verdict: { decision: "hold" }, refused: { decision: "deny", reason } });
    expect(step!.state.usage["refunds-per-day"]).toBe(0);
  });

  test("an edit is not sent through the hold checks again: a person already decided", () => {
    const [step] = simulate(p, "bot", [{ tool: "create_refund", args: { amount: 900 }, approval: "approved", edit: { amount: 1200 } }]);
    expect(step!.forwarded).toBe(true);
  });

  test("applyEdit is a JSON merge patch", () => {
    expect(applyEdit({ a: 1, b: { c: 2, d: 3 }, e: [1] }, { a: 2, b: { c: null, x: 1 }, e: [2, 3], f: "new" })).toEqual({ a: 2, b: { d: 3, x: 1 }, e: [2, 3], f: "new" });
  });
});

describe("shadow mode", () => {
  const calls = [order("a"), refund(99999), refund(900), { tool: "nope", args: {} }, refund("x"), order("b"), order("c")];

  test("every decision is worked out as in enforce mode, and every call is forwarded", () => {
    const p = shop({ mode: "shadow", limits: { max_steps: 6 }, budgets: [] });
    expect(play(p, "bot", calls)).toEqual([
      "allow/effect_default/sent",
      "deny/rule/sent",
      "hold/irreversible_default/sent",
      "deny/unknown_tool/sent",
      "deny/bad_arguments/sent",
      "allow/effect_default/sent",
      "deny/step_cap/sent",
    ]);
    expect(play(p, "stranger", [order("a")])).toEqual(["deny/unknown_agent/sent"]);
  });

  test("the same calls in enforce mode get the same verdicts, and only the allowed ones go out", () => {
    const enforce = simulate(shop({ limits: { max_steps: 6 }, budgets: [] }), "bot", calls);
    const shadow = simulate(shop({ mode: "shadow", limits: { max_steps: 6 }, budgets: [] }), "bot", calls);
    expect(enforce.map((s) => s.verdict)).toEqual(shadow.map((s) => s.verdict));
    expect(enforce.map((s) => s.forwarded)).toEqual([true, false, false, false, false, true, false]);
  });

  test("because every call is forwarded, every call counts toward spend and budgets", () => {
    const p = shop({ mode: "shadow", limits: { max_spend: 0.07 } });
    const steps = simulate(p, "bot", [refund(3000), refund(99999), refund(100), refund(50)]);
    // the held 3000 and the denied 99999 were both forwarded, so the budget is long gone and spend keeps growing
    expect(steps.map((s) => s.verdict.reason)).toEqual(["irreversible_default", "rule", "budget", "spend_cap"]);
    expect(steps.every((s) => s.forwarded)).toBe(true);
    expect(steps.at(-1)!.state.usage["refunds-per-day"]).toBe(3000 + 99999 + 100 + 50);
    expect(steps.at(-1)!.state.spend).toBeCloseTo(0.08);
  });

  test("a forwarded call whose budget field is not a number adds nothing to the budget", () => {
    const steps = simulate(shop({ mode: "shadow" }), "bot", [refund("lots"), refund(-5), refund(100)]);
    expect(steps.map((s) => s.verdict.reason)).toEqual(["bad_arguments", "bad_arguments", "rule"]);
    expect(steps.at(-1)!.state.usage["refunds-per-day"]).toBe(100);
  });
});
