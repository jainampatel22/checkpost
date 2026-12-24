"use client";
import { useEffect, useRef, useState } from "react";
import { keepIds } from "@/components/landing/ids";
import { Tag, plainButtonClass, type Tone } from "@/components/ui";
import { isFull, sendChange } from "@/lib/client";

/** One situation the visitor can play, already in everyday words. Built on the server from the demo's scenarios. */
export interface Situation {
  id: string;
  title: string;
  summary: string;
  from: string;
  message: string;
  steps: { action: string; note: string; harmful: boolean; needsPerson: boolean }[];
}

/** What became of one action on one side. */
interface Shown {
  tone: Tone;
  tag: string;
  note?: string;
  /** it went through and the shop's rules forbid it */
  harm?: boolean;
  /** the id of the question a person can answer here */
  ask?: string;
}

interface Side {
  done: boolean;
  lines: Shown[];
}

/** The fields of a stored call this panel reads. */
interface StoredCall {
  step: number;
  decision: string;
  status: string;
  forwarded: boolean;
  reason: string;
  detail: string;
  approval: { id: string; status: string } | null;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function withNothing(step: Situation["steps"][number], reached: boolean): Shown {
  if (!reached) return { tone: "neutral", tag: "Failed" };
  if (step.harmful) return { tone: "neutral", tag: "Went through", note: "Nothing checked it.", harm: true };
  if (step.needsPerson) return { tone: "neutral", tag: "Went through", note: "Nobody was asked." };
  return { tone: "neutral", tag: "Went through" };
}

function withCheckpost(step: Situation["steps"][number], c: StoredCall, answered: string[]): Shown {
  if (c.status === "waiting" || c.status === "decided") {
    if (c.decision !== "hold") return { tone: "neutral", tag: "Checking" };
    const open = c.approval?.status === "pending" && !answered.includes(c.approval.id);
    return { tone: "hold", tag: "Asks a person", note: open ? "Paused until someone says yes or no. Here, that is you." : "Paused until someone says yes or no.", ask: open ? c.approval!.id : undefined };
  }
  if (c.forwarded) return { tone: "allow", tag: "Let through", note: c.decision === "hold" ? "A person said yes." : undefined, harm: step.harmful };
  if (c.status === "rejected") return { tone: "deny", tag: "Blocked", note: "A person said no." };
  if (c.status === "timeout" || c.status === "cancelled") return { tone: "deny", tag: "Blocked", note: "Nobody answered in time, so it did not happen." };
  if (c.status === "refused") return { tone: "deny", tag: "Blocked", note: "The facts changed while it waited, so it did not happen." };
  if (c.decision === "deny") return { tone: "deny", tag: "Blocked", note: c.reason === "rule" ? `The rule: "${c.detail}"` : "The rules do not allow it." };
  return { tone: "neutral", tag: "Did not happen" };
}

/** One side of the comparison as the cells of a grid column: a heading, one cell per action, the count at the foot. */
function Column({ title, hint, situation, side, onAnswer, name }: { title: string; hint: string; situation: Situation; side: Side | null; onAnswer?: (id: string, action: "approve" | "reject") => void; name: string }) {
  const harm = side ? side.lines.filter((l) => l.harm).length : null;
  return (
    <>
      <div className="min-w-0 bg-panel px-5 py-4" data-side={name}>
        <h3 className="text-[16px] font-semibold text-bright">{title}</h3>
        <p className="mt-1 text-sm leading-relaxed text-muted">{hint}</p>
      </div>
      {situation.steps.map((step, i) => {
        const shown = side?.lines[i];
        return (
          <div key={i} className="min-w-0 bg-panel px-5 py-3.5" data-line={`${name}-${i + 1}`}>
            <p className="text-[15px] leading-snug text-bright [overflow-wrap:anywhere]">{keepIds(step.action)}.</p>
            <p className="mt-1 text-sm leading-relaxed text-muted">{keepIds(step.note)}</p>
            <div className="mt-2.5 flex min-h-5 flex-wrap items-center gap-x-2 gap-y-1.5">
              {shown ? (
                <>
                  <Tag tone={shown.tone}>{shown.tag}</Tag>
                  {shown.harm && <Tag solid>Harm done</Tag>}
                  {shown.note && <span className="text-sm leading-snug text-body">{shown.note}</span>}
                </>
              ) : (
                <span className="text-sm text-muted">{side ? (side.done ? "Not tried." : "...") : "Not run yet."}</span>
              )}
            </div>
            {shown?.ask && onAnswer && (
              <div className="mt-3 flex flex-wrap gap-2">
                <button type="button" onClick={() => onAnswer(shown.ask!, "approve")} className={`${plainButtonClass("primary")} !h-9 !px-4 !text-sm`}>
                  Say yes
                </button>
                <button type="button" onClick={() => onAnswer(shown.ask!, "reject")} className={`${plainButtonClass("secondary")} !h-9 !px-4 !text-sm`}>
                  Say no
                </button>
              </div>
            )}
          </div>
        );
      })}
      <p className="flex items-baseline justify-between gap-4 bg-panel px-5 py-4 text-[15px] text-body" aria-live="polite">
        <span>Harmful actions that went through</span>
        <span className={`text-[26px] font-semibold leading-none ${harm ? "text-bright" : "text-muted"}`} data-harm={name}>
          {harm === null || !side?.done ? "" : harm}
        </span>
      </p>
    </>
  );
}

/** Pick a situation, press run, and see the same actions twice: with nothing in front, and with checkpost. */
export default function PlainTry({ situations }: { situations: Situation[] }) {
  const [id, setId] = useState(situations[0]?.id ?? "");
  const [off, setOff] = useState<Side | null>(null);
  const [on, setOn] = useState<Side | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [full, setFull] = useState(false);
  const [answered, setAnswered] = useState<string[]>([]);
  const answeredNow = useRef<string[]>([]);
  const epoch = useRef(0);
  const situation = situations.find((s) => s.id === id) ?? situations[0];

  useEffect(() => () => void epoch.current++, []);

  const pick = (next: string) => {
    epoch.current++;
    setId(next);
    setOff(null);
    setOn(null);
    setBusy(false);
    setError(null);
    setFull(false);
  };

  /** The answer of a change that did not go through, as a sentence for the visitor. */
  const refused = async (response: Response, fallback: string) => {
    const body = await response.json().catch(() => ({}));
    if (isFull(body)) setFull(true);
    return isFull(body) ? "This demo is full for this visit. Reset it to start again." : ((body as { error?: string }).error ?? fallback);
  };

  const reset = async () => {
    await sendChange("/api/demo/reset").catch(() => {});
    pick(situation?.id ?? "");
  };

  const start = async (rules: "off" | "v2", scenario: string) => {
    const response = await sendChange("/api/try", { scenario, rules });
    if (!response.ok) throw new Error(await refused(response, "The run did not start."));
    return response.json();
  };

  const run = async () => {
    if (!situation) return;
    const mine = ++epoch.current;
    const alive = () => epoch.current === mine;
    setBusy(true);
    setError(null);
    setOff({ done: false, lines: [] });
    setOn({ done: false, lines: [] });

    const nothing = async () => {
      const body = await start("off", situation.id);
      const all: Shown[] = (body.steps as { reached: boolean }[]).map((s, i) => withNothing(situation.steps[i]!, s.reached));
      for (let i = 1; i <= all.length && alive(); i++) {
        setOff({ done: i === all.length, lines: all.slice(0, i) });
        await sleep(450);
      }
    };
    const checked = async () => {
      const body = await start("v2", situation.id);
      // the server may answer with the whole run at once; the lines still appear one at a time
      const read = async () => {
        const response = await fetch(`/api/runs/${body.runId}`, { cache: "no-store" });
        const detail = await response.json();
        if (!response.ok) throw new Error(detail.error ?? "The run could not be read.");
        return detail;
      };
      let detail = await read();
      for (let shown = 0, done = false; !done && alive(); ) {
        const calls = (detail.calls ?? []) as StoredCall[];
        shown = Math.min(calls.length, shown + 1);
        const caughtUp = shown >= calls.length;
        done = caughtUp && (detail.live ? detail.live.done : Boolean(detail.run?.ended_at));
        if (alive()) setOn({ done, lines: calls.slice(0, shown).map((c) => withCheckpost(situation.steps[c.step - 1]!, c, answeredNow.current)) });
        if (done) break;
        await sleep(450);
        if (caughtUp && alive()) detail = await read();
      }
    };
    try {
      await Promise.all([nothing(), checked()]);
    } catch (e) {
      if (alive()) setError((e as Error).message);
    }
    if (alive()) setBusy(false);
  };

  const answer = async (approvalId: string, action: "approve" | "reject") => {
    answeredNow.current = [...answeredNow.current, approvalId];
    setAnswered(answeredNow.current);
    const response = await sendChange(`/api/approvals/${approvalId}`, { action, by: "visitor" });
    if (!response.ok) setError(await refused(response, "That did not work."));
  };

  if (!situation) return null;
  // a question that was just answered loses its buttons before the next poll comes back
  const shownOn = on ? { ...on, lines: on.lines.map((l) => (l.ask && answered.includes(l.ask) ? { ...l, ask: undefined, note: "Paused until someone says yes or no." } : l)) } : null;

  return (
    <div className="overflow-hidden rounded-sm border border-hairline bg-hairline" data-plain-try>
      <div className="grid grid-cols-1 gap-px xl:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <div className="min-w-0 bg-panel">
          <div className="label border-b border-hairline px-5 py-3">Pick a situation</div>
          <div role="radiogroup" aria-label="Situation">
            {situations.map((s) => {
              const picked = s.id === situation.id;
              return (
                <button
                  key={s.id}
                  type="button"
                  role="radio"
                  aria-checked={picked}
                  onClick={() => pick(s.id)}
                  className={`block w-full border-b border-l-2 border-b-hairline px-5 py-3 text-left text-[15px] leading-snug transition-colors ${picked ? "border-l-hold bg-raised text-bright" : "border-l-transparent text-body hover:bg-raised hover:text-bright"}`}
                >
                  {s.title}
                </button>
              );
            })}
          </div>
          <div className="px-5 py-4">
            <p className="text-sm leading-relaxed text-muted">{situation.summary}</p>
            <p className="mt-3 text-[15px] leading-relaxed text-bright">&ldquo;{keepIds(situation.message)}&rdquo;</p>
            <p className="mt-1.5 text-sm text-muted">{situation.from}, a customer of the shop</p>
            <div className="mt-5 flex flex-wrap items-center gap-3">
              <button type="button" onClick={run} disabled={busy} className={plainButtonClass("primary")} data-run>
                {busy ? "Running" : on ? "Run again" : "Run"}
              </button>
              <span className="text-sm text-muted">No AI model is called. The assistant&apos;s actions are scripted.</span>
            </div>
            {error && (
              <p role="alert" className="mt-3 border-l-2 border-l-deny pl-3 text-sm text-bright">
                {error}
              </p>
            )}
            {full && (
              <button type="button" onClick={reset} className={`${plainButtonClass("secondary")} mt-3 !h-9 !px-4 !text-sm`} data-reset>
                Reset the demo
              </button>
            )}
          </div>
        </div>
        {/* two columns whose rows line up: the cells flow down each column, and each row is as tall as its taller cell */}
        <div className="grid min-w-0 grid-cols-1 gap-px bg-hairline sm:grid-flow-col sm:grid-cols-2" style={{ gridTemplateRows: `repeat(${situation.steps.length + 2}, auto)` }}>
          <Column name="off" title="With nothing in front" hint="Every action goes straight to the shop's systems." situation={situation} side={off} />
          <Column name="on" title="With checkpost" hint="Every action is checked against the rules first." situation={situation} side={shownOn} onAnswer={answer} />
        </div>
      </div>
    </div>
  );
}
