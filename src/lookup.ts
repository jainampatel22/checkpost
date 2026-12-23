// Reading the answer to a lookup. A lookup is a call to a read tool that the gateway makes itself, to learn a
// fact before it decides. The answer counts only when it is one JSON object. Pure: no I/O here.
import type { LookupOutcome } from "./engine.ts";

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * The fact inside an MCP tool result: its structured content if it has one, otherwise its single text part read
 * as JSON. Anything else is a failed lookup: an error result, no content, two parts, a part that is not text,
 * text that is not JSON, or JSON that is a list, a string, a number or null.
 * The reasons are fixed sentences. They never quote the answer, because the agent may be shown the reason.
 */
export function readLookupAnswer(answer: unknown): LookupOutcome {
  if (!isObject(answer)) return { ok: false, why: "the tool did not answer with a result" };
  if (answer.isError === true) return { ok: false, why: "the tool answered with an error" };
  if (answer.structuredContent !== undefined) {
    return isObject(answer.structuredContent) ? { ok: true, result: answer.structuredContent } : { ok: false, why: "the answer is not one JSON object" };
  }
  const parts = answer.content;
  if (!Array.isArray(parts) || parts.length !== 1) return { ok: false, why: "the answer is not one JSON object: it does not have exactly one text part" };
  const part = parts[0] as unknown;
  if (!isObject(part) || part.type !== "text" || typeof part.text !== "string") return { ok: false, why: "the answer is not one JSON object: its one part is not text" };
  let value: unknown;
  try {
    value = JSON.parse(part.text);
  } catch {
    return { ok: false, why: "the answer is not one JSON object: its text is not JSON" };
  }
  return isObject(value) ? { ok: true, result: value } : { ok: false, why: "the answer is not one JSON object" };
}
