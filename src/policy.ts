// The policy file: its shape (docs/POLICY.md), a loader, and cross-reference checks.
// A policy that does not validate never reaches the engine.
import { readFileSync } from "node:fs";
import { parse as parseYaml } from "yaml";
import { z } from "zod";

export const OPS = [
  "eq", "ne", "in", "not_in", "gt", "gte", "lt", "lte",
  "contains", "not_contains", "starts_with", "not_starts_with", "ends_with", "not_ends_with",
  "matches", "not_matches", "read_only_sql",
] as const;
export type Op = (typeof OPS)[number];

/** Every regular expression in a policy is a JavaScript one with the i and u flags, used as written. */
export const MATCH_FLAGS = "iu";
/** Redaction replaces every match, so it adds g. */
export const REDACT_FLAGS = "giu";

const scalar = z.union([z.string(), z.number(), z.boolean()]);

/** Ops whose value is a pattern or a switch. It must be written in the file: a pattern never comes from data. */
const NO_VALUE_FROM: readonly Op[] = ["matches", "not_matches", "read_only_sql"];

/**
 * What `value` must be for each op. Returns a message when it is wrong. The same test is used on a value that
 * `value_from` found at decision time.
 */
export function valueProblem(op: Op, value: unknown): string | null {
  const isNumber = (v: unknown) => typeof v === "number" && Number.isFinite(v);
  switch (op) {
    case "eq":
    case "ne":
      return scalar.safeParse(value).success ? null : "value must be a string, a number or a boolean";
    case "in":
    case "not_in": {
      if (!Array.isArray(value) || value.length === 0) return "value must be a non-empty list";
      const allStrings = value.every((v) => typeof v === "string");
      return allStrings || value.every(isNumber) ? null : "value must be a list of strings or a list of numbers, not a mix";
    }
    case "gt":
    case "gte":
    case "lt":
    case "lte":
      return isNumber(value) ? null : "value must be a finite number";
    case "matches":
    case "not_matches":
      if (typeof value !== "string") return "value must be a regular expression written as a string";
      return regexProblem(value, MATCH_FLAGS);
    case "read_only_sql":
      return typeof value === "boolean" ? null : "value must be true or false";
    default:
      return typeof value === "string" ? null : "value must be a string";
  }
}

function regexProblem(source: string, flags: string): string | null {
  try {
    new RegExp(source, flags);
    return null;
  } catch (e) {
    return `regular expression does not compile: ${(e as Error).message}`;
  }
}

/** An IANA name the runtime can turn into a calendar day. */
function knownTimeZone(name: string): boolean {
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

const conditionSchema = z
  .strictObject({
    field: z.string().min(1),
    op: z.enum(OPS),
    value: z.unknown().optional(),
    // version 2: read the value from the call, the run's context or a lookup instead of writing it here
    value_from: z.string().min(1).optional(),
    optional: z.boolean().optional(),
  })
  .superRefine((c, ctx) => {
    if (c.value_from !== undefined) {
      if (c.value !== undefined) ctx.addIssue({ code: "custom", path: ["value_from"], message: "a condition has either value or value_from, never both" });
      if (NO_VALUE_FROM.includes(c.op)) {
        ctx.addIssue({ code: "custom", path: ["value_from"], message: `value_from cannot be used with "${c.op}": a pattern must never come from data` });
      }
      return;
    }
    const problem = valueProblem(c.op, c.value);
    if (problem) ctx.addIssue({ code: "custom", path: ["value"], message: problem });
  });

const ruleSchema = z.strictObject({
  // one condition or a list; stored as a list either way
  when: z.preprocess((w) => (w === undefined || Array.isArray(w) ? w : [w]), z.array(conditionSchema).min(1)),
  then: z.enum(["allow", "hold", "deny"]),
  reason: z.string().optional(),
});

/** One argument of a lookup: copied from the call or the run's context, or a fixed value. */
const lookupArgSchema = z
  .strictObject({ from: z.string().min(1).optional(), value: scalar.optional() })
  .superRefine((a, ctx) => {
    if ((a.from === undefined) === (a.value === undefined)) ctx.addIssue({ code: "custom", message: "a lookup argument is either { from: <path> } or { value: <a fixed string, number or boolean> }" });
  });

const lookupSchema = z.strictObject({
  tool: z.string().min(1),
  args: z.record(z.string().min(1), lookupArgSchema).default({}),
});

const toolSchema = z.strictObject({
  effect: z.enum(["read", "write", "irreversible"]),
  cost: z.number().min(0).default(0),
  // version 2: facts the gateway fetches before it decides a call of this tool, by name
  lookups: z.record(z.string().min(1), lookupSchema).optional(),
  rules: z.array(ruleSchema).default([]),
});

const agentSchema = z.strictObject({
  tools: z.array(z.string().min(1)),
  // version 2: the context keys every run of this agent must carry
  context: z.array(z.string().min(1)).optional(),
});

const policySchema = z.strictObject({
  version: z.union([z.literal(1), z.literal(2)], "version must be 1 or 2"),
  customer: z.string().min(1).default("unnamed"),
  mode: z.enum(["enforce", "shadow"]).default("enforce"),
  limits: z
    .strictObject({
      max_steps: z.number().int().min(1).optional(),
      max_repeat: z.number().int().min(1).optional(),
      max_spend: z.number().min(0).optional(),
      // version 2: how long the gateway waits for one lookup (default 5)
      lookup_timeout_s: z.number().min(1).optional(),
    })
    .default({}),
  approval: z.strictObject({ timeout_s: z.number().positive() }).default({ timeout_s: 120 }),
  // the calendar day of a `per: day` budget is the day in this zone
  timezone: z.string().refine(knownTimeZone, "not a time zone this runtime knows (use an IANA name such as Asia/Kolkata)").default("UTC"),
  agents: z.record(z.string().min(1), agentSchema),
  tools: z.record(z.string().min(1), toolSchema),
  budgets: z
    .array(
      z.strictObject({
        name: z.string().min(1),
        tool: z.string().min(1),
        field: z.string().min(1),
        max: z.number().min(0),
        per: z.enum(["run", "day"]),
      }),
    )
    .default([]),
  redact: z.array(z.strictObject({ name: z.string().min(1), pattern: z.string().min(1) })).default([]),
});

export type Policy = z.infer<typeof policySchema>;
export type Condition = Policy["tools"][string]["rules"][number]["when"][number];
export type Rule = Policy["tools"][string]["rules"][number];
export type Tool = Policy["tools"][string];
export type Budget = Policy["budgets"][number];
export type RedactRule = Policy["redact"][number];
export type Lookup = NonNullable<Tool["lookups"]>[string];

/** How long the gateway waits for one lookup when the policy does not say. */
export const DEFAULT_LOOKUP_TIMEOUT_S = 5;

/** Where a path points: the arguments of the call, the run's context, or the result of one lookup. */
export type PolicyPath = { root: "args"; path: string } | { root: "context"; path: string } | { root: "lookup"; lookup: string; path: string };

/**
 * Read a `field` or `value_from` path. In a version 1 policy every path is an argument path. In version 2 a path
 * may start with `args.`, `context.` or `lookup.<name>.`; with none of these in front it is an argument path.
 * Returns a message when the path is not well formed.
 */
export function splitPath(version: number, path: string): PolicyPath | { problem: string } {
  if (version !== 2) return { root: "args", path };
  if (path.startsWith("args.")) return path.length > 5 ? { root: "args", path: path.slice(5) } : { problem: "nothing comes after args." };
  if (path.startsWith("context.")) return path.length > 8 ? { root: "context", path: path.slice(8) } : { problem: "nothing comes after context." };
  if (path.startsWith("lookup.")) {
    const rest = path.slice(7);
    const dot = rest.indexOf(".");
    if (dot <= 0 || dot === rest.length - 1) return { problem: "a lookup path is written lookup.<name>.<path>" };
    return { root: "lookup", lookup: rest.slice(0, dot), path: rest.slice(dot + 1) };
  }
  return { root: "args", path };
}

/** True when a version 2 path says where it reads from: it starts with `args.`, `context.` or `lookup.`. */
function hasPrefix(path: string): boolean {
  return path.startsWith("args.") || path.startsWith("context.") || path.startsWith("lookup.");
}

export interface PolicyProblem {
  path: string;
  message: string;
}

export type PolicyResult =
  | { ok: true; policy: Policy; warnings: PolicyProblem[] }
  | { ok: false; errors: PolicyProblem[] };

export class PolicyError extends Error {
  constructor(public readonly errors: PolicyProblem[], source = "policy") {
    super(`${source} is not valid:\n${errors.map((e) => `  ${e.path}: ${e.message}`).join("\n")}`);
    this.name = "PolicyError";
  }
}

/** "*" matches any run of characters, everything else is literal. */
export function patternMatches(pattern: string, name: string): boolean {
  const source = pattern.split("*").map((part) => part.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")).join(".*");
  return new RegExp(`^${source}$`, "s").test(name);
}

/** True when the policy names the key itself, not something inherited from Object. */
export function has<T extends object>(record: T, key: string): boolean {
  return Object.hasOwn(record, key);
}

/** Validate an already-parsed object (from YAML or JSON). Never throws. */
export function parsePolicy(input: unknown): PolicyResult {
  const parsed = policySchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, errors: parsed.error.issues.flatMap(problemsOf) };
  }
  const policy = parsed.data;
  const { errors, warnings } = crossCheck(policy);
  return errors.length ? { ok: false, errors } : { ok: true, policy, warnings };
}

/** Things the shape alone cannot catch: names that point nowhere, patterns that do not compile. */
function crossCheck(policy: Policy): { errors: PolicyProblem[]; warnings: PolicyProblem[] } {
  const errors: PolicyProblem[] = [];
  const warnings: PolicyProblem[] = [];
  const toolNames = Object.keys(policy.tools);

  const seen = new Set<string>();
  policy.budgets.forEach((b, i) => {
    if (!has(policy.tools, b.tool)) errors.push({ path: `budgets[${i}].tool`, message: `unknown tool "${b.tool}"` });
    if (seen.has(b.name)) errors.push({ path: `budgets[${i}].name`, message: `duplicate budget name "${b.name}"` });
    seen.add(b.name);
  });

  policy.redact.forEach((r, i) => {
    const problem = regexProblem(r.pattern, REDACT_FLAGS);
    if (problem) errors.push({ path: `redact[${i}].pattern`, message: problem });
    else if (new RegExp(r.pattern, MATCH_FLAGS).test("")) errors.push({ path: `redact[${i}].pattern`, message: "pattern matches the empty string" });
  });

  for (const [agent, { tools }] of Object.entries(policy.agents)) {
    tools.forEach((pattern, i) => {
      if (!toolNames.some((t) => patternMatches(pattern, t))) {
        warnings.push({ path: `agents.${agent}.tools[${i}]`, message: `pattern "${pattern}" matches no tool in this policy` });
      }
    });
  }
  for (const tool of toolNames) {
    const used = Object.values(policy.agents).some((a) => a.tools.some((p) => patternMatches(p, tool)));
    if (!used) warnings.push({ path: `tools.${tool}`, message: "no agent is allowed to use this tool" });
  }
  errors.push(...(policy.version === 2 ? versionTwoProblems(policy) : needsVersionTwo(policy)));
  return { errors, warnings };
}

/** A version 1 policy that uses anything from "Context and lookups" is stopped, with the same words each time. */
function needsVersionTwo(policy: Policy): PolicyProblem[] {
  const errors: PolicyProblem[] = [];
  const needs = (path: string, what: string) => errors.push({ path, message: `${what} needs version: 2 (this policy says version: 1)` });
  if (policy.limits.lookup_timeout_s !== undefined) needs("limits.lookup_timeout_s", "lookup_timeout_s");
  for (const [name, agent] of Object.entries(policy.agents)) if (agent.context !== undefined) needs(`agents.${name}.context`, "context");
  for (const [name, tool] of Object.entries(policy.tools)) {
    if (tool.lookups !== undefined) needs(`tools.${name}.lookups`, "lookups");
    tool.rules.forEach((rule, r) => rule.when.forEach((cond, c) => {
      if (cond.value_from !== undefined) needs(`tools.${name}.rules[${r}].when[${c}].value_from`, "value_from");
    }));
  }
  return errors;
}

/** Version 2 only: lookups that point at a read tool, paths that are well formed, rules that read lookups their tool defines. */
function versionTwoProblems(policy: Policy): PolicyProblem[] {
  const errors: PolicyProblem[] = [];
  for (const [name, tool] of Object.entries(policy.tools)) {
    const lookups = tool.lookups ?? {};
    for (const [lookupName, lookup] of Object.entries(lookups)) {
      const at = `tools.${name}.lookups.${lookupName}`;
      if (lookupName.includes(".")) errors.push({ path: at, message: "a lookup name cannot contain a dot: rules read it as lookup.<name>.<path>" });
      if (!has(policy.tools, lookup.tool)) errors.push({ path: `${at}.tool`, message: `unknown tool "${lookup.tool}"` });
      else if (policy.tools[lookup.tool]!.effect !== "read") {
        errors.push({ path: `${at}.tool`, message: `"${lookup.tool}" is ${policy.tools[lookup.tool]!.effect === "irreversible" ? "an irreversible" : "a write"} tool: a lookup may only call a tool with effect: read` });
      }
      for (const [arg, source] of Object.entries(lookup.args)) {
        if (source.from === undefined) continue;
        const where = splitPath(2, source.from);
        const ok = !("problem" in where) && where.root !== "lookup" && hasPrefix(source.from);
        if (!ok) errors.push({ path: `${at}.args.${arg}.from`, message: "from must be a path that starts with args. or context." });
      }
    }
    tool.rules.forEach((rule, r) => rule.when.forEach((cond, c) => {
      const at = `tools.${name}.rules[${r}].when[${c}]`;
      const sides: [string, string | undefined][] = [["field", cond.field], ["value_from", cond.value_from]];
      for (const [side, path] of sides) {
        if (path === undefined) continue;
        const where = splitPath(2, path);
        if ("problem" in where) errors.push({ path: `${at}.${side}`, message: where.problem });
        else if (where.root === "lookup" && !has(lookups, where.lookup)) {
          errors.push({ path: `${at}.${side}`, message: `reads lookup "${where.lookup}", which "${name}" does not define` });
        } else if (side === "value_from" && !hasPrefix(path)) {
          errors.push({ path: `${at}.${side}`, message: "value_from must be a path that starts with args., context. or lookup.<name>." });
        }
      }
    }));
  }
  policy.budgets.forEach((b, i) => {
    const where = splitPath(2, b.field);
    if ("problem" in where) errors.push({ path: `budgets[${i}].field`, message: where.problem });
    else if (where.root !== "args") errors.push({ path: `budgets[${i}].field`, message: "a budget field is always an argument path, not context or a lookup" });
  });
  return errors;
}

/** One zod issue as path + message. An unknown key is reported at the key itself, one problem per key. */
function problemsOf(issue: z.core.$ZodIssue): PolicyProblem[] {
  if (issue.code === "unrecognized_keys") return issue.keys.map((key) => ({ path: pathText([...issue.path, key]), message: "unknown key" }));
  return [{ path: pathText(issue.path), message: issue.message }];
}

function pathText(path: PropertyKey[]): string {
  if (path.length === 0) return "(top level)";
  return path.map((p, i) => (typeof p === "number" ? `[${p}]` : i === 0 ? String(p) : `.${String(p)}`)).join("");
}

/** Parse YAML (or JSON) text. Throws PolicyError listing the path of each problem. */
export function parsePolicyText(text: string, source = "policy"): { policy: Policy; warnings: PolicyProblem[] } {
  let raw: unknown;
  try {
    raw = parseYaml(text);
  } catch (e) {
    throw new PolicyError([{ path: "(file)", message: `not valid YAML: ${(e as Error).message}` }], source);
  }
  const result = parsePolicy(raw);
  if (!result.ok) throw new PolicyError(result.errors, source);
  return result;
}

/** Read and validate a policy file. Throws PolicyError; nothing should start when it does. */
export function loadPolicyFile(path: string): { policy: Policy; warnings: PolicyProblem[] } {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    throw new PolicyError([{ path: "(file)", message: `cannot read ${path}: ${(e as Error).message}` }], path);
  }
  return parsePolicyText(text, path);
}
