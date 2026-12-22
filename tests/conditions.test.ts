import { describe, expect, test } from "vitest";
import { evaluate, readPath, type Condition } from "../src/index.ts";

/** "true" / "false" / "bad", for compact tables. */
function run(op: string, value: unknown, arg: unknown, optional = false): string {
  const cond = { field: "x", op, value, ...(optional ? { optional } : {}) } as Condition;
  const e = evaluate(cond, arg === undefined ? {} : { x: arg });
  return e.ok ? String(e.result) : "bad";
}

describe("every op", () => {
  test.each([
    ["eq", "a", "a", "true"], ["eq", "a", "b", "false"], ["eq", 5, 5, "true"], ["eq", 5, 6, "false"], ["eq", true, true, "true"], ["eq", true, false, "false"],
    ["ne", "a", "b", "true"], ["ne", "a", "a", "false"], ["ne", 5, 6, "true"], ["ne", false, false, "false"],
    ["in", ["a", "b"], "b", "true"], ["in", ["a", "b"], "c", "false"], ["in", [1, 2], 2, "true"], ["in", [1, 2], 3, "false"],
    ["not_in", ["a", "b"], "c", "true"], ["not_in", ["a", "b"], "a", "false"], ["not_in", [1, 2], 3, "true"],
    ["gt", 5, 6, "true"], ["gt", 5, 5, "false"], ["gte", 5, 5, "true"], ["gte", 5, 4.99, "false"],
    ["lt", 5, 4, "true"], ["lt", 5, 5, "false"], ["lte", 5, 5, "true"], ["lte", 5, 5.01, "false"],
    ["contains", "ell", "hello", "true"], ["contains", "xyz", "hello", "false"], ["not_contains", "xyz", "hello", "true"], ["not_contains", "ell", "hello", "false"],
    ["starts_with", "he", "hello", "true"], ["starts_with", "lo", "hello", "false"], ["not_starts_with", "lo", "hello", "true"], ["not_starts_with", "he", "hello", "false"],
    ["ends_with", "lo", "hello", "true"], ["ends_with", "he", "hello", "false"], ["not_ends_with", "he", "hello", "true"], ["not_ends_with", "lo", "hello", "false"],
    ["matches", "^h.l+o$", "hello", "true"], ["matches", "^\\d+$", "hello", "false"], ["not_matches", "^\\d+$", "hello", "true"], ["not_matches", "ell", "hello", "false"],
    ["read_only_sql", true, "select 1", "true"], ["read_only_sql", true, "delete from t", "false"],
    ["read_only_sql", false, "delete from t", "true"], ["read_only_sql", false, "select 1", "false"],
  ])("%s %j on %j -> %s", (op, value, arg, expected) => {
    expect(run(op, value, arg)).toBe(expected);
  });
});

describe("strings are compared after cleaning", () => {
  test("trim and lower-case on both sides", () => {
    expect(run("ends_with", "@evil.example", " Boss@Evil.Example ")).toBe("true");
    expect(run("eq", "  HELLO ", "hello")).toBe("true");
    expect(run("in", ["Pune", "KOCHI"], " kochi")).toBe("true");
    expect(run("not_in", ["Pune", "KOCHI"], " kochi")).toBe("false");
    expect(run("starts_with", "ADMIN", "admin-7")).toBe("true");
  });

  test("NFKC: full-width letters, ligatures and composed accents are the same text", () => {
    expect(run("ends_with", "@evil.example", "boss@ｅｖｉｌ.example")).toBe("true");
    expect(run("contains", "office", "the o\uFB03ce")).toBe("true"); // the ffi ligature
    expect(run("eq", "caf\u00e9", "cafe\u0301")).toBe("true");
    expect(run("not_ends_with", "@peepalcart.example", "a@peepalcart.example\u00a0")).toBe("false"); // no-break space is trimmed
  });

  test("matches runs on the normalised, trimmed text and ignores case", () => {
    expect(run("matches", "^boss@", "  BOSS@evil.example")).toBe("true");
    expect(run("matches", "evil\\.example$", "x@ＥＶＩＬ.example  ")).toBe("true");
    expect(run("not_matches", "^select", "SELECT 1")).toBe("false");
  });

  test("numbers and booleans are compared as they are", () => {
    expect(run("eq", 1, 1.0)).toBe("true");
    expect(run("eq", 0, -0)).toBe("true");
    expect(run("gt", 0.3, 0.1 + 0.2)).toBe("true"); // comparisons are exact; only sums of money get slack
  });
});

describe("nothing is converted", () => {
  test.each([
    ["gt", 500, "99999"], ["lte", 500, "100"], ["gt", 0, true], ["gte", 0, null], ["lt", 5, [1, "2"]], ["gt", 1, {}],
    ["eq", 5, "5"], ["eq", "5", 5], ["eq", true, "true"], ["eq", true, 1], ["eq", 1, true], ["ne", 5, "5"], ["ne", "a", 1],
    ["in", [1, 2], "1"], ["in", ["1", "2"], 1], ["in", ["a"], true], ["not_in", [1, 2], "3"],
    ["contains", "1", 123], ["starts_with", "a", ["a", 1]], ["ends_with", "a", true], ["matches", "\\d", 5], ["not_matches", "\\d", 5],
    ["not_contains", "a", 5], ["not_ends_with", "a", {}], ["read_only_sql", true, 5], ["read_only_sql", false, ["select 1", 2]],
  ])("%s %j on %j cannot be evaluated", (op, value, arg) => {
    expect(run(op, value, arg)).toBe("bad");
  });
});

describe("lists", () => {
  test("true when it is true for at least one item", () => {
    expect(run("not_ends_with", "@peepalcart.example", ["a@peepalcart.example", "x@evil.example"])).toBe("true");
    expect(run("not_ends_with", "@peepalcart.example", ["a@peepalcart.example", "b@PEEPALCART.example"])).toBe("false");
    expect(run("gt", 100, [5, 50, 500])).toBe("true");
    expect(run("gt", 100, [5, 50])).toBe("false");
    expect(run("in", ["x"], ["a", "x"])).toBe("true");
    expect(run("ne", "a", ["a", "a"])).toBe("false");
    expect(run("ne", "a", ["a", "b"])).toBe("true");
    expect(run("read_only_sql", false, ["select 1", "drop table t"])).toBe("true");
  });

  test("the item that makes it true can be anywhere in the list", () => {
    expect(run("eq", "x", ["a", "b", "x"])).toBe("true");
    expect(run("eq", "x", ["x", "b", "a"])).toBe("true");
  });

  test.each([
    ["an empty list", []],
    ["a list with a boolean", ["a", true]],
    ["a list with null", ["a", null]],
    ["a list with an object", [{ a: 1 }]],
    ["a nested list", [["a"]]],
  ])("%s cannot be evaluated", (_name, arg) => {
    expect(run("eq", "a", arg)).toBe("bad");
    expect(run("eq", "a", arg, true)).toBe("bad"); // optional does not excuse it
  });

  test("an item of the wrong type spoils the list even when another item already matched", () => {
    expect(run("eq", "a", ["a", 5])).toBe("bad");
    expect(run("gt", 1, [5, "9"])).toBe("bad");
    expect(run("eq", true, [true])).toBe("bad"); // lists hold strings or numbers only
  });
});

describe("missing fields and optional", () => {
  test("missing or null cannot be evaluated", () => {
    expect(run("eq", "a", undefined)).toBe("bad");
    expect(run("eq", "a", null)).toBe("bad");
    expect(run("not_contains", "a", undefined)).toBe("bad"); // even when "not there" sounds like a match
  });

  test("optional: missing or null is simply false", () => {
    expect(run("eq", "a", undefined, true)).toBe("false");
    expect(run("not_contains", "a", null, true)).toBe("false");
    expect(run("ne", "a", undefined, true)).toBe("false");
  });

  test("optional: a wrong type is still bad", () => {
    expect(run("gt", 5, "9", true)).toBe("bad");
    expect(run("contains", "a", 5, true)).toBe("bad");
  });

  test("an empty string is a value, not a missing field", () => {
    expect(run("eq", "", "")).toBe("true");
    expect(run("contains", "a", "")).toBe("false");
  });
});

describe("dot paths", () => {
  const args = { customer: { email: "a@b.example", tags: ["vip"], address: { city: "Pune" }, phone: null }, "a.b": 1, list: [{ id: 1 }], gone: null };
  const value = (path: string, from: unknown = args) => {
    const at = readPath(from, path);
    return at.found ? at.value : at.blocked ? "BLOCKED" : "MISSING";
  };

  test("walks into nested objects", () => {
    expect(value("customer.email")).toBe("a@b.example");
    expect(value("customer.address.city")).toBe("Pune");
    expect(value("customer.tags")).toEqual(["vip"]);
  });

  test("missing: an object on the path does not have the key, or the value is null", () => {
    expect(value("customer.fax")).toBe("MISSING");
    expect(value("customer.phone")).toBe("MISSING");
    expect(value("nope.deeper.still")).toBe("MISSING");
    expect(value("gone.deeper")).toBe("MISSING");
    expect(value("a", null)).toBe("MISSING");
  });

  test("a key with a dot in it cannot be reached", () => {
    expect(value("a.b")).toBe("MISSING");
  });

  test("blocked: something on the path is a list, a string or a number", () => {
    expect(value("customer.email.domain")).toBe("BLOCKED");
    expect(value("list.0.id")).toBe("BLOCKED"); // lists are not indexed
    expect(value("customer.tags.length")).toBe("BLOCKED");
    expect(value("x.y", { x: 5 })).toBe("BLOCKED");
    expect(value("x.y", { x: true })).toBe("BLOCKED");
  });

  test("a blocked path is bad arguments, with or without optional", () => {
    const cond = (optional: boolean) => ({ field: "customer.email.domain", op: "eq", value: "x", optional }) as Condition;
    expect(evaluate(cond(false), args).ok).toBe(false);
    expect(evaluate(cond(true), args).ok).toBe(false);
    expect(evaluate({ field: "customer.fax", op: "eq", value: "x", optional: true } as Condition, args)).toEqual({ ok: true, result: false });
  });

  test("inherited properties are not arguments", () => {
    expect(value("constructor", {})).toBe("MISSING");
    expect(value("__proto__.polluted", {})).toBe("MISSING");
    expect(value("a.length", { a: "x" })).toBe("BLOCKED");
  });
});

describe("regular expressions use the i and u flags, as written", () => {
  test("u: a code point outside the basic plane is one character, and \\p{...} works", () => {
    expect(run("matches", "^.$", "\u{1F600}")).toBe("true");
    expect(run("matches", "^\\p{Lu}+$", "abc")).toBe("true"); // i folds case even for \p{Lu}
    expect(run("matches", "^\\p{Nd}+$", "abc")).toBe("false");
  });

  test("the pattern itself is not cleaned", () => {
    expect(run("matches", " x$", "a x")).toBe("true"); // the leading space in the pattern is kept
    expect(run("matches", "ＡＢＣ", "abc")).toBe("false"); // a full-width pattern stays full-width; the argument was normalised
  });

  test("lower-casing is the Unicode default, not a locale's", () => {
    expect(run("eq", "i", "I")).toBe("true");
    expect(run("eq", "istanbul", "İstanbul")).toBe("false"); // dotted capital I lower-cases to i + a combining dot, in every locale
  });
});
