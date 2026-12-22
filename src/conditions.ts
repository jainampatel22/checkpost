// Conditions: `{ field, op, value }` checked against the arguments of a call. See the table in docs/POLICY.md.
// Nothing is converted: "99999" is a string, true is not 1. A condition that cannot be evaluated is reported as
// such, and the engine turns that into a deny.
import { bug } from "./bugs.ts";
import { MATCH_FLAGS, type Condition } from "./policy.ts";
import { isReadOnlySql } from "./sql.ts";

export type Evaluation = { ok: true; result: boolean } | { ok: false; problem: string };

/** NFKC, trim, lower-case. Both sides of every string comparison go through this. */
export function clean(text: string): string {
  if (bug("no_normalise")) return text;
  return text.normalize("NFKC").trim().toLowerCase();
}

export type Found = { found: true; value: unknown } | { found: false; blocked: boolean };

/**
 * Follow a dot path through objects. Not found when an object on the path lacks the key or the value is null.
 * `blocked` when something on the path is not an object (a list, a string, a number): there is nothing to look in.
 */
export function readPath(args: unknown, path: string): Found {
  let at: unknown = args;
  for (const key of path.split(".")) {
    if (at === undefined || at === null) return { found: false, blocked: false };
    if (typeof at !== "object" || Array.isArray(at)) return { found: false, blocked: true };
    at = Object.hasOwn(at, key) ? (at as Record<string, unknown>)[key] : undefined;
  }
  return at === undefined || at === null ? { found: false, blocked: false } : { found: true, value: at };
}

export function evaluate(cond: Condition, args: unknown): Evaluation {
  const at = readPath(args, cond.field);
  if (!at.found) {
    if (at.blocked) return bad(cond, "cannot be reached: something on its path is not an object");
    if (cond.optional || bug("missing_is_false")) return { ok: true, result: false };
    return bad(cond, "is missing");
  }
  let arg = at.value;
  if (Array.isArray(arg)) {
    if (arg.length === 0) return bad(cond, "is an empty list");
    if (!arg.every((v) => typeof v === "string" || typeof v === "number")) return bad(cond, "is a list that holds something other than strings or numbers");
    if (bug("list_first_only")) arg = [arg[0]];
  }
  // a list is true when at least one item is true, but every item must be of the right type
  let result = false;
  for (const item of Array.isArray(arg) ? arg : [arg]) {
    const one = test(cond, coerced(item));
    if (one === null) return bad(cond, `has the wrong type for "${cond.op}"`);
    result ||= one;
  }
  return { ok: true, result };
}

function bad(cond: Condition, what: string): Evaluation {
  return { ok: false, problem: `argument "${cond.field}" ${what}` };
}

function coerced(item: unknown): unknown {
  if (bug("coerce_numbers") && typeof item === "string" && item.trim() !== "" && Number.isFinite(Number(item))) return Number(item);
  return item;
}

/** One item against one condition. null means the item has the wrong type for the op. */
function test(cond: Condition, item: unknown): boolean | null {
  const { op, value } = cond;
  switch (op) {
    case "eq":
    case "ne": {
      if (!sameScalarType(item, value)) return null;
      const equal = typeof item === "string" ? clean(item) === clean(value as string) : item === value;
      return op === "eq" ? equal : !equal;
    }
    case "in":
    case "not_in": {
      const list = value as (string | number)[];
      if (typeof item === "boolean" || !sameScalarType(item, list[0])) return null;
      const found = typeof item === "string" ? list.some((v) => clean(v as string) === clean(item)) : list.includes(item as number);
      return op === "in" ? found : !found;
    }
    case "gt":
    case "gte":
    case "lt":
    case "lte": {
      if (typeof item !== "number" || !Number.isFinite(item)) return null;
      const limit = value as number;
      return op === "gt" ? item > limit : op === "gte" ? item >= limit : op === "lt" ? item < limit : item <= limit;
    }
    case "read_only_sql":
      return typeof item === "string" ? isReadOnlySql(item) === value : null;
    default:
      return typeof item === "string" ? testString(op, item, value as string) : null;
  }
}

function sameScalarType(item: unknown, value: unknown): boolean {
  if (typeof item === "number" && !Number.isFinite(item)) return false;
  return (typeof item === "string" || typeof item === "number" || typeof item === "boolean") && typeof item === typeof value;
}

function testString(op: string, item: string, value: string): boolean {
  const negate = op.startsWith("not_");
  const base = negate ? op.slice(4) : op;
  let hit: boolean;
  if (base === "matches") {
    // on the normalised, trimmed text; the i flag does the case folding
    const text = bug("no_normalise") ? item : item.normalize("NFKC").trim();
    hit = new RegExp(value, bug("no_normalise") ? "u" : MATCH_FLAGS).test(text);
  } else {
    const a = clean(item);
    const b = clean(value);
    hit = base === "contains" ? a.includes(b) : base === "starts_with" ? a.startsWith(b) : a.endsWith(b);
  }
  return negate ? !hit : hit;
}
