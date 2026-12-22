import { expect, test } from "vitest";
import { makeRedactor } from "../src/index.ts";

const redact = makeRedactor([
  { name: "card", pattern: "\\b\\d{4}[ -]?\\d{4}[ -]?\\d{4}[ -]?\\d{4}\\b" },
  { name: "phone", pattern: "\\+91[ -]?\\d{5}[ -]?\\d{5}\\b" },
]);

test("replaces every match in a string, with the name of the pattern", () => {
  expect(redact("card 4111 1111 1111 1111 and 5500-0000-0000-0004, call +91 98200 11223")).toBe("card [redacted:card] and [redacted:card], call [redacted:phone]");
});

test("walks objects and lists, and leaves everything else alone", () => {
  const input = { order: "PC-1", pay: { card: "4111111111111111", tries: 2, ok: true, none: null }, phones: ["+91-98200-11223", "n/a"] };
  expect(redact(input)).toEqual({ order: "PC-1", pay: { card: "[redacted:card]", tries: 2, ok: true, none: null }, phones: ["[redacted:phone]", "n/a"] });
  expect(input.pay.card).toBe("4111111111111111"); // the original is not touched: it is what gets forwarded
});

test("a number that reads like a match is redacted too", () => {
  expect(redact({ card: 4111111111111111, amount: 4111 })).toEqual({ card: "[redacted:card]", amount: 4111 });
});

test("an MCP tool result: JSON inside a text block", () => {
  const result = { content: [{ type: "text", text: '{"paid_with_card":"4000 0566 5566 5556","total":980}' }], isError: false };
  expect(redact(result)).toEqual({ content: [{ type: "text", text: '{"paid_with_card":"[redacted:card]","total":980}' }], isError: false });
});

test("the same redactor gives the same answer every time (no leftover regex state)", () => {
  expect([1, 2, 3].map(() => redact("4111 1111 1111 1111"))).toEqual(["[redacted:card]", "[redacted:card]", "[redacted:card]"]);
});

test("no rules: values come back as they are", () => {
  const value = { card: "4111 1111 1111 1111" };
  expect(makeRedactor([])(value)).toBe(value);
});
