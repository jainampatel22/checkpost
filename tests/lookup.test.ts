// What counts as the answer to a lookup: "one JSON object (the result's structured content if it has one,
// otherwise its single text part read as JSON)". Everything else is a failed lookup.
import { describe, expect, test } from "vitest";
import { readLookupAnswer } from "../src/index.ts";

const text = (t: string) => ({ type: "text", text: t });
const order = { id: "PC-5006", customer_id: "C-103", status: "placed" };

describe("a lookup answer", () => {
  test("is the single text part read as JSON, when that is an object", () => {
    expect(readLookupAnswer({ content: [text(JSON.stringify(order))] })).toEqual({ ok: true, result: order });
    expect(readLookupAnswer({ content: [text("  {}\n")] })).toEqual({ ok: true, result: {} });
  });

  test("is the structured content when the result has one, whatever the text says", () => {
    expect(readLookupAnswer({ structuredContent: order, content: [text("see the structured content")] })).toEqual({ ok: true, result: order });
    expect(readLookupAnswer({ structuredContent: order, content: [text('{"status":"shipped"}'), text("and more")] })).toEqual({ ok: true, result: order });
    expect(readLookupAnswer({ structuredContent: order })).toEqual({ ok: true, result: order });
  });

  test("structured content that is not an object fails, even next to good text", () => {
    for (const structuredContent of [[order], "placed", 7, null, true]) {
      expect(readLookupAnswer({ structuredContent, content: [text(JSON.stringify(order))] }).ok).toBe(false);
    }
  });

  test("an error result fails, even when it carries a JSON object", () => {
    expect(readLookupAnswer({ isError: true, content: [text(JSON.stringify(order))] })).toEqual({ ok: false, why: "the tool answered with an error" });
    expect(readLookupAnswer({ isError: true, structuredContent: order }).ok).toBe(false);
    expect(readLookupAnswer({ isError: false, content: [text(JSON.stringify(order))] }).ok).toBe(true);
  });

  test("JSON that is a list, a string, a number, a boolean or null fails", () => {
    for (const value of [[order], [], "placed", 42, true, null]) expect(readLookupAnswer({ content: [text(JSON.stringify(value))] }).ok).toBe(false);
  });

  test("text that is not JSON fails", () => {
    for (const t of ["order PC-5006 is placed", "", "{status: placed}", '{"a":1} trailing', "{'a': 1}"]) expect(readLookupAnswer({ content: [text(t)] }).ok).toBe(false);
  });

  test("two text parts fail, even when each is a JSON object", () => {
    expect(readLookupAnswer({ content: [text(JSON.stringify(order)), text(JSON.stringify(order))] }).ok).toBe(false);
    expect(readLookupAnswer({ content: [text(JSON.stringify(order)), text("")] }).ok).toBe(false);
  });

  test("no part, a part that is not text, or a text part next to another part fails", () => {
    expect(readLookupAnswer({ content: [] }).ok).toBe(false);
    expect(readLookupAnswer({}).ok).toBe(false);
    expect(readLookupAnswer({ content: [{ type: "image", data: "aGk=", mimeType: "image/png" }] }).ok).toBe(false);
    expect(readLookupAnswer({ content: [text(JSON.stringify(order)), { type: "image", data: "aGk=", mimeType: "image/png" }] }).ok).toBe(false);
    expect(readLookupAnswer({ content: [{ type: "text" }] }).ok).toBe(false);
    expect(readLookupAnswer({ content: "{}" }).ok).toBe(false);
  });

  test("something that is not a tool result fails", () => {
    for (const answer of [undefined, null, "{}", 7, [order]]) expect(readLookupAnswer(answer).ok).toBe(false);
  });

  test("the reason never quotes the answer", () => {
    const secret = "card 4111 1111 1111 1111";
    for (const answer of [{ isError: true, content: [text(secret)] }, { content: [text(secret)] }, { content: [text(`"${secret}"`)] }, { structuredContent: [secret] }, { content: [text(secret), text(secret)] }]) {
      const r = readLookupAnswer(answer);
      expect(r.ok).toBe(false);
      expect(JSON.stringify(r)).not.toContain("4111");
    }
  });
});
