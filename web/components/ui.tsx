import type { ReactNode } from "react";

/** The hazard stripe. Used in three places only: the top of every page, the edge of a held call, above the footer. */
export function HazardStripe({ className = "h-1.5 w-full" }: { className?: string }) {
  return <div className={`hazard shrink-0 ${className}`} aria-hidden />;
}

/** Mono, small, uppercase: the name of a field, a column or a block. */
export function Label({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`label ${className}`}>{children}</div>;
}

/** A bordered block on the panel surface. The header is one line: a mono label, an optional title, things on the right. */
export function Panel({
  label,
  title,
  description,
  right,
  children,
  flush,
  id,
  className = "",
}: {
  label?: ReactNode;
  title?: ReactNode;
  description?: ReactNode;
  right?: ReactNode;
  children: ReactNode;
  flush?: boolean;
  id?: string;
  className?: string;
}) {
  return (
    <section id={id} className={`min-w-0 scroll-mt-28 rounded-sm border border-hairline bg-panel ${className}`}>
      {(label || title) && (
        <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 border-b border-hairline px-4 py-3">
          <div className="min-w-0">
            {label && <Label>{label}</Label>}
            {title && <h2 className={`text-sm font-semibold text-bright ${label ? "mt-1" : ""}`}>{title}</h2>}
            {description && <p className="mt-1 max-w-3xl text-xs leading-relaxed text-muted">{description}</p>}
          </div>
          {right}
        </header>
      )}
      <div className={flush ? "" : "p-4"}>{children}</div>
    </section>
  );
}

const BUTTON = {
  primary: "bg-hold text-page hover:bg-hold-hi",
  secondary: "border border-strong text-bright hover:border-muted hover:bg-raised",
  danger: "border border-deny/70 text-deny hover:bg-deny/12",
  ghost: "text-body hover:bg-raised hover:text-bright",
};
const SIZE = { sm: "h-7 px-2.5 text-[11px]", md: "h-9 px-3.5 text-xs", lg: "h-10 px-5 text-[13px]" };

export function buttonClass(variant: keyof typeof BUTTON = "secondary", size: keyof typeof SIZE = "md") {
  return `inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-sm font-mono font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${SIZE[size]} ${BUTTON[variant]}`;
}

const PLAIN = {
  primary: "bg-hold text-page hover:bg-hold-hi",
  secondary: "border border-strong text-bright hover:border-muted hover:bg-raised",
};

/** The buttons of the plain page: Plex Sans, sentence case, a little larger. */
export function plainButtonClass(variant: keyof typeof PLAIN = "secondary") {
  return `inline-flex h-11 shrink-0 items-center justify-center whitespace-nowrap rounded-sm px-5 text-[15px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${PLAIN[variant]}`;
}

export function Button({
  children,
  onClick,
  disabled,
  variant = "secondary",
  type = "button",
  size = "md",
  "aria-label": ariaLabel,
}: {
  children: ReactNode;
  "aria-label"?: string;
  onClick?: () => void;
  disabled?: boolean;
  variant?: keyof typeof BUTTON;
  type?: "button" | "submit";
  size?: "sm" | "md";
}) {
  return (
    <button type={type} onClick={onClick} disabled={disabled} aria-label={ariaLabel} className={buttonClass(variant, size)}>
      {children}
    </button>
  );
}

/** allow, hold, deny: a decision. info: a fact the gateway read. neutral: everything else. */
export type Tone = "neutral" | "allow" | "hold" | "deny" | "info";

const TAG: Record<Tone, string> = {
  neutral: "border-strong bg-raised text-body",
  allow: "border-allow/50 bg-allow/12 text-allow",
  hold: "border-hold/50 bg-hold/12 text-hold",
  deny: "border-deny/50 bg-deny/12 text-deny",
  info: "border-info/50 bg-info/12 text-info",
};

/** Square, bordered, mono, uppercase. Always words, never colour alone. */
export function Tag({ children, tone = "neutral", title, solid }: { children: ReactNode; tone?: Tone; title?: string; /** bright on dark turned around: for the one thing on a screen that must not be missed, where no decision colour applies */ solid?: boolean }) {
  return (
    <span title={title} className={`inline-flex items-center gap-1 whitespace-nowrap rounded-xs border px-1.5 font-mono text-[11px] font-medium uppercase leading-[18px] tracking-[0.06em] ${solid ? "border-bright bg-bright text-page" : TAG[tone]}`}>
      {children}
    </span>
  );
}

const DECISION: Record<string, Tone> = { allow: "allow", hold: "hold", deny: "deny" };
export const decisionTone = (decision: string): Tone => DECISION[decision] ?? "neutral";

/** allow, hold or deny, as the engine said it. */
export function DecisionTag({ decision }: { decision: string }) {
  return <Tag tone={decisionTone(decision)}>{decision}</Tag>;
}

const STATUS: Record<string, [Tone, string]> = {
  forwarded: ["allow", "reached the tool"],
  blocked: ["deny", "stopped"],
  waiting: ["hold", "waiting for a person"],
  rejected: ["deny", "rejected by a person"],
  timeout: ["deny", "nobody answered"],
  refused: ["deny", "approved, then refused"],
  cancelled: ["neutral", "cancelled"],
  failed: ["neutral", "failed"],
  decided: ["neutral", "decided"],
  pending: ["hold", "pending"],
  approved: ["allow", "approved"],
};

/** Where a call or an approval ended up. */
export function StatusTag({ status }: { status: string }) {
  const [tone, label] = STATUS[status] ?? ["neutral", status];
  return <Tag tone={tone}>{label}</Tag>;
}

const VALUE: Record<Tone, string> = { neutral: "text-bright", allow: "text-allow", hold: "text-hold", deny: "text-deny", info: "text-info" };

export interface KpiCell {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  /** only when the number counts decisions of that kind, or facts */
  tone?: Tone;
}

/** One bordered row of numbers, split by rules. Not cards. */
export function KpiRail({ cells, columns = "grid-cols-2 md:grid-cols-3 xl:grid-cols-6", big }: { cells: KpiCell[]; columns?: string; big?: boolean }) {
  return (
    <div className={`grid gap-px overflow-hidden rounded-sm border border-hairline bg-hairline ${columns}`}>
      {cells.map((c) => (
        <div key={c.label} className={`min-w-0 bg-panel ${big ? "px-5 py-5" : "px-4 py-3.5"}`}>
          <Label className="truncate">{c.label}</Label>
          <div className={`mt-2 font-mono font-medium leading-none ${big ? "text-[34px]" : "text-[26px]"} ${c.value === 0 || c.value === "0" ? "text-muted" : VALUE[c.tone ?? "neutral"]}`}>{c.value}</div>
          {c.hint && <div className="mt-2 text-xs leading-relaxed text-muted">{c.hint}</div>}
        </div>
      ))}
    </div>
  );
}

/** A thin bar: how much of a cap is used. */
export function Meter({ used, max, label, full }: { used: number; max: number; label: string; full?: boolean }) {
  const width = max > 0 ? Math.min(100, (used / max) * 100) : 0;
  return (
    <div className="h-1 bg-raised" role="img" aria-label={label}>
      <div className={`h-full ${full ? "bg-deny" : "bg-body"}`} style={{ width: `${width}%` }} />
    </div>
  );
}

/** One mono line. No picture. */
export function EmptyState({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-5 font-mono text-xs leading-relaxed text-muted">
      <span aria-hidden className="text-faint">
        --
      </span>
      <p className="min-w-0 max-w-3xl flex-1">{children}</p>
      {action}
    </div>
  );
}

/** Loading: rows of hairlines where the table will be. */
export function Skeleton({ rows = 6 }: { rows?: number }) {
  return (
    <div className="animate-wait rounded-sm border border-hairline bg-panel" aria-hidden>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex h-10 items-center gap-4 border-b border-hairline px-4 last:border-0">
          <span className="h-px w-16 bg-strong" />
          <span className="h-px flex-1 bg-hairline" />
          <span className="h-px w-24 bg-hairline" />
        </div>
      ))}
    </div>
  );
}

/** A note with an edge in the colour of what it is about. */
export function Note({ children, tone = "neutral", role, className = "", ...rest }: { children: ReactNode; tone?: Tone; role?: "note" | "alert" | "status"; className?: string } & Record<`data-${string}`, string | undefined>) {
  const edge = { neutral: "border-l-strong", allow: "border-l-allow", hold: "border-l-hold", deny: "border-l-deny", info: "border-l-info" }[tone];
  return (
    <div role={role} className={`rounded-xs border border-l-2 border-hairline bg-inset px-3.5 py-2.5 text-[13px] leading-relaxed text-body ${edge} ${className}`} {...rest}>
      {children}
    </div>
  );
}

/** Code or JSON on the inset surface. It wraps instead of pushing the page wider. */
export function Json({ value, className = "" }: { value: unknown; className?: string }) {
  return <pre className={`overflow-x-auto whitespace-pre-wrap break-words rounded-xs border border-hairline bg-inset px-3 py-2.5 font-mono text-xs leading-relaxed text-bright ${className}`}>{pretty(value)}</pre>;
}

export function Code({ children }: { children: ReactNode }) {
  return <code className="rounded-xs border border-hairline bg-inset px-1 py-px font-mono text-[0.86em] text-bright">{children}</code>;
}

/** A tool result reads better as the JSON inside its text block than as the MCP envelope around it. */
export function pretty(value: unknown): string {
  const inner = unwrap(value);
  return typeof inner === "string" ? inner : JSON.stringify(inner, null, 2);
}

function unwrap(value: unknown): unknown {
  const content = (value as { content?: { type?: string; text?: string }[] } | null)?.content;
  const text = Array.isArray(content) && content.length === 1 && content[0]?.type === "text" ? content[0].text : undefined;
  if (text === undefined) return value;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** One line for a table cell: `amount: 340, order_id: "PC-5002"`. */
export function argsLine(args: unknown): string {
  if (typeof args !== "object" || args === null) return String(args ?? "");
  const text = Object.entries(args).map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`).join(" · ");
  return text.length > 110 ? `${text.slice(0, 107)}...` : text;
}

/** A vertical line with a numbered node per step. */
export function Timeline({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <ol className={`relative before:absolute before:bottom-3 before:left-[13px] before:top-3 before:w-px before:bg-strong ${className}`}>{children}</ol>;
}

const NODE: Record<Tone, string> = {
  neutral: "border-strong text-body",
  allow: "border-allow text-allow",
  hold: "border-hold text-hold",
  deny: "border-deny text-deny",
  info: "border-info text-info",
};

export function TimelineItem({ n, tone = "neutral", children, id, className = "", ...rest }: { n: ReactNode; tone?: Tone; children: ReactNode; id?: string; className?: string } & Record<`data-${string}`, string | undefined>) {
  return (
    <li id={id} className={`relative grid scroll-mt-32 grid-cols-[27px_minmax(0,1fr)] gap-x-4 ${className}`} {...rest}>
      <span className={`relative z-[1] mt-3 flex h-[27px] w-[27px] items-center justify-center rounded-xs border bg-page font-mono text-xs font-medium ${NODE[tone]}`}>{n}</span>
      <div className="min-w-0">{children}</div>
    </li>
  );
}

export const TABLE = "w-full border-collapse text-[13px]";
export const TH = "sticky top-0 z-10 border-b border-hairline bg-panel px-3 py-2 text-left align-bottom font-mono text-[11px] font-medium uppercase leading-4 tracking-[0.08em] text-muted";
export const TR = "border-b border-hairline transition-colors last:border-0 hover:bg-raised";
export const TD = "px-3 py-2 align-top leading-5";
export const NUM = "text-right font-mono tabular-nums";

export const INPUT = "w-full rounded-xs border border-strong bg-inset px-3 py-2 text-[13px] text-bright outline-none placeholder:text-muted focus:border-info";
export const LINK = "text-info underline decoration-info/40 underline-offset-2 hover:decoration-info";
