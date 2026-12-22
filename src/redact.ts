// Redaction: the policy's patterns applied to everything that is stored or sent back to the agent.
import { REDACT_FLAGS, type RedactRule } from "./policy.ts";

export type Redactor = <T>(value: T) => T;

/** Build one function that redacts every string (and every number that reads like a match) inside a JSON value. */
export function makeRedactor(rules: RedactRule[]): Redactor {
  const compiled = rules.map((r) => ({ regex: new RegExp(r.pattern, REDACT_FLAGS), label: `[redacted:${r.name}]` }));
  const text = (s: string) => compiled.reduce((out, r) => out.replace(r.regex, r.label), s);

  const walk = (value: unknown): unknown => {
    if (typeof value === "string") return text(value);
    if (typeof value === "number") {
      const asText = text(String(value));
      return asText === String(value) ? value : asText;
    }
    if (Array.isArray(value)) return value.map(walk);
    if (typeof value === "object" && value !== null) {
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(v)]));
    }
    return value;
  };
  return (<T>(value: T) => (compiled.length ? (walk(value) as T) : value)) as Redactor;
}
