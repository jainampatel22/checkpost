import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";

export function Card({ title, right, children, description, icon: Icon, flush, id }: { title?: string; right?: ReactNode; children: ReactNode; description?: ReactNode; icon?: LucideIcon; flush?: boolean; id?: string }) {
  return (
    <section id={id} className="min-w-0 rounded-2xl border border-line bg-white shadow-soft">
      {title && (
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-4">
          <div className="flex min-w-0 items-start gap-3">
            {Icon && <Icon className="mt-0.5 h-4 w-4 shrink-0 text-muted" aria-hidden />}
            <div className="min-w-0">
              <h2 className="text-[15px] font-medium tracking-tight text-ink">{title}</h2>
              {description && <p className="mt-0.5 text-xs leading-relaxed text-muted">{description}</p>}
            </div>
          </div>
          {right}
        </header>
      )}
      <div className={flush ? "" : "p-5"}>{children}</div>
    </section>
  );
}

const BUTTON = {
  primary: "btn-primary bg-navy text-white hover:bg-navy-700 disabled:bg-[#b9bccb] disabled:shadow-none",
  secondary: "border border-line bg-white text-ink hover:border-[#d5d8e0] hover:bg-canvas disabled:text-muted",
  danger: "border border-red-200 bg-white text-red-700 hover:bg-red-50 disabled:text-muted",
  ghost: "text-body hover:bg-canvas hover:text-ink disabled:text-muted",
};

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
  const pad = size === "sm" ? "px-3 py-1.5 text-xs" : "px-4 py-2 text-sm";
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      aria-label={ariaLabel}
      className={`inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-full font-medium transition-colors disabled:cursor-not-allowed ${pad} ${BUTTON[variant]}`}
    >
      {children}
    </button>
  );
}

export function buttonClass(variant: keyof typeof BUTTON = "secondary", size: "sm" | "md" | "lg" = "md") {
  const pad = size === "sm" ? "px-3 py-1.5 text-xs" : size === "lg" ? "px-6 py-3 text-sm" : "px-4 py-2 text-sm";
  return `inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-full font-medium transition-colors ${pad} ${BUTTON[variant]}`;
}

export type Tone = "neutral" | "accent" | "green" | "amber" | "red";

const BADGE: Record<Tone, string> = {
  neutral: "bg-slate-100 text-slate-700 ring-slate-200",
  accent: "bg-teal-50 text-teal-700 ring-teal-100",
  green: "bg-emerald-50 text-emerald-700 ring-emerald-100",
  amber: "bg-amber-50 text-amber-800 ring-amber-100",
  red: "bg-red-50 text-red-700 ring-red-100",
};

export function Badge({ children, tone = "neutral" }: { children: ReactNode; tone?: Tone }) {
  return <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${BADGE[tone]}`}>{children}</span>;
}

const DECISION: Record<string, Tone> = { allow: "green", hold: "amber", deny: "red" };

/** allow, hold or deny, as the engine said it. */
export function DecisionBadge({ decision }: { decision: string }) {
  return <Badge tone={DECISION[decision] ?? "neutral"}>{decision}</Badge>;
}

const STATUS: Record<string, [Tone, string]> = {
  forwarded: ["green", "reached the tool"],
  blocked: ["red", "blocked"],
  waiting: ["amber", "waiting for a person"],
  rejected: ["red", "rejected by a person"],
  timeout: ["red", "nobody answered"],
  refused: ["red", "approved, then refused"],
  cancelled: ["neutral", "cancelled"],
  failed: ["red", "failed"],
  decided: ["neutral", "decided"],
  pending: ["amber", "pending"],
  approved: ["green", "approved"],
};

/** Where a call or an approval ended up. */
export function StatusBadge({ status }: { status: string }) {
  const [tone, label] = STATUS[status] ?? ["neutral", status];
  return <Badge tone={tone}>{label}</Badge>;
}

export function Kpi({ label, value, hint, icon: Icon, tone = "neutral" }: { label: string; value: ReactNode; hint: ReactNode; icon: LucideIcon; tone?: "neutral" | "green" | "amber" | "red" }) {
  const color = { neutral: "text-ink", green: "text-emerald-700", amber: "text-amber-700", red: "text-red-700" }[tone];
  return (
    <div className="min-w-0 rounded-2xl border border-line bg-white p-5 shadow-soft">
      <div className="flex items-center justify-between gap-2 text-xs text-muted">
        <span className="truncate">{label}</span>
        <Icon className="h-4 w-4 shrink-0" aria-hidden />
      </div>
      <div className={`mt-3 text-4xl font-normal tabular-nums tracking-[-0.03em] ${color}`}>{value}</div>
      <div className="mt-2 text-xs leading-relaxed text-muted">{hint}</div>
    </div>
  );
}

export function Eyebrow({ children }: { children: ReactNode }) {
  return <div className="text-xs uppercase tracking-[0.2em] text-muted">{children}</div>;
}

export function EmptyState({ icon: Icon, children, action }: { icon: LucideIcon; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 px-6 py-12 text-center">
      <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-canvas ring-1 ring-line">
        <Icon className="h-5 w-5 text-muted" aria-hidden />
      </span>
      <p className="max-w-md text-sm leading-relaxed text-body">{children}</p>
      {action}
    </div>
  );
}

export function Skeleton({ className = "" }: { className?: string }) {
  return <div className={`animate-shimmer rounded-xl bg-[#eceef3] ${className}`} />;
}

/** JSON in a box that wraps instead of pushing the page wider. */
export function Json({ value, className = "" }: { value: unknown; className?: string }) {
  return <pre className={`overflow-x-auto whitespace-pre-wrap break-words rounded-xl bg-canvas px-3 py-2.5 font-mono text-xs leading-relaxed text-ink ring-1 ring-inset ring-line ${className}`}>{pretty(value)}</pre>;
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

export const TH = "sticky top-0 z-10 border-b border-line bg-[#fbfbfc] px-3 py-2.5 text-left text-[11px] font-medium uppercase tracking-[0.08em] text-muted";
export const TR = "border-b border-line/70 last:border-0 transition-colors hover:bg-canvas/70";
export const TD = "px-3 py-2.5 align-top";

export const INPUT = "w-full rounded-xl border border-line bg-white px-3 py-2 text-sm text-ink outline-none placeholder:text-muted focus:border-teal focus:ring-2 focus:ring-teal-100";
