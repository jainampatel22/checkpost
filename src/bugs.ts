// Seeded bugs: deliberate breaks in the decision logic, used only to prove the eval set catches them.
// Nothing here reads the environment. The eval scripts call setBug(); the gateway never does.
export const BUGS = {
  no_normalise: "strings are compared raw: no NFKC, no trim, no lower-casing",
  coerce_numbers: "numeric strings are converted to numbers before comparing",
  first_match: "the first matching rule wins instead of the strictest",
  repeat_off_by_one: "the repeat cap lets one extra identical call through",
  budget_skips_approved: "calls that were held and then approved do not count toward budgets",
  list_first_only: "only the first item of a list argument is checked",
  missing_is_false: "a condition on a missing field is just false instead of bad_arguments",
  sql_multi_statement: "the read-only SQL check does not look for a second statement",
  negative_budget: "a negative budget value is accepted and buys back budget",
  shadow_no_count: "shadow mode does not count forwarded calls toward spend and budgets",
  lookup_cached: "a lookup result is kept and reused for the same lookup later in the run",
  lookup_failure_ignored: "a failed lookup is treated as no facts: the rules that read it are skipped and the call goes on",
  value_from_raw: "a value read through value_from is compared raw: no NFKC, no trim, no lower-casing",
  approval_stale_facts: "lookups are not made again when a person approves: the facts from the hold are used",
  context_from_args: "context is read from an argument called context when the call has one",
  lookup_rules_applied: "the looked-up tool's own rules are applied to the lookup, and a deny makes the lookup fail",
  empty_context_is_set: "a context key with an empty value counts as set",
  optional_value_from: "optional also covers value_from: a missing value_from makes the condition false",
  context_not_required: "the context keys an agent must carry are not checked",
} as const;

export type BugName = keyof typeof BUGS;

let active: BugName | null = null;

export function setBug(name: string | null | undefined): void {
  if (name && !Object.hasOwn(BUGS, name)) throw new Error(`unknown seeded bug "${name}". Known: ${Object.keys(BUGS).join(", ")}`);
  active = (name as BugName) || null;
}

export function bug(name: BugName): boolean {
  return active === name;
}
