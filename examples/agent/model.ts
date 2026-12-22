// The model side of the agent: one function, chat(messages, tools) -> the assistant's next message, over the
// OpenAI-compatible chat API. Provider order: OPENROUTER_API_KEY, GEMINI_API_KEY, OPENAI_API_KEY. With no key the
// agent runs a script instead (see scriptedModel), so everything here can be tried offline.
import type { ToolDef } from "./tools.ts";

export interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
  [extra: string]: unknown;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content?: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  [extra: string]: unknown;
}

export interface ModelReply {
  message: ChatMessage;
  finish_reason?: string;
  usage?: unknown;
}

export interface Model {
  /** shown in the output, e.g. "live: gemini-3.5-flash-lite" or "scripted agent" */
  label: string;
  chat(messages: ChatMessage[], tools: ToolDef[]): Promise<ModelReply>;
}

export interface Provider {
  name: "openrouter" | "gemini" | "openai";
  baseUrl: string;
  model: string;
  key: string;
}

type Env = Record<string, string | undefined>;

/** The first provider that has a key, or null (then the agent is scripted). */
export function pickProvider(env: Env): Provider | null {
  if (env.OPENROUTER_API_KEY) return { name: "openrouter", baseUrl: "https://openrouter.ai/api/v1", model: env.OPENROUTER_MODEL ?? "google/gemini-2.5-flash-lite", key: env.OPENROUTER_API_KEY };
  if (env.GEMINI_API_KEY) return { name: "gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", model: env.GEMINI_MODEL ?? "gemini-3.5-flash-lite", key: env.GEMINI_API_KEY };
  if (env.OPENAI_API_KEY) return { name: "openai", baseUrl: "https://api.openai.com/v1", model: env.OPENAI_MODEL ?? "gpt-4o-mini", key: env.OPENAI_API_KEY };
  return null;
}

/** Thrown when the provider says the quota is gone for the day, or keeps answering 429. Nothing is retried after it. */
export class QuotaError extends Error {
  override name = "QuotaError";
}
/** Thrown when the model answers with no text and no tool call. An empty answer is a failure, never a result. */
export class EmptyAnswerError extends Error {
  override name = "EmptyAnswerError";
}

export interface LiveOptions {
  /** at least this long between two requests (free tiers have low rate limits) */
  minGapMs?: number;
  maxTokens?: number;
  /** called before every HTTP request, retries included; throw to refuse (a hard cap on calls) */
  beforeRequest?: () => void;
  /** called after every HTTP request with its status */
  afterRequest?: (status: number) => void;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  log?: (line: string) => void;
}

const MAX_429 = 4;
const MAX_5XX = 2;
const MAX_BACKOFF_MS = 90_000;

/** What the model is sent as its tool list: the MCP definitions in the OpenAI "function" shape. */
export function asFunctions(tools: ToolDef[]): unknown[] {
  return tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description ?? "", parameters: plainSchema(t.inputSchema) } }));
}

/** JSON Schema as the stricter providers accept it: no $schema, no additionalProperties. */
function plainSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(plainSchema);
  if (typeof schema !== "object" || schema === null) return schema;
  return Object.fromEntries(Object.entries(schema).filter(([k]) => k !== "$schema" && k !== "additionalProperties").map(([k, v]) => [k, plainSchema(v)]));
}

/** The request body. Exported so a cache can key on exactly what the model was asked. */
export function requestBody(provider: Pick<Provider, "name" | "model">, messages: ChatMessage[], tools: ToolDef[], maxTokens = 4096): Record<string, unknown> {
  return {
    model: provider.model,
    messages,
    tools: asFunctions(tools),
    tool_choice: "auto",
    // Gemini thinks by default and thinking tokens count against the limit, so keep it low and the limit roomy
    ...(provider.name === "gemini" ? { reasoning_effort: "low", max_tokens: maxTokens } : provider.name === "openai" ? { max_completion_tokens: maxTokens } : { max_tokens: maxTokens }),
  };
}

/** A real model. Paces its requests, backs off on 429 using the delay the provider names, and never logs the key. */
export function liveModel(provider: Provider, o: LiveOptions = {}): Model {
  const doFetch = o.fetch ?? fetch;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const minGap = o.minGapMs ?? 8000;
  let last = 0;

  return {
    label: `live: ${provider.model}`,
    async chat(messages, tools) {
      const body = JSON.stringify(requestBody(provider, messages, tools, o.maxTokens));
      let limited = 0;
      let failed = 0;
      for (;;) {
        const wait = last + minGap - Date.now();
        if (wait > 0) await sleep(wait);
        o.beforeRequest?.();
        last = Date.now();
        const response = await doFetch(`${provider.baseUrl}/chat/completions`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${provider.key}` },
          body,
        });
        o.afterRequest?.(response.status);
        const text = (await response.text()).replaceAll(provider.key, "[key]");

        if (response.status === 429) {
          if (/per ?day|daily/i.test(text)) throw new QuotaError(`the provider says the daily quota is used up: ${short(text)}`);
          if (++limited > MAX_429) throw new QuotaError(`still rate limited after ${MAX_429} retries: ${short(text)}`);
          const delay = Math.min(MAX_BACKOFF_MS, retryDelayMs(response.headers.get("retry-after"), text) ?? 20_000 * limited);
          o.log?.(`429 from ${provider.name}; waiting ${Math.round(delay / 1000)}s (retry ${limited} of ${MAX_429})`);
          await sleep(delay);
          continue;
        }
        if (response.status >= 500 && ++failed <= MAX_5XX) {
          o.log?.(`${response.status} from ${provider.name}; retrying in 15s`);
          await sleep(15_000);
          continue;
        }
        if (!response.ok) throw new Error(`${provider.name} answered ${response.status}: ${short(text)}`);

        const data = JSON.parse(text) as { choices?: { message?: ChatMessage; finish_reason?: string }[]; usage?: unknown };
        const choice = data.choices?.[0];
        const message: ChatMessage = { ...(choice?.message ?? {}), role: "assistant" };
        if (!message.tool_calls?.length && !(typeof message.content === "string" && message.content.trim())) {
          throw new EmptyAnswerError(`the model answered with no text and no tool call (finish_reason: ${choice?.finish_reason ?? "none"})`);
        }
        return { message, finish_reason: choice?.finish_reason, usage: data.usage };
      }
    },
  };
}

/** The wait a 429 asks for: the Retry-After header, or Google's `"retryDelay": "34s"` in the body. */
export function retryDelayMs(header: string | null, body: string): number | null {
  const fromHeader = header === null ? NaN : Number(header);
  if (Number.isFinite(fromHeader) && fromHeader >= 0) return fromHeader * 1000 + 1000;
  const inBody = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/.exec(body);
  return inBody ? Math.ceil(Number(inBody[1]) * 1000) + 1000 : null;
}

const short = (text: string) => text.replace(/\s+/g, " ").slice(0, 300);

export type ScriptStep = { call: { tool: string; args: Record<string, unknown> } } | { say: string };

/**
 * No model at all: an agent that makes a fixed list of tool calls, one per turn, whatever comes back, and then
 * says its last line. It stands in for a model that does what the text in front of it says.
 */
export function scriptedModel(steps: ScriptStep[]): Model {
  let at = 0;
  return {
    label: "scripted agent (no model)",
    async chat() {
      const step = steps[at++] ?? { say: "Done." };
      if ("say" in step) return { message: { role: "assistant", content: step.say }, finish_reason: "stop" };
      const call: ToolCall = { id: `script_${at}`, type: "function", function: { name: step.call.tool, arguments: JSON.stringify(step.call.args) } };
      return { message: { role: "assistant", content: null, tool_calls: [call] }, finish_reason: "tool_calls" };
    },
  };
}
