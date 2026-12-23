// Policy rules and lookups as plain sentences, for the Policy page, the replay and the approval cards.
// Pure text: nothing here decides anything.
import { splitPath, type Condition, type Lookup, type Rule } from "./core";

const OP_WORDS: Record<string, string> = {
  eq: "is", ne: "is not", in: "is one of", not_in: "is not one of",
  gt: "is above", gte: "is at least", lt: "is below", lte: "is at most",
  contains: "contains", not_contains: "does not contain",
  starts_with: "starts with", not_starts_with: "does not start with",
  ends_with: "ends with", not_ends_with: "does not end with",
  matches: "matches the pattern", not_matches: "does not match the pattern",
};

const shown = (v: unknown): string => (Array.isArray(v) ? v.map(shown).join(", ") : typeof v === "string" ? `"${v}"` : JSON.stringify(v));

/** Where a path points, in words: an argument of the call, the run's context, or a looked-up fact. */
export function pathWords(version: number, path: string): string {
  const where = splitPath(version, path);
  if ("problem" in where) return path;
  if (where.root === "args") return `argument ${where.path}`;
  if (where.root === "context") return `the run's ${where.path}`;
  return `the looked-up ${where.lookup}'s ${where.path}`;
}

/** Does this path read the run's context or a lookup, and not the call's own arguments? */
export function readsFacts(version: number, path: string | undefined): boolean {
  if (!path) return false;
  const where = splitPath(version, path);
  return !("problem" in where) && where.root !== "args";
}

export function conditionWords(version: number, cond: Condition): string {
  const field = pathWords(version, cond.field);
  const optional = cond.optional ? " (skipped when the field is missing)" : "";
  if (cond.op === "read_only_sql") return `${field} ${cond.value === false ? "is not" : "is"} read-only SQL${optional}`;
  const value = cond.value_from !== undefined ? pathWords(version, cond.value_from) : shown(cond.value);
  return `${field} ${OP_WORDS[cond.op] ?? cond.op} ${value}${optional}`;
}

/** A rule as a sentence: `the looked-up order's customer_id is not the run's customer_id`. */
export function whenWords(version: number, when: Condition[]): string {
  return when.map((c) => conditionWords(version, c)).join(", and ");
}

/** A rule as it is written in the file, on one line: `lookup.order.customer_id ne context.customer_id`. */
export function whenText(when: Condition[]): string {
  return when.map((c) => `${c.field} ${c.op} ${c.value_from !== undefined ? c.value_from : shown(c.value)}${c.optional ? " (optional)" : ""}`).join(" and ");
}

export function ruleText(rule: Pick<Rule, "when" | "then">): string {
  return `${whenText(rule.when)}, then ${rule.then}`;
}

/** A lookup as a sentence: `fetches get_order with order_id from the call`. */
export function lookupWords(version: number, lookup: Lookup): string {
  const args = Object.entries(lookup.args).map(([key, source]) => {
    if (source.from === undefined) return `${key} set to ${shown(source.value)}`;
    const where = splitPath(version, source.from);
    if ("problem" in where) return `${key} from ${source.from}`;
    return where.root === "context" ? `${key} from the run's context (${where.path})` : `${key} from the call${where.path === key ? "" : ` (${where.path})`}`;
  });
  return `fetches ${lookup.tool}${args.length ? ` with ${args.join(" and ")}` : ""}`;
}

/** Every context and lookup path the rules of a tool read, without repeats. */
export function factPaths(version: number, rules: Rule[]): string[] {
  const paths = rules.flatMap((r) => r.when.flatMap((c) => [c.field, c.value_from])).filter((p): p is string => readsFacts(version, p));
  return [...new Set(paths)];
}
