// The table from docs/POLICY.md, as text for the "Explain a call" box. The engine reports which row decided.
export const CHECKS: { n: number; label: string; decision: "deny" | "hold" | "allow"; reason: string }[] = [
  { n: 1, label: "The agent is not in the policy", decision: "deny", reason: "unknown_agent" },
  { n: 2, label: "The tool is not in the policy", decision: "deny", reason: "unknown_tool" },
  { n: 3, label: "The tool matches none of the agent's patterns", decision: "deny", reason: "not_allowed" },
  { n: 4, label: "The tool's definition changed since it was pinned", decision: "deny", reason: "tool_changed" },
  { n: 5, label: "The run is past max_steps", decision: "deny", reason: "step_cap" },
  { n: 6, label: "The same call was already made max_repeat times", decision: "deny", reason: "repeat_cap" },
  { n: 7, label: "A condition or a budget field cannot be evaluated", decision: "deny", reason: "bad_arguments" },
  { n: 8, label: "A matching rule says deny", decision: "deny", reason: "rule" },
  { n: 9, label: "The run would go over max_spend", decision: "deny", reason: "spend_cap" },
  { n: 10, label: "A budget for this tool would go over its max", decision: "deny", reason: "budget" },
  { n: 11, label: "A matching rule says hold", decision: "hold", reason: "rule" },
  { n: 12, label: "A matching rule says allow", decision: "allow", reason: "rule" },
  { n: 13, label: "No rule matched and the tool is irreversible", decision: "hold", reason: "irreversible_default" },
  { n: 14, label: "No rule matched and the tool is read or write", decision: "allow", reason: "effect_default" },
];
