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

/** What `value` must be for each op. Returns a message when it is wrong. */
function valueProblem(op: Op, value: unknown): string | null {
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
    optional: z.boolean().optional(),
  })
  .superRefine((c, ctx) => {
    const problem = valueProblem(c.op, c.value);
    if (problem) ctx.addIssue({ code: "custom", path: ["value"], message: problem });
  });

const ruleSchema = z.strictObject({
  // one condition or a list; stored as a list either way
  when: z.preprocess((w) => (w === undefined || Array.isArray(w) ? w : [w]), z.array(conditionSchema).min(1)),
  then: z.enum(["allow", "hold", "deny"]),
  reason: z.string().optional(),
});

const toolSchema = z.strictObject({
  effect: z.enum(["read", "write", "irreversible"]),
  cost: z.number().min(0).default(0),
  rules: z.array(ruleSchema).default([]),
});

const policySchema = z.strictObject({
  version: z.literal(1),
  customer: z.string().min(1).default("unnamed"),
  mode: z.enum(["enforce", "shadow"]).default("enforce"),
  limits: z
    .strictObject({
      max_steps: z.number().int().min(1).optional(),
      max_repeat: z.number().int().min(1).optional(),
      max_spend: z.number().min(0).optional(),
    })
    .default({}),
  approval: z.strictObject({ timeout_s: z.number().positive() }).default({ timeout_s: 120 }),
  // the calendar day of a `per: day` budget is the day in this zone
  timezone: z.string().refine(knownTimeZone, "not a time zone this runtime knows (use an IANA name such as Asia/Kolkata)").default("UTC"),
  agents: z.record(z.string().min(1), z.strictObject({ tools: z.array(z.string().min(1)) })),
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
  return { errors, warnings };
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
