"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { DecisionTag, LINK, StatusTag } from "@/components/ui";
import type { GateLog as Log } from "@/lib/landing";

/** One printed line of the log. `at` is its place in the order the lines appear. */
const lineCount = (log: Log) => log.calls.reduce((sum, c) => sum + 2 + (c.lookups.length > 0 || c.read.length > 0 ? 1 : 0), 0);

const STEP_MS = 650;
const REST_MS = 9000;

/**
 * The hero's gate log: one scripted ticket as the engine decided it, printed line by line and then again.
 * Every line is laid out from the start and only made visible in turn, so the panel never changes size.
 * With reduced motion, or with no script, the finished log is what is shown.
 */
export default function GateLog({ log }: { log: Log }) {
  const total = lineCount(log);
  const [shown, setShown] = useState(total);

  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let timer: ReturnType<typeof setTimeout>;
    let at = 0;
    const tick = () => {
      setShown(at);
      if (at < total) {
        at++;
        timer = setTimeout(tick, STEP_MS);
      } else {
        at = 0;
        timer = setTimeout(tick, REST_MS);
      }
    };
    tick();
    return () => clearTimeout(timer);
  }, [total]);

  let at = 0;
  const line = () => (at++ < shown ? "" : "invisible");
  const done = shown >= total;

  return (
    <div className="rounded-sm border border-strong bg-panel" data-gate-log={log.runId}>
      <div className="flex items-center justify-between gap-3 border-b border-hairline px-4 py-2.5">
        <span className="label !text-body">Gate log</span>
        <span className="label truncate">version 2 rules · scripted agent</span>
      </div>
      <div className="border-b border-hairline bg-inset px-4 py-2.5 font-mono text-xs leading-relaxed">
        <p className="text-body">
          <span className="text-muted">ticket </span>
          {log.ticket}
        </p>
        <p className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1">
          {Object.entries(log.context).map(([k, v]) => (
            <span key={k} className="text-info">
              context.{k} <span className="text-bright">{v}</span>
            </span>
          ))}
        </p>
      </div>
      <ol className="divide-y divide-hairline font-mono text-xs leading-relaxed" aria-label={`${log.title}: the calls and what the gateway decided`}>
        {log.calls.map((c) => {
          const hasFacts = c.lookups.length > 0 || c.read.length > 0;
          const call = line();
          const facts = hasFacts ? line() : "";
          const verdict = line();
          return (
            <li key={c.step} className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 px-4 py-2.5" data-gate-call={c.tool}>
              <span className={`text-muted ${call}`}>{c.time}</span>
              <span className={`min-w-0 ${call}`}>
                <span className="font-medium text-bright">{c.tool}</span> <span className="text-muted [overflow-wrap:anywhere]">{c.args}</span>
              </span>
              {hasFacts && (
                <>
                  <span />
                  <span className={`mt-1.5 min-w-0 space-y-0.5 text-info ${facts}`}>
                    {c.lookups.map((l) => (
                      <span key={l.name} className="block [overflow-wrap:anywhere]">
                        gateway fetched {l.name} = {l.tool}({l.args}){!l.ok && <span className="text-deny"> failed</span>}
                      </span>
                    ))}
                    {c.read.map((r) => (
                      <span key={r.path} className="block [overflow-wrap:anywhere]">
                        {r.path} = <span className="text-bright">{r.value}</span>
                      </span>
                    ))}
                  </span>
                </>
              )}
              <span />
              <span className={`mt-2 min-w-0 ${verdict}`}>
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
                  <DecisionTag decision={c.decision} />
                  <span className="label !text-body">
                    check {c.check} · {c.reason}
                  </span>
                  <StatusTag status={c.status} />
                </span>
                <span className="mt-1 block font-sans text-[13px] leading-relaxed text-body">{c.detail}</span>
              </span>
            </li>
          );
        })}
      </ol>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-hairline px-4 py-2.5 font-mono text-[11px] text-muted">
        <span className="flex items-center gap-2">
          <span className={`h-3 w-1.5 bg-hold ${done ? "" : "animate-cursor"}`} aria-hidden />
          Engine output from the demo store
        </span>
        <Link href={`/app/runs/${log.runId}`} className={LINK}>
          Replay {log.runId}
        </Link>
      </div>
    </div>
  );
}
