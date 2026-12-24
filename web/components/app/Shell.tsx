"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { Wordmark } from "@/components/Wordmark";
import ResetButton from "@/components/app/ResetButton";
import { HazardStripe, Note, Tag, buttonClass } from "@/components/ui";

const TABS = [
  { href: "/app", label: "Overview" },
  { href: "/app/approvals", label: "Approvals" },
  { href: "/app/runs", label: "Runs" },
  { href: "/app/policy", label: "Policy" },
  { href: "/app/tools", label: "Tools" },
  { href: "/app/evals", label: "Evals" },
  { href: "/app/try", label: "Try it" },
];

type ReviewerCtx = { reviewer: string; setReviewer: (v: string) => void };
const Reviewer = createContext<ReviewerCtx>({ reviewer: "", setReviewer: () => {} });
export const useReviewer = () => useContext(Reviewer);

type Health = { demo: boolean; publicDemo: boolean; sessions: boolean; pending: number };
const HealthCtx = createContext<Health>({ demo: true, publicDemo: false, sessions: false, pending: 0 });
export const useHealth = () => useContext(HealthCtx);

function isActive(path: string, href: string) {
  return href === "/app" ? path === "/app" : path === href || path.startsWith(href + "/");
}

/** The tabs of the console, in one row. When they do not fit, the row scrolls sideways. */
function Tabs() {
  const path = usePathname() ?? "/app";
  const { pending } = useHealth();
  return (
    <nav className="order-last -mx-4 flex min-w-0 basis-full overflow-x-auto border-t border-hairline px-1 lg:-mx-6 lg:px-3 min-[1400px]:order-none min-[1400px]:mx-0 min-[1400px]:flex-1 min-[1400px]:basis-0 min-[1400px]:border-t-0 min-[1400px]:px-0" aria-label="Console">
      {TABS.map(({ href, label }) => {
        const active = isActive(path, href);
        return (
          <Link
            key={href}
            href={href}
            aria-current={active ? "page" : undefined}
            className={`relative flex h-10 shrink-0 items-center gap-2 px-3 font-mono text-xs font-medium uppercase tracking-[0.06em] transition-colors min-[1400px]:h-12 min-[1400px]:px-2.5 ${active ? "text-bright" : "text-muted hover:text-bright"}`}
          >
            {label}
            {href === "/app/approvals" && pending > 0 && (
              <span className="rounded-xs bg-hold px-1 text-[11px] leading-4 text-page" aria-label={`${pending} waiting`}>
                {pending}
              </span>
            )}
            {active && <span className="absolute inset-x-3 bottom-0 h-0.5 bg-hold min-[1400px]:inset-x-2.5" aria-hidden />}
          </Link>
        );
      })}
    </nav>
  );
}

function ReviewerInput() {
  const { reviewer, setReviewer } = useReviewer();
  return (
    <label className="flex h-9 min-w-0 items-center gap-2 rounded-xs border border-strong bg-inset pl-2.5 focus-within:border-info" title="Every approval and rejection is recorded against this name">
      <span className="label shrink-0">Reviewer</span>
      <input value={reviewer} onChange={(e) => setReviewer(e.target.value)} placeholder="Your name" aria-label="Reviewer name" className="h-full w-full min-w-0 bg-transparent pr-2.5 font-mono text-xs text-bright outline-none placeholder:text-muted md:w-28" />
    </label>
  );
}

export default function Shell({ children }: { children: ReactNode }) {
  const [reviewer, setReviewerState] = useState("");
  const [health, setHealth] = useState<Health>({ demo: true, publicDemo: false, sessions: false, pending: 0 });
  useEffect(() => {
    setReviewerState(localStorage.getItem("reviewer") ?? "");
    let alive = true;
    const load = () =>
      fetch("/api/health", { cache: "no-store" })
        .then((r) => r.json())
        .then((h) => alive && setHealth({ demo: !!h.demo, publicDemo: !!h.public_demo, sessions: !!h.sessions, pending: Number(h.pending) || 0 }))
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
        <div className="min-h-screen bg-page">
          <HazardStripe />
          <header className="border-b border-hairline bg-page md:sticky md:top-0 md:z-30">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 pt-2 lg:px-6 min-[1400px]:flex-nowrap min-[1400px]:pt-0">
              <Link href="/" aria-label="checkpost home">
                <Wordmark />
              </Link>
              <span className="hidden h-6 items-center whitespace-nowrap rounded-xs border border-hairline bg-panel px-2 font-mono text-[11px] font-medium uppercase tracking-[0.08em] text-body sm:inline-flex">Peepal Cart · fictional</span>
              <Tabs />
              <span className="flex-1 min-[1400px]:hidden" />
              <span className="order-3 flex min-w-0 basis-full items-center gap-2 md:order-none md:basis-auto">
                <span className="min-w-0 flex-1 md:flex-none">
                  <ReviewerInput />
                </span>
                <ResetButton />
              </span>
              <span className="flex items-center gap-1 md:gap-2" title={health.demo ? (health.sessions ? "Your own throwaway copy of the seeded demo. Scripted agent, no model key." : "A throwaway store, seeded when the server starts. Scripted agent, no model key.") : "Reading the store named by CHECKPOST_DB"}>
                <Tag>{health.demo ? "demo mode" : "attached to a store"}</Tag>
                <Link href="/" className={buttonClass("ghost")}>
                  Back to site
                </Link>
              </span>
            </div>
          </header>
          <main className="mx-auto max-w-[1720px] px-4 pb-16 pt-5 lg:px-6">
            {health.sessions && (
              <Note role="note" tone="hold" className="mb-4">
                Public demo: what you do here is kept in your own browser for a few hours, and other visitors do not see it.
              </Note>
            )}
            {children}
          </main>
        </div>
      </HealthCtx.Provider>
    </Reviewer.Provider>
  );
}
