// What the landing page shows of the policy the demo runs on: its file name, its caps and budgets, and a few
// lines of the file itself. Read from the file at request time, so the page cannot drift from it.
import fs from "node:fs";
import { loadPolicyFile } from "./core";
import { n } from "./format";
import { settings } from "./runtime";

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
