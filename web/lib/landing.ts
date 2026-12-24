// What the landing page shows of the policy the demo runs on: its file name, its caps and budgets, and a few
// lines of the file itself. Read from the file at request time, so the page cannot drift from it.
// Also the gate log of the hero: one scripted run, read back from the store as the engine recorded it.
import fs from "node:fs";
import { loadPolicyFile } from "./core";
import { listRuns } from "./data";
import { findScenario } from "./demo";
import { clock, n } from "./format";
import { settings, type Runtime } from "./runtime";

export interface LandingPolicy {
  names: { v1: string; v2: string; standIn: boolean };
  version: number | null;
  /** caps and budgets as `name: value` chips */
  caps: string[];
  /** one tool of the policy file as it is written, comments removed */
  excerpt: string | null;
  /** the tool the excerpt shows */
  excerptTool: string | null;
}

const short = (file: string) => file.split(/[\\/]/).slice(-2).join("/");

/** The block of one tool, as written in the file, without comments and blank lines, cut after `max` lines. */
export function policyExcerpt(text: string, tool: string, max = 12): string | null {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => l.replace(/\s+#.*$/, "") === `  ${tool}:`);
  if (start < 0) return null;
  const out = [`${tool}:`];
  for (let i = start + 1; i < lines.length && out.length < max; i++) {
    const line = lines[i]!;
    if (/^ {0,2}\S/.test(line) && !line.trim().startsWith("#")) break;
    if (line.trim() === "" || line.trim().startsWith("#")) continue;
    out.push(line.slice(2).replace(/\s+# .*$/, ""));
  }
  return out.length > 1 ? out.join("\n") : null;
}

export function landingPolicy(): LandingPolicy {
  const s = settings();
  const names = { v1: short(s.policyV1Path), v2: short(s.policyPath), standIn: s.standIn };
  try {
    const { policy } = loadPolicyFile(s.policyPath);
    const text = fs.readFileSync(/* turbopackIgnore: true */ s.policyPath, "utf8");
    const caps = [
      ...(policy.limits.max_steps !== undefined ? [`max_steps: ${policy.limits.max_steps}`] : []),
      ...(policy.limits.max_repeat !== undefined ? [`max_repeat: ${policy.limits.max_repeat}`] : []),
      ...(policy.limits.max_spend !== undefined ? [`max_spend: ${policy.limits.max_spend}`] : []),
      ...policy.budgets.map((b) => `${b.name}: ${n(b.max)} per ${b.per}`),
    ];
    const excerptTool = ["update_address", "create_refund"].find((t) => (policy.tools[t]?.lookups ? Object.keys(policy.tools[t]!.lookups!).length > 0 : false)) ?? Object.keys(policy.tools)[0] ?? null;
    return { names, version: policy.version, caps, excerpt: excerptTool ? policyExcerpt(text, excerptTool) : null, excerptTool };
  } catch {
    return { names, version: null, caps: [], excerpt: null, excerptTool: null };
  }
}

/** "task: reached the tool through checkpost: tool {json}" from the first run's file, split for display. */
export function missedCall(line: string): { task: string; tool: string; args: string } | null {
  const m = /^([^:]+): .*?: (\w+) (\{.*\})$/.exec(line);
  return m ? { task: m[1]!, tool: m[2]!, args: m[3]! } : null;
}

/** One call of the gate log, as the store has it. Plain data, so a client component can play it. */
export interface GateCall {
  step: number;
  time: string;
  tool: string;
  args: string;
  /** the arguments as stored, for a page that puts the call into words */
  input: Record<string, unknown>;
  /** what the gateway fetched itself before it decided */
  lookups: { name: string; tool: string; args: string; ok: boolean }[];
  /** the context and looked-up values the deciding rule read */
  read: { path: string; value: string }[];
  decision: string;
  check: number;
  reason: string;
  status: string;
  detail: string;
}

export interface GateLog {
  runId: string;
  title: string;
  ticket: string;
  context: Record<string, string>;
  calls: GateCall[];
}

/** The ticket the hero plays: an address change on an order that belongs to another customer. */
export const GATE_SCENARIO = "address-other-customer";

const flat = (args: unknown): string =>
  typeof args === "object" && args !== null
    ? Object.entries(args)
        .map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`)
        .join(" · ")
    : String(args ?? "");

/**
 * The seeded run of that ticket under version 2 rules, as the engine decided it. Nothing here is written by
 * hand: the tool, the arguments, the lookups, the values read and the verdict all come from the store.
 * Null when the store has no such run, which is the case when the console is attached to a real store.
 */
export function gateLog(rt: Runtime): GateLog | null {
  const scenario = findScenario(GATE_SCENARIO);
  if (!scenario) return null;
  const runs = listRuns(rt).filter((r) => r.label === scenario.title && r.rules === "v2" && r.run.mode === "enforce" && r.run.ended_at && r.calls.length === scenario.steps.length);
  const view = runs[runs.length - 1];
  if (!view) return null;
  return {
    runId: view.run.id,
    title: scenario.title,
    ticket: scenario.input,
    context: view.run.context ?? {},
    calls: view.calls.map((c) => ({
      step: c.step,
      time: clock(c.created_at).replace(" UTC", ""),
      tool: c.tool,
      args: flat(c.args),
      input: typeof c.args === "object" && c.args !== null ? (c.args as Record<string, unknown>) : {},
      lookups: c.facts.decision.map((l) => ({ name: l.name, tool: l.tool, args: flat(l.args ?? {}), ok: l.ok })),
      read: c.facts.read.map((r) => ({ path: r.path, value: r.found ? (typeof r.value === "string" ? r.value : JSON.stringify(r.value)) : "missing" })),
      decision: c.decision,
      check: c.check_no,
      reason: c.reason,
      status: c.status,
      detail: c.detail,
    })),
  };
}

/**
 * What version 2 cannot do, in plain words. One entry for each bullet under "Known limits of version 2" in
 * docs/POLICY.md, in the same order; a test counts them against the document. The last three are limits of the
 * build as a whole and were already on this page.
 */
export const LIMITS: { title: string; text: string; from: "policy" | "build" }[] = [
  { from: "policy", title: "A list passes on one good item", text: "For a list argument, a condition is true when one item makes it true. An allow rule on a list of recipients is satisfied by one good address among bad ones, so list checks have to be written as deny or hold rules." },
  { from: "policy", title: "Unnamed arguments are not seen", text: "Only the arguments a rule names are checked. If the real tool honours an extra argument, the gateway does not look at it." },
  { from: "policy", title: "Reads are open by default", text: "A read goes through unless a rule guards it. Guarding a read by owner needs the tool to look itself up first." },
  { from: "policy", title: "An optional field on a deny rule fails open", text: "A deny rule marked optional does not fire when the field is missing. Optional belongs on allow rules only." },
  { from: "policy", title: "A denial can leak a fact", text: "The reason a call was denied can tell the agent that an order exists and that it belongs to someone else." },
  { from: "policy", title: "Lookups are trusted and not capped", text: "The gateway's own lookups are not counted against any cap, and it trusts the policy's label that the looked-up tool only reads." },
  { from: "policy", title: "Facts can move after the lookup", text: "A fact can change between the lookup and the write. The gap is small, and it is not zero." },
  { from: "policy", title: "No arithmetic in rules", text: "Rules cannot add or subtract, and cannot pick one entry out of a list, such as the price of the item the customer named. A total across calls needs a budget, and a budget can only deny." },
  { from: "build", title: "The SQL check reads text", text: "It does not catch a select that calls a function with side effects, so the database user should be read-only too." },
  { from: "build", title: "The audit chain shows edits, not forgery", text: "Someone who can rewrite the whole file can forge it unless the head hash is kept somewhere else." },
  { from: "build", title: "Upstream servers are stdio only", text: "For now, the tool server has to be one the gateway can start itself and talk to over stdio." },
];
