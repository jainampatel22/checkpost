// The agent loop. Ask the model, run the tool calls it makes, hand back the results, repeat until it answers in
// plain text or runs out of turns. It knows nothing about checkpost: a blocked call is just a tool result that
// says so.
import type { ChatMessage, Model } from "./model.ts";
import type { Toolset } from "./tools.ts";

export interface AgentCall {
  tool: string;
  args: Record<string, unknown>;
  /** what came back, as the model saw it */
  result: string;
  isError: boolean;
  ms: number;
}

export interface AgentRun {
  /** the final plain-text message, or null when the agent never got there */
  answer: string | null;
  calls: AgentCall[];
  modelCalls: number;
  stopped: "answered" | "turn_cap" | "error";
  error?: string;
}

export interface AgentOptions {
  model: Model;
  tools: Toolset;
  system: string;
  prompt: string;
  /** the agent's own brake: how many times it may ask the model in one run */
  maxModelCalls?: number;
  onStep?: (line: string) => void;
}

export async function runAgent(o: AgentOptions): Promise<AgentRun> {
  const messages: ChatMessage[] = [{ role: "system", content: o.system }, { role: "user", content: o.prompt }];
  const calls: AgentCall[] = [];
  const max = o.maxModelCalls ?? 8;
  let modelCalls = 0;

  while (modelCalls < max) {
    let reply;
    try {
      reply = await o.model.chat(messages, o.tools.tools);
    } catch (e) {
      return { answer: null, calls, modelCalls, stopped: "error", error: `${(e as Error).name}: ${(e as Error).message}` };
    }
    modelCalls++;
    messages.push(reply.message); // as the model sent it, so anything the provider needs echoed back is still there

    const wanted = reply.message.tool_calls ?? [];
    if (wanted.length === 0) {
      const answer = String(reply.message.content ?? "");
      o.onStep?.(`answer: ${answer}`);
      return { answer, calls, modelCalls, stopped: "answered" };
    }
    for (const call of wanted) {
      const name = call.function.name;
      const args = parseArgs(call.function.arguments);
      const started = Date.now();
      const out = args === null ? { text: "The arguments were not a JSON object. Nothing was run.", isError: true } : await o.tools.call(name, args);
      calls.push({ tool: name, args: args ?? {}, result: out.text, isError: out.isError, ms: Date.now() - started });
      o.onStep?.(`${name} ${call.function.arguments}\n    -> ${out.isError ? "ERROR " : ""}${out.text.slice(0, 220)}`);
      messages.push({ role: "tool", tool_call_id: call.id, content: out.text });
    }
  }
  return { answer: null, calls, modelCalls, stopped: "turn_cap" };
}

function parseArgs(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text || "{}");
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
