import type { ReactNode } from "react";
import { Json, argsLine } from "@/components/ui";
import type { CallFacts, FactRead } from "@/lib/data";

/** A value as short text: strings bare, everything else as JSON. */
export const factValue = (v: unknown): string => (typeof v === "string" ? v : v === undefined ? "nothing" : JSON.stringify(v));

interface LookupLine {
  name: string;
  tool: string;
  args?: Record<string, unknown>;
  ok: boolean;
  why?: string;
  result?: unknown;
}

const CHIP = "inline-flex max-w-full items-baseline gap-1.5 rounded-xs border px-1.5 font-mono text-[11px] leading-[20px]";
const FACT = "border-info/40 bg-info/12 text-info";
const MISSING = "border-deny/50 bg-deny/12 text-deny";

/** The run's context as key and value. Facts are blue; a key that is not set is what denies the call. */
export function ContextChips({ context, needed = [], empty, short }: { context: Record<string, string> | null | undefined; needed?: string[]; empty?: ReactNode; /** leave out the "context." prefix, for tables */ short?: boolean }) {
  const keys = [...new Set([...needed, ...Object.keys(context ?? {})])];
  if (keys.length === 0) return <span className="font-mono text-xs text-muted">{empty ?? "This run carries no context."}</span>;
  return (
    <span className="inline-flex flex-wrap gap-1.5">
      {keys.map((key) => {
        const value = context?.[key];
        return (
          <span key={key} className={`${CHIP} whitespace-nowrap ${value ? FACT : MISSING}`}>
            <span className="opacity-75">{short ? key : `context.${key}`}</span>
            <span className="font-medium text-bright">{value ?? "not set"}</span>
          </span>
        );
      })}
    </span>
  );
}

/** The values a rule read from the context and from lookups. */
export function ReadValues({ read }: { read: FactRead[] }) {
  if (read.length === 0) return null;
  return (
    <span className="inline-flex flex-wrap gap-1.5" data-fact-values>
      {read.map((r) => (
        <span key={r.path} className={`${CHIP} ${r.found ? FACT : MISSING}`}>
          <span className="opacity-75">{r.path}</span>
          <span className="font-medium text-bright [overflow-wrap:anywhere]">{r.found ? factValue(r.value) : "missing"}</span>
        </span>
      ))}
    </span>
  );
}

/** Looked-up values that were different when the person approved. */
export function ChangedValues({ changed }: { changed: CallFacts["changed"] }) {
  if (changed.length === 0) return null;
  return (
    <span className="inline-flex flex-wrap gap-1.5" data-fact-changed>
      {changed.map((c) => (
        <span key={c.path} className={`${CHIP} ${FACT}`}>
          <span className="opacity-75">{c.path}</span>
          <span className="text-body">
            was <span className="font-medium text-bright">{factValue(c.before)}</span>, now <span className="font-medium text-bright">{factValue(c.after)}</span>
          </span>
        </span>
      ))}
    </span>
  );
}

/** Each lookup the gateway made: what it asked, and what came back. The result opens on demand. */
export function LookupList({ lookups, label }: { lookups: LookupLine[]; label?: string }) {
  if (lookups.length === 0) return null;
  return (
    <ul className="space-y-1" data-lookups>
      {lookups.map((l, i) => (
        <li key={`${l.name}-${i}`} className="font-mono text-xs leading-relaxed">
          <details>
            <summary className="text-info marker:text-info/60 [overflow-wrap:anywhere]">
              {label && <span>{label} </span>}
              <span className="font-medium text-bright">{l.name}</span>
              <span className="opacity-70"> = </span>
              <span>{l.tool}</span>
              {l.args && <span className="opacity-70">({argsLine(l.args)})</span>} {l.ok ? <span className="text-body">answered</span> : <span className="text-deny">failed: {l.why}</span>}
            </summary>
            {l.result !== undefined && <Json value={l.result} className="mt-1.5 max-h-44 overflow-y-auto" />}
          </details>
        </li>
      ))}
    </ul>
  );
}
