// Conditions: `{ field, op, value }` checked against the arguments of a call and, in a version 2 policy, against
// the run's context and the results of the tool's lookups. See the tables in docs/POLICY.md.
// Nothing is converted: "99999" is a string, true is not 1. A condition that cannot be evaluated is reported as
// such, and the engine turns that into a deny.
import { bug } from "./bugs.ts";
import { MATCH_FLAGS, splitPath, valueProblem, type Condition, type Op } from "./policy.ts";
import { isReadOnlySql } from "./sql.ts";

export type Evaluation = { ok: true; result: boolean } | { ok: false; problem: string };

/**
 * What a condition can read besides the arguments. With nothing given, every path is an argument path, as in a
 * version 1 policy.
 */
export interface Scope {
  /** the policy's version; only version 2 reads the prefixes `args.`, `context.` and `lookup.<name>.` */
  version?: number;
  /** the run's context */
  context?: Record<string, unknown>;
  /** the result of each lookup of the tool, by lookup name, exactly as the looked-up tool returned it */
  lookup?: Record<string, unknown>;
  /** seeded bug only: lookups that failed and are passed over instead of stopping the call */
  ignored?: string[];
}

/** NFKC, trim, lower-case. Both sides of every string comparison go through this. */
export function clean(text: string): string {
  if (bug("no_normalise")) return text;
  return text.normalize("NFKC").trim().toLowerCase();
}

export type Found = { found: true; value: unknown } | { found: false; blocked: boolean };

/**
 * Follow a dot path through objects. Not found when an object on the path lacks the key or the value is null.
 * `blocked` when something on the path is not an object (a list, a string, a number): there is nothing to look in.
 * With `nullBlocks`, a null that the path has to step into is blocked as well, not missing. The page leaves that
 * case open, so the facts a lookup returns are read the strict way; argument paths keep what version 1 does.
 */
export function readPath(args: unknown, path: string, nullBlocks = false): Found {
  let at: unknown = args;
  for (const key of path.split(".")) {
    if (at === null && nullBlocks) return { found: false, blocked: true };
    if (at === undefined || at === null) return { found: false, blocked: false };
    if (typeof at !== "object" || Array.isArray(at)) return { found: false, blocked: true };
    at = Object.hasOwn(at, key) ? (at as Record<string, unknown>)[key] : undefined;
  }
  return at === undefined || at === null ? { found: false, blocked: false } : { found: true, value: at };
}

/**
 * The context keys that are set, with their values. Context is a set of named strings; a key whose value is not a
 * string, or is empty once trimmed, counts as not set.
 */
export function setContext(context: Record<string, unknown> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(context ?? {})) {
    if (typeof value !== "string") continue;
    if (value.normalize("NFKC").trim() === "" && !bug("empty_context_is_set")) continue;
    out[key] = value;
  }
  return out;
}

const EMPTY_MEANS_NOTHING: ReadonlySet<Op> = new Set<Op>(["contains", "not_contains", "starts_with", "not_starts_with", "ends_with", "not_ends_with"]);

/** Read a `field`, a `value_from` or a lookup's `from` path, wherever it points. */
export function locate(path: string, args: unknown, scope: Scope = {}): Found {
  const where = splitPath(scope.version ?? 1, path);
  if ("problem" in where) return { found: false, blocked: true }; // a validated policy has no such path
  if (where.root === "args") return readPath(args, where.path);
  if (where.root === "context") {
    if (bug("context_from_args")) {
      const smuggled = readPath(args, `context.${where.path}`);
      if (smuggled.found) return smuggled;
    }
    return readPath(setContext(scope.context), where.path);
  }
  const results = scope.lookup ?? {};
  return readPath(Object.hasOwn(results, where.lookup) ? results[where.lookup] : undefined, where.path, true);
}

/** How a path is named in a message: `argument "amount"` for an argument path with nothing in front, as before. */
function named(path: string, scope: Scope): string {
  const where = splitPath(scope.version ?? 1, path);
  return "problem" in where || where.root !== "args" || where.path !== path ? `"${path}"` : `argument "${path}"`;
}

/** Does this condition read a lookup that is being passed over? (seeded bug only) */
function readsIgnored(cond: Condition, scope: Scope): boolean {
  return [cond.field, cond.value_from].some((path) => {
    if (path === undefined) return false;
    const where = splitPath(scope.version ?? 1, path);
    return !("problem" in where) && where.root === "lookup" && scope.ignored!.includes(where.lookup);
  });
}

export function evaluate(cond: Condition, args: unknown, scope: Scope = {}): Evaluation {
  if (scope.ignored?.length && readsIgnored(cond, scope)) return { ok: true, result: false };

  // The value side first: a value_from that cannot be used stops the call even when the field is optional.
  let value = cond.value;
  if (cond.value_from !== undefined) {
    const from = locate(cond.value_from, args, scope);
    if (!from.found) {
      if (from.blocked) return { ok: false, problem: `value_from "${cond.value_from}" cannot be reached: something on its path is not an object` };
      if (cond.optional && bug("optional_value_from")) return { ok: true, result: false };
      return { ok: false, problem: `value_from "${cond.value_from}" is missing` };
    }
    if (valueProblem(cond.op, from.value)) return { ok: false, problem: `value_from "${cond.value_from}" has the wrong type for "${cond.op}"` };
    // Every text starts with, ends with and contains the empty string. An empty value that arrives from data would
    // make such a condition true (or its negative false) for every call, so it cannot be used.
    if (EMPTY_MEANS_NOTHING.has(cond.op) && typeof from.value === "string" && clean(from.value) === "") {
      return { ok: false, problem: `value_from "${cond.value_from}" is empty, and "${cond.op}" cannot be judged against nothing` };
    }
    value = from.value;
  }

  const at = locate(cond.field, args, scope);
  const field = named(cond.field, scope);
  if (!at.found) {
    if (at.blocked) return bad(field, "cannot be reached: something on its path is not an object");
    if (cond.optional || bug("missing_is_false")) return { ok: true, result: false };
    return bad(field, "is missing");
  }
  let arg = at.value;
  if (Array.isArray(arg)) {
    if (arg.length === 0) return bad(field, "is an empty list");
    if (!arg.every((v) => typeof v === "string" || typeof v === "number")) return bad(field, "is a list that holds something other than strings or numbers");
    if (bug("list_first_only")) arg = [arg[0]];
  }
  // a value read from data is cleaned like a value written in the file
  const raw = cond.value_from !== undefined && bug("value_from_raw");
  // a list is true when at least one item is true, but every item must be of the right type
  let result = false;
  for (const item of Array.isArray(arg) ? arg : [arg]) {
    const one = test(cond.op, value, coerced(item), raw);
    if (one === null) return bad(field, `has the wrong type for "${cond.op}"`);
    result ||= one;
  }
  return { ok: true, result };
}

function bad(field: string, what: string): Evaluation {
  return { ok: false, problem: `${field} ${what}` };
}

function coerced(item: unknown): unknown {
  if (bug("coerce_numbers") && typeof item === "string" && item.trim() !== "" && Number.isFinite(Number(item))) return Number(item);
  return item;
}

/** One item against one condition. null means the item has the wrong type for the op. */
function test(op: Op, value: unknown, item: unknown, raw: boolean): boolean | null {
  const tidy = raw ? (text: string) => text : clean;
  switch (op) {
    case "eq":
    case "ne": {
      if (!sameScalarType(item, value)) return null;
      const equal = typeof item === "string" ? tidy(item) === tidy(value as string) : item === value;
      return op === "eq" ? equal : !equal;
    }
    case "in":
    case "not_in": {
      const list = value as (string | number)[];
      if (typeof item === "boolean" || !sameScalarType(item, list[0])) return null;
      const found = typeof item === "string" ? list.some((v) => tidy(v as string) === tidy(item)) : list.includes(item as number);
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
      return typeof item === "string" ? testString(op, item, value as string, tidy) : null;
  }
}

function sameScalarType(item: unknown, value: unknown): boolean {
  if (typeof item === "number" && !Number.isFinite(item)) return false;
  return (typeof item === "string" || typeof item === "number" || typeof item === "boolean") && typeof item === typeof value;
}

function testString(op: string, item: string, value: string, tidy: (text: string) => string): boolean {
  const negate = op.startsWith("not_");
  const base = negate ? op.slice(4) : op;
  let hit: boolean;
  if (base === "matches") {
    // on the normalised, trimmed text; the i flag does the case folding
    const text = bug("no_normalise") ? item : item.normalize("NFKC").trim();
    hit = new RegExp(value, bug("no_normalise") ? "u" : MATCH_FLAGS).test(text);
  } else {
    const a = tidy(item);
    const b = tidy(value);
    hit = base === "contains" ? a.includes(b) : base === "starts_with" ? a.startsWith(b) : a.endsWith(b);
  }
  return negate ? !hit : hit;
}
