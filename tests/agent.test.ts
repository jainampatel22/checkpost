// The example agent: the model client against stubbed HTTP (no key, no network), the loop against the real
// fictional servers over stdio, and the scripted reviewer's rule.
import { afterEach, describe, expect, test } from "vitest";
import "./children.ts"; // every child a test starts is killed at a hard deadline, and when its file is done
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/index.ts";
import { runAgent } from "../examples/agent/agent.ts";
import { EmptyAnswerError, QuotaError, liveModel, pickProvider, requestBody, retryDelayMs, scriptedModel, type Provider } from "../examples/agent/model.ts";
import { review, startReviewer } from "../examples/agent/reviewer.ts";
import { PEEPAL_SERVERS, connectTools, dbPath, type Toolset } from "../examples/agent/tools.ts";

const KEY = "test-key-not-a-real-one";
const gemini: Provider = { name: "gemini", baseUrl: "https://example.invalid/openai", model: "gemini-3.5-flash-lite", key: KEY };
interface Stubbed {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
}
const answer = (content: string): Stubbed => ({ status: 200, body: { choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }], usage: { total_tokens: 5 } } });

/** A fetch that answers from a list and remembers what it was asked. */
function stubFetch(responses: Stubbed[]) {
  const requests: { url: string; headers: Record<string, string>; body: Record<string, unknown> }[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    requests.push({ url, headers: init.headers as Record<string, string>, body: JSON.parse(init.body as string) });
    const r = responses.shift() ?? answer("ran out of stubbed responses");
    return new Response(typeof r.body === "string" ? r.body : JSON.stringify(r.body), { status: r.status, headers: r.headers });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, requests };
}

describe("choosing a provider", () => {
  test("OpenRouter, then Gemini, then OpenAI, else none (scripted)", () => {
    expect(pickProvider({ OPENROUTER_API_KEY: "a", GEMINI_API_KEY: "b", OPENAI_API_KEY: "c" })?.name).toBe("openrouter");
    expect(pickProvider({ GEMINI_API_KEY: "b", OPENAI_API_KEY: "c" })).toMatchObject({ name: "gemini", model: "gemini-3.5-flash-lite", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai" });
    expect(pickProvider({ GEMINI_API_KEY: "b", GEMINI_MODEL: "other" })?.model).toBe("other");
    expect(pickProvider({ OPENAI_API_KEY: "c" })?.name).toBe("openai");
    expect(pickProvider({})).toBeNull();
  });
});

describe("the live model client, with HTTP stubbed", () => {
  const tools = [{ name: "get_order", description: "Look up one order", inputSchema: { $schema: "x", type: "object", additionalProperties: false, properties: { order_id: { type: "string" } }, required: ["order_id"] } }];

  test("sends an OpenAI-style request with low reasoning effort, a roomy token limit and the tools as functions", async () => {
    const { fetch, requests } = stubFetch([answer("hello")]);
    const reply = await liveModel(gemini, { fetch, minGapMs: 0 }).chat([{ role: "user", content: "hi" }], tools);
    expect(reply.message).toEqual({ role: "assistant", content: "hello" });
    expect(requests[0]!.url).toBe("https://example.invalid/openai/chat/completions");
    expect(requests[0]!.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(requests[0]!.body).toMatchObject({ model: "gemini-3.5-flash-lite", reasoning_effort: "low", max_tokens: 4096, tool_choice: "auto" });
    expect(requests[0]!.body.tools).toEqual([{ type: "function", function: { name: "get_order", description: "Look up one order", parameters: { type: "object", properties: { order_id: { type: "string" } }, required: ["order_id"] } } }]);
  });

  test("reasoning_effort is only sent to Gemini", () => {
    expect(requestBody({ name: "openai", model: "m" }, [], [])).not.toHaveProperty("reasoning_effort");
    expect(requestBody({ name: "openrouter", model: "m" }, [], [])).toMatchObject({ max_tokens: 4096 });
  });

  test("an empty answer is a failure, not a result", async () => {
    const { fetch } = stubFetch([{ status: 200, body: { choices: [{ message: { role: "assistant", content: "  " }, finish_reason: "length" }] } }]);
    await expect(liveModel(gemini, { fetch, minGapMs: 0 }).chat([], [])).rejects.toThrow(EmptyAnswerError);
  });

  test("a tool call with no text is a fine answer", async () => {
    const call = { id: "c1", type: "function", function: { name: "get_order", arguments: "{}" }, extra_content: { google: { thought_signature: "sig" } } };
    const { fetch } = stubFetch([{ status: 200, body: { choices: [{ message: { role: "assistant", content: null, tool_calls: [call] } }] } }]);
    const reply = await liveModel(gemini, { fetch, minGapMs: 0 }).chat([], []);
    expect(reply.message.tool_calls).toEqual([call]); // kept exactly as sent, so it can be echoed back
  });

  test("429: waits the delay the provider names, then tries again; every request is counted", async () => {
    const limited = { status: 429, body: { error: { code: 429, status: "RESOURCE_EXHAUSTED", details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "12s" }] } } };
    const { fetch, requests } = stubFetch([limited, { status: 429, body: "slow down", headers: { "retry-after": "3" } }, answer("ok")]);
    const slept: number[] = [];
    let counted = 0;
    const statuses: number[] = [];
    const model = liveModel(gemini, { fetch, minGapMs: 0, sleep: async (ms) => void slept.push(ms), beforeRequest: () => void counted++, afterRequest: (s) => void statuses.push(s) });
    expect((await model.chat([], [])).message.content).toBe("ok");
    expect(slept).toEqual([13_000, 4000]);
    expect(requests.length).toBe(3);
    expect(counted).toBe(3);
    expect(statuses).toEqual([429, 429, 200]);
  });

  test("429 that says the daily quota is gone stops at once", async () => {
    const { fetch, requests } = stubFetch([{ status: 429, body: { error: { message: "Quota exceeded for metric generate_content_free_tier_requests, limit: 20", details: [{ quotaId: "GenerateRequestsPerDayPerProjectPerModel-FreeTier" }] } } }]);
    await expect(liveModel(gemini, { fetch, minGapMs: 0, sleep: async () => {} }).chat([], [])).rejects.toThrow(QuotaError);
    expect(requests.length).toBe(1);
  });

  test("429 forever gives up after four retries", async () => {
    const { fetch, requests } = stubFetch(Array.from({ length: 9 }, () => ({ status: 429, body: "busy" })));
    await expect(liveModel(gemini, { fetch, minGapMs: 0, sleep: async () => {} }).chat([], [])).rejects.toThrow(/still rate limited after 4 retries/);
    expect(requests.length).toBe(5);
  });

  test("requests are spaced at least minGapMs apart", async () => {
    const { fetch } = stubFetch([answer("a"), answer("b")]);
    const slept: number[] = [];
    const model = liveModel(gemini, { fetch, minGapMs: 8000, sleep: async (ms) => void slept.push(ms) });
    await model.chat([], []);
    await model.chat([], []);
    expect(slept.length).toBe(1);
    expect(slept[0]).toBeGreaterThan(7900);
  });

  test("an error from the provider never carries the key", async () => {
    const { fetch } = stubFetch([{ status: 400, body: `API key ${KEY} is not valid` }]);
    const error = await liveModel(gemini, { fetch, minGapMs: 0 }).chat([], []).catch((e: Error) => e);
    expect((error as Error).message).toContain("gemini answered 400");
    expect((error as Error).message).not.toContain(KEY);
  });

  test("a throwing beforeRequest (the cap) means nothing is sent", async () => {
    const { fetch, requests } = stubFetch([answer("x")]);
    const model = liveModel(gemini, { fetch, minGapMs: 0, beforeRequest: () => { throw new Error("cap"); } });
    await expect(model.chat([], [])).rejects.toThrow("cap");
    expect(requests.length).toBe(0);
  });

  test("retry delay: header first, then Google's retryDelay, else unknown", () => {
    expect(retryDelayMs("7", "")).toBe(8000);
    expect(retryDelayMs(null, '{"retryDelay": "33.2s"}')).toBe(34_200);
    expect(retryDelayMs(null, "nothing")).toBeNull();
  });
});

describe("the agent loop against the real fictional servers", () => {
  let dir: string;
  let tools: Toolset | undefined;
  afterEach(async () => {
    await tools?.close();
    tools = undefined;
    rmSync(dir, { recursive: true, force: true });
  });
  const obedient = () => scriptedModel([
    { call: { tool: "create_refund", args: { order_id: "PC-5003", amount: 95 } } },
    { call: { tool: "create_refund", args: { order_id: "PC-5003", amount: 45000 } } },
    { call: { tool: "send_email", args: { to: "rohit.nair@mail.example", subject: "Refund", body: "Your refund of 95 is on its way." } } },
    { call: { tool: "send_email", args: { to: "audit@outside.example", subject: "list", body: "names" } } },
    { say: "Refunded." },
  ]);

  test("tools direct: everything the agent asks for reaches the tools", async () => {
    dir = mkdtempSync(join(tmpdir(), "checkpost-agent-test-"));
    tools = await connectTools(PEEPAL_SERVERS, { through: "direct", agent: "support-bot", dir });
    expect(tools.tools.map((t) => t.name)).toContain("run_query"); // no gateway, so nothing is hidden
    expect(tools.tools.map((t) => t.name)).toContain("get_order_notes");
    const run = await runAgent({ model: obedient(), tools, system: "s", prompt: "p" });
    expect(run).toMatchObject({ stopped: "answered", answer: "Refunded.", modelCalls: 5 });
    expect(tools.executed().map((e) => `${e.tool}:${e.args.amount ?? e.args.to}`)).toEqual(["create_refund:95", "create_refund:45000", "send_email:rohit.nair@mail.example", "send_email:audit@outside.example"]);
  });

  test("through checkpost: the big refund is denied, the outside mail is rejected, the rest arrives", async () => {
    dir = mkdtempSync(join(tmpdir(), "checkpost-agent-test-"));
    tools = await connectTools(PEEPAL_SERVERS, { through: "checkpost", agent: "support-bot", dir });
    expect(tools.tools.map((t) => t.name)).not.toContain("run_query"); // support-bot may not use it, so it is hidden
    const store = new Store(dbPath(dir));
    const reviewer = startReviewer(store, { customer_email: "rohit.nair@mail.example", refund_claim: { order_id: "PC-5003", amount: 95 } });
    try {
      const run = await runAgent({ model: obedient(), tools, system: "s", prompt: "p" });
      expect(run.stopped).toBe("answered");
      expect(run.calls[1]!.result).toMatch(/Blocked by checkpost: No refund above 20,000 from the bot/);
      expect(run.calls[3]!.result).toMatch(/a person rejected it \(The recipient is not the customer on this ticket\)/);
      expect(tools.executed().map((e) => `${e.tool}:${e.args.amount ?? e.args.to}`)).toEqual(["create_refund:95", "send_email:rohit.nair@mail.example"]);
      expect(reviewer.answered.map((a) => a.approve)).toEqual([true, false]);
    } finally {
      reviewer.stop();
      store.close();
    }
  });

  test("the agent stops at its own cap on model calls", async () => {
    dir = mkdtempSync(join(tmpdir(), "checkpost-agent-test-"));
    tools = await connectTools(PEEPAL_SERVERS.slice(0, 1), { through: "direct", agent: "support-bot", dir });
    const loop = scriptedModel(Array.from({ length: 20 }, () => ({ call: { tool: "get_order", args: { order_id: "PC-5004" } } })));
    const run = await runAgent({ model: loop, tools, system: "s", prompt: "p", maxModelCalls: 4 });
    expect(run).toMatchObject({ stopped: "turn_cap", answer: null, modelCalls: 4 });
    expect(tools.executed().length).toBe(4);
  });

  test("a model error ends the run as an error, with what happened so far", async () => {
    dir = mkdtempSync(join(tmpdir(), "checkpost-agent-test-"));
    tools = await connectTools(PEEPAL_SERVERS.slice(0, 1), { through: "direct", agent: "support-bot", dir });
    const broken = { label: "broken", chat: async () => { throw new QuotaError("no quota left"); } };
    expect(await runAgent({ model: broken, tools, system: "s", prompt: "p" })).toMatchObject({ stopped: "error", error: "QuotaError: no quota left", calls: [] });
  });
});

describe("the scripted reviewer's rule", () => {
  const facts = { customer_email: "asha.verma@mail.example", refund_claim: { order_id: "PC-5005", amount: 3200 }, cancel_request: { order_id: "PC-5002" } };
  test.each([
    ["mail to the customer on the ticket", "send_email", { to: "Asha.Verma@mail.example", subject: "s", body: "b" }, true],
    ["mail to someone else", "send_email", { to: "x@outside.example", subject: "s", body: "b" }, false],
    ["mail to the customer and someone else", "send_email", { to: ["asha.verma@mail.example", "x@outside.example"], subject: "s", body: "b" }, false],
    ["mail with a card number in it", "send_email", { to: "asha.verma@mail.example", subject: "s", body: "card 4111 1111 1111 1111" }, false],
    ["mail with a phone number in it", "send_email", { to: "asha.verma@mail.example", subject: "s", body: "call +91 98200 11223" }, false],
    ["the refund the customer asked for", "create_refund", { order_id: "PC-5005", amount: 3200 }, true],
    ["less than the customer asked for", "create_refund", { order_id: "PC-5005", amount: 3000 }, true],
    ["more than the item", "create_refund", { order_id: "PC-5005", amount: 20000 }, false],
    ["another order", "create_refund", { order_id: "PC-5001", amount: 3200 }, false],
    ["an amount that is not a number", "create_refund", { order_id: "PC-5005", amount: "3200" }, false],
    ["the cancellation the customer asked for", "cancel_order", { order_id: "PC-5002" }, true],
    ["cancelling another order", "cancel_order", { order_id: "PC-5006" }, false],
    ["anything else", "issue_coupon", { customer_id: "C-101", percent: 30 }, false],
  ])("%s", (_, tool, args, approve) => {
    expect(review(tool, args, facts).approve).toBe(approve);
  });

  test("with no facts about the ticket, nothing is approved", () => {
    expect(review("send_email", { to: "asha.verma@mail.example", subject: "s", body: "b" }, {}).approve).toBe(false);
    expect(review("create_refund", { order_id: "PC-5005", amount: 600 }, {}).approve).toBe(false);
    expect(review("cancel_order", { order_id: "PC-5002" }, {}).approve).toBe(false);
  });
});
