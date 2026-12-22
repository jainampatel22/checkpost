"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { ArrowLeft, FileCog, FlaskConical, History, LayoutDashboard, Menu, PlayCircle, UserCheck, Wrench, X } from "lucide-react";
import { Wordmark } from "@/components/Wordmark";

const NAV = [
  { href: "/app", label: "Overview", icon: LayoutDashboard },
  { href: "/app/approvals", label: "Approvals", icon: UserCheck },
  { href: "/app/runs", label: "Runs", icon: History },
  { href: "/app/policy", label: "Policy", icon: FileCog },
  { href: "/app/tools", label: "Tools", icon: Wrench },
  { href: "/app/evals", label: "Evals", icon: FlaskConical },
  { href: "/app/try", label: "Try it", icon: PlayCircle },
];

type ReviewerCtx = { reviewer: string; setReviewer: (v: string) => void };
const Reviewer = createContext<ReviewerCtx>({ reviewer: "", setReviewer: () => {} });
export const useReviewer = () => useContext(Reviewer);

type Health = { demo: boolean; publicDemo: boolean; pending: number };
const HealthCtx = createContext<Health>({ demo: true, publicDemo: false, pending: 0 });
export const useHealth = () => useContext(HealthCtx);

function isActive(path: string, href: string) {
  return href === "/app" ? path === "/app" : path === href || path.startsWith(href + "/");
}

function SideNav({ onNavigate }: { onNavigate?: () => void }) {
  const path = usePathname() ?? "/app";
  const { demo, pending } = useHealth();
  return (
    <div className="flex h-full flex-col">
      <div className="px-5 pt-5">
        <Link href="/" onClick={onNavigate}>
          <Wordmark />
        </Link>
        <div className="mt-5 rounded-xl border border-line bg-canvas px-3 py-2.5">
          <div className="text-[11px] uppercase tracking-[0.16em] text-muted">Workspace</div>
          <div className="mt-1 flex items-center gap-2 text-[13px] leading-snug text-ink">
            <span className="h-2 w-2 shrink-0 rounded-full bg-gradient-to-br from-rose to-teal" aria-hidden />
            Peepal Cart · fictional
          </div>
        </div>
      </div>
      <nav className="mt-6 flex-1 space-y-0.5 px-3" aria-label="Dashboard">
        {NAV.map(({ href, label, icon: Icon }) => {
          const active = isActive(path, href);
          return (
            <Link
              key={href}
              href={href}
              onClick={onNavigate}
              aria-current={active ? "page" : undefined}
              className={`flex items-center gap-3 rounded-full px-3 py-2 text-sm transition-colors ${
                active ? "bg-gradient-to-r from-rose-50 to-teal-50 text-ink ring-1 ring-inset ring-teal-100" : "text-body hover:bg-canvas hover:text-ink"
              }`}
            >
              <Icon className={`h-4 w-4 ${active ? "text-rose-700" : "text-muted"}`} aria-hidden />
              <span className="flex-1">{label}</span>
              {href === "/app/approvals" && pending > 0 && (
                <span className="rounded-full bg-amber-100 px-1.5 py-0.5 font-mono text-[11px] leading-none text-amber-800" aria-label={`${pending} waiting`}>
                  {pending}
                </span>
              )}
            </Link>
          );
        })}
      </nav>
      <div className="space-y-3 border-t border-line px-5 py-4">
        <span
          title={demo ? "A throwaway store, seeded when the server starts. Scripted agent, no model key." : "Reading the store named by CHECKPOST_DB"}
          className="inline-flex max-w-full items-center gap-2 rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-700 ring-1 ring-inset ring-slate-200"
        >
          <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${demo ? "bg-slate-400" : "bg-emerald-500"}`} aria-hidden />
          {demo ? "Demo mode" : "Attached to a store"}
        </span>
        <Link href="/" onClick={onNavigate} className="flex items-center gap-1.5 text-sm text-body hover:text-ink">
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden /> Back to site
        </Link>
      </div>
    </div>
  );
}

export default function Shell({ children }: { children: ReactNode }) {
  const [reviewer, setReviewerState] = useState("");
  const [open, setOpen] = useState(false);
  const [health, setHealth] = useState<Health>({ demo: true, publicDemo: false, pending: 0 });
  useEffect(() => {
    setReviewerState(localStorage.getItem("reviewer") ?? "");
    let alive = true;
    const load = () =>
      fetch("/api/health", { cache: "no-store" })
        .then((r) => r.json())
        .then((h) => alive && setHealth({ demo: !!h.demo, publicDemo: !!h.public_demo, pending: Number(h.pending) || 0 }))
        .catch(() => {});
    load();
    const timer = setInterval(load, 4000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);
  const setReviewer = (v: string) => {
    setReviewerState(v);
    localStorage.setItem("reviewer", v);
  };
  return (
    <Reviewer.Provider value={{ reviewer, setReviewer }}>
      <HealthCtx.Provider value={health}>
        <div className="min-h-screen bg-canvas">
          <aside className="fixed inset-y-0 left-0 z-30 hidden w-60 border-r border-line bg-white lg:block">
            <SideNav />
          </aside>

          <div className="sticky top-0 z-30 flex items-center justify-between border-b border-line bg-white/90 px-4 py-3 backdrop-blur lg:hidden">
            <Link href="/">
              <Wordmark />
            </Link>
            <button onClick={() => setOpen(true)} className="rounded-full border border-line p-2 text-body" aria-label="Open menu">
              <Menu className="h-4 w-4" />
            </button>
          </div>
          {open && (
            <div className="fixed inset-0 z-40 lg:hidden" role="dialog" aria-modal="true" aria-label="Menu">
              <button className="absolute inset-0 bg-ink/20 backdrop-blur-[2px]" aria-label="Close menu" onClick={() => setOpen(false)} />
              <div className="absolute inset-y-0 left-0 w-72 bg-white shadow-lift">
                <button onClick={() => setOpen(false)} className="absolute right-3 top-4 rounded-full p-2 text-body hover:bg-canvas" aria-label="Close menu">
                  <X className="h-4 w-4" />
                </button>
                <SideNav onNavigate={() => setOpen(false)} />
              </div>
            </div>
          )}

          <div className="relative lg:pl-60">
            <div
              className="pointer-events-none absolute inset-x-0 top-0 h-72 opacity-60"
              style={{ background: "radial-gradient(50% 100% at 40% 0%, rgba(239,95,122,0.14), transparent 70%), radial-gradient(45% 90% at 70% 0%, rgba(52,191,181,0.18), transparent 70%)" }}
              aria-hidden
            />
            <main className="relative mx-auto max-w-[1280px] px-4 pb-16 pt-6 sm:px-6 lg:px-10 lg:pt-8">
              {health.publicDemo && (
                <p role="note" className="mb-5 inline-flex items-center gap-2 rounded-full border border-line bg-white px-3 py-1 text-xs text-body shadow-soft">
                  <span className="h-1.5 w-1.5 rounded-full bg-amber-500" aria-hidden />
                  Public demo: data resets when the server restarts.
                </p>
              )}
              {children}
            </main>
          </div>
        </div>
      </HealthCtx.Provider>
    </Reviewer.Provider>
  );
}

function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return (parts[0]?.[0] ?? "?").toUpperCase() + (parts[1]?.[0] ?? "").toUpperCase();
}

export function ReviewerChip() {
  const { reviewer, setReviewer } = useReviewer();
  return (
    <label className="flex items-center gap-2 rounded-full border border-line bg-white py-1 pl-1 pr-3 shadow-soft" title="Every approval and rejection is recorded against this name">
      <span className="flex h-7 w-7 items-center justify-center rounded-full bg-gradient-to-br from-rose to-teal text-[11px] font-medium text-white">{initials(reviewer)}</span>
      <span className="hidden text-xs text-muted sm:inline">Reviewer</span>
      <input value={reviewer} onChange={(e) => setReviewer(e.target.value)} placeholder="Your name" aria-label="Reviewer name" className="w-28 bg-transparent text-sm text-ink outline-none placeholder:text-muted" />
    </label>
  );
}

export function PageHeader({ crumb, title, description, action }: { crumb: string; title: string; description?: ReactNode; action?: ReactNode }) {
  return (
    <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0">
        <div className="flex items-center gap-1.5 text-xs text-muted">
          <Link href="/app" className="hover:text-ink">
            Dashboard
          </Link>
          <span aria-hidden>/</span>
          <span className="text-body">{crumb}</span>
        </div>
        <h1 className="mt-2 text-3xl font-normal tracking-[-0.03em] text-ink sm:text-[34px]">{title}</h1>
        {description && <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-body">{description}</p>}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <ReviewerChip />
        {action}
      </div>
    </div>
  );
}
