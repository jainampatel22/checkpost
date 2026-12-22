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
