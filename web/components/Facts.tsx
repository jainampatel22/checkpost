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

/** The run's context as small labelled values. */
export function ContextChips({ context, needed = [], empty, short }: { context: Record<string, string> | null | undefined; needed?: string[]; empty?: ReactNode; /** leave out the "context." prefix, for tables */ short?: boolean }) {
  const keys = [...new Set([...needed, ...Object.keys(context ?? {})])];
  if (keys.length === 0) return <span className="text-xs text-muted">{empty ?? "This run carries no context."}</span>;
  return (
    <span className="inline-flex flex-wrap gap-1.5">
      {keys.map((key) => {
        const value = context?.[key];
        return (
          <span key={key} className={`inline-flex items-baseline gap-1.5 whitespace-nowrap rounded-lg px-2 py-1 font-mono text-[11px] ring-1 ring-inset ${value ? "bg-teal-50/70 text-ink ring-teal-100" : "bg-red-50 text-red-700 ring-red-100"}`}>
            <span className="text-muted">{short ? key : `context.${key}`}</span>
            <span className="font-medium">{value ?? "not set"}</span>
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
        <span key={r.path} className={`inline-flex items-baseline gap-1.5 rounded-lg px-2 py-1 font-mono text-[11px] ring-1 ring-inset ${r.found ? "bg-canvas text-ink ring-line" : "bg-red-50 text-red-700 ring-red-100"}`}>
          <span className="text-muted">{r.path}</span>
          <span className="font-medium">{r.found ? factValue(r.value) : "missing"}</span>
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
        <span key={c.path} className="inline-flex items-baseline gap-1.5 rounded-lg bg-amber-50 px-2 py-1 font-mono text-[11px] text-amber-900 ring-1 ring-inset ring-amber-100">
          <span className="opacity-70">{c.path}</span>
          <span>
            was <span className="font-medium">{factValue(c.before)}</span>, now <span className="font-medium">{factValue(c.after)}</span>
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
    <ul className="space-y-1.5" data-lookups>
      {lookups.map((l, i) => (
        <li key={`${l.name}-${i}`} className="text-xs leading-relaxed">
          <details>
            <summary className="cursor-pointer text-body marker:text-muted">
              {label && <span className="text-muted">{label} </span>}
              <span className="font-mono text-ink">{l.name}</span>
              <span className="text-muted"> = </span>
              <span className="font-mono">{l.tool}</span>
              {l.args && <span className="font-mono text-muted">({argsLine(l.args)})</span>}{" "}
              {l.ok ? <span className="text-emerald-700">answered</span> : <span className="text-red-700">failed: {l.why}</span>}
            </summary>
            {l.result !== undefined && <Json value={l.result} className="mt-1.5 max-h-44 overflow-y-auto" />}
          </details>
        </li>
      ))}
    </ul>
  );
}
