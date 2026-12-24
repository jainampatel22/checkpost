"use client";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { ChangedValues, ContextChips, LookupList, ReadValues } from "@/components/Facts";
import { useReviewer } from "@/components/app/Shell";
import { Button, EmptyState, HazardStripe, INPUT, Json, LINK, Label, Note, Panel, Skeleton, StatusTag, TABLE, TD, TH, TR, Tag, argsLine, type Tone } from "@/components/ui";
import type { ApprovalView } from "@/lib/data";
import type { FactRead, FetchedFact } from "@/lib/facts";
import { sendChange } from "@/lib/client";
import { clock, countdown } from "@/lib/format";

type Queue = { pending: ApprovalView[]; decided: ApprovalView[] };

/** What the gateway did with a call a person just answered. Shown until the page is left. */
function Outcome({ item, note }: { item: ApprovalView; note?: string }) {
  const { approval, outcome } = item;
  const refused = outcome?.state === "refused";
  const waiting = !outcome || outcome.state === "pending";
  const tone: Tone = refused || approval.status === "rejected" ? "deny" : waiting ? "hold" : outcome?.state === "forwarded" ? "allow" : "neutral";
  return (
    <li data-outcome={outcome?.state ?? "pending"} role="status">
      <Note tone={tone} className="text-bright">
        <span className="font-mono font-medium">{approval.tool}</span>{" "}
      {approval.status === "rejected"
        ? "was rejected. It did not reach the tool."
        : waiting
          ? "was approved. The gateway is picking the answer up and checking the call again."
          : refused
            ? "was approved, and then the gateway refused it. It did not reach the tool."
            : outcome?.state === "forwarded"
              ? `was approved${approval.edit ? " with edited arguments" : ""}. The gateway checked it again and sent it to the tool.`
              : "was approved, but it did not reach the tool."}
      {outcome?.why && <span className="mt-1 block text-xs text-body">{outcome.why}</span>}
      {refused && outcome.changed.length > 0 && (
        <span className="mt-2 block">
          <span className="mb-1 block text-xs text-muted">What changed while it waited:</span>
          <ChangedValues changed={outcome.changed} />
        </span>
      )}
      {note && <span className="mt-1 block text-xs text-body">{note}</span>}
      </Note>
    </li>
  );
}

function PendingCard({ item, onAnswered }: { item: ApprovalView; onAnswered: (id: string, note?: string) => void }) {
  const { reviewer } = useReviewer();
  const { approval, call } = item;
  const [note, setNote] = useState("");
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(() => JSON.stringify(approval.args, null, 2));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [checkedOn, setCheckedOn] = useState<FetchedFact[]>([]);
  const [readThen, setReadThen] = useState<FactRead[]>([]);
  const facts = call?.facts;

  const send = async (action: "approve" | "reject", withEdit = false) => {
    let args: unknown;
    if (withEdit) {
      try {
        args = JSON.parse(draft);
      } catch {
        return setError("The arguments are not valid JSON.");
      }
    }
    setBusy(true);
    setError(null);
    setCheckedOn([]);
    setReadThen([]);
    const response = await sendChange(`/api/approvals/${approval.id}`, { action, by: reviewer || "dashboard", note, ...(withEdit ? { args } : {}) });
    const body = await response.json().catch(() => ({}));
    setBusy(false);
    if (!response.ok) return setCheckedOn(body.facts ?? []), setReadThen(body.read ?? []), setError(body.error ?? "That did not work.");
    onAnswered(approval.id, body.note);
  };

  return (
    <li className="flex overflow-hidden rounded-sm border border-hairline bg-panel" data-approval={approval.id}>
      <HazardStripe className="w-1.5 self-stretch" />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-hairline px-4 py-3">
          <span className="font-mono text-sm font-medium text-bright">{approval.tool}</span>
          <Tag tone="hold">hold</Tag>
          <span className="text-xs text-body">
            asked by <span className="font-mono text-bright">{approval.agent}</span>
            {item.label && ` · ${item.label}`}
          </span>
          {item.secondsLeft === null ? (
            <span className="ml-auto font-mono text-xs text-muted" title="In this demo a held call waits until you answer it. A real gateway denies it when the time in the policy file runs out.">
              waits for you
            </span>
          ) : (
            <span className="ml-auto font-mono text-xs text-muted" title="A held call nobody answers is denied when this runs out">
              {countdown(item.secondsLeft)} left
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 gap-px bg-hairline lg:grid-cols-2">
          <div className="min-w-0 bg-panel p-4">
            <Label className="mb-2">The call</Label>
            {editing ? (
              <textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={Math.min(12, draft.split("\n").length + 1)} spellCheck={false} aria-label="Edited arguments" className={`${INPUT} font-mono text-xs leading-relaxed`} />
            ) : (
              <Json value={approval.args} />
            )}
            {editing && (
              <p className="mt-2 text-xs leading-relaxed text-muted">
                {item.lookups.length === 0
                  ? "An edit goes through the argument, rule, spend and budget checks again."
                  : item.canCheckEdit
                    ? "An edit is checked before it is accepted: the facts are fetched for the new arguments, then the rules run on them."
                    : "This console cannot read the tools behind this gateway. The gateway fetches the facts for the new arguments and checks the edit when it picks your answer up."}
              </p>
            )}
          </div>
          <div className="min-w-0 bg-panel p-4">
            <Label className="mb-2">Why it is held</Label>
            <p className="text-sm text-bright">{approval.detail}</p>
            <p className="mt-2 text-xs leading-relaxed text-body">
              {item.rule ? (
                <>
                  Rule: {item.ruleWords} <span className="font-mono text-muted">({item.rule})</span>
                </>
              ) : (
                "No rule matched. The tool is marked irreversible, so the default is to ask."
              )}
            </p>
            <p className="mt-2 font-mono text-xs text-muted">
              check {call?.check_no ?? "?"} of 16 <span className="text-faint">·</span> {approval.reason} <span className="text-faint">·</span>{" "}
              <Link href={`/app/runs/${approval.run_id}#step-${call?.step ?? 1}`} className={LINK}>
                See the run
              </Link>
            </p>
          </div>
        </div>

        <div className="space-y-2 border-t border-hairline px-4 py-3" data-held-facts>
          <Label>The facts</Label>
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-xs text-body">
            <span>This run is about</span>
            <ContextChips context={item.context} empty="nothing: it carries no context." />
          </p>
          {facts && facts.decision.length > 0 ? (
            <>
              <LookupList lookups={facts.decision} label="Before holding it, the gateway fetched" />
              <ReadValues read={summaryOf(facts.decision)} />
              <p className="text-xs leading-relaxed text-muted">When you approve, the gateway fetches {item.lookups.map((l) => l.name).join(", ")} again and runs checks 8 to 12 on the answer. If the facts moved, the call is refused and this page says why.</p>
            </>
          ) : (
            <p className="text-xs leading-relaxed text-muted">{item.rules === "v1" ? "This run is decided by version 1 rules, which read only the arguments. Nothing was fetched, and nothing will be at approval." : "This tool defines no lookups. Its rules read the arguments and the context."}</p>
          )}
        </div>

        {error && (
          <div className="border-t border-hairline px-4 py-3">
            <Note role="alert" tone="deny" className="text-bright">
              {error}
              {checkedOn.length > 0 && (
                <div className="mt-2 space-y-2">
                  <LookupList lookups={checkedOn} label="Checked on a fresh lookup:" />
                  <ReadValues read={readThen} />
                </div>
              )}
            </Note>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-hairline px-4 py-3">
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note for the log (optional)" aria-label="Note" className={`${INPUT} h-9 min-w-[180px] flex-1 py-0`} />
          {editing ? (
            <>
              <Button variant="primary" disabled={busy} onClick={() => send("approve", true)}>
                Approve with these arguments
              </Button>
              <Button disabled={busy} onClick={() => (setEditing(false), setError(null), setDraft(JSON.stringify(approval.args, null, 2)))}>
                Cancel edit
              </Button>
            </>
          ) : (
            <>
              <Button variant="primary" disabled={busy} onClick={() => send("approve")}>
                Approve
              </Button>
              <Button disabled={busy} onClick={() => setEditing(true)}>
                Edit arguments
              </Button>
            </>
          )}
          <Button variant="danger" disabled={busy} onClick={() => send("reject")}>
            Reject
          </Button>
        </div>
      </div>
    </li>
  );
}

/** A few plain values out of what was looked up, so the card can be read without opening the JSON. */
function summaryOf(lookups: { name: string; ok: boolean; result?: unknown }[]) {
  const out: { path: string; found: boolean; value?: unknown }[] = [];
  for (const l of lookups) {
    if (!l.ok || typeof l.result !== "object" || l.result === null) continue;
    for (const [key, value] of Object.entries(l.result)) {
      if (out.length >= 6) break;
      if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
        if (/card|phone|placed_on|city|address/.test(key)) continue;
        out.push({ path: `lookup.${l.name}.${key}`, found: true, value });
      }
    }
  }
  return out;
}

export default function ApprovalsQueue() {
  const [queue, setQueue] = useState<Queue | null>(null);
  const [answered, setAnswered] = useState<{ id: string; note?: string }[]>([]);
  const load = useCallback(() => {
    fetch("/api/approvals", { cache: "no-store" })
      .then((r) => r.json())
      .then(setQueue)
      .catch(() => {});
  }, []);
  useEffect(() => {
    load();
    const timer = setInterval(load, 2000);
    return () => clearInterval(timer);
  }, [load]);

  if (!queue) return <Skeleton rows={7} />;
  const outcomes = answered.map((a) => ({ note: a.note, item: queue.decided.find((d) => d.approval.id === a.id) })).filter((o): o is { note: string | undefined; item: ApprovalView } => Boolean(o.item));
  return (
    <>
      {outcomes.length > 0 && (
        <ul className="mb-4 space-y-2" aria-live="polite">
          {outcomes.map((o) => (
            <Outcome key={o.item.approval.id} item={o.item} note={o.note} />
          ))}
        </ul>
      )}
      {queue.pending.length === 0 ? (
        <Panel label="Waiting" flush>
          <EmptyState
            action={
              <Link href="/app/try" className={LINK}>
                Run a ticket that needs a person
              </Link>
            }
          >
            Nothing is waiting. A held call shows up here the moment an agent makes it.
          </EmptyState>
        </Panel>
      ) : (
        <ul className="space-y-4">
          {queue.pending.map((item) => (
            <PendingCard key={item.approval.id} item={item} onAnswered={(id, note) => (setAnswered((a) => [{ id, note }, ...a]), load(), setTimeout(load, 400), setTimeout(load, 1200))} />
          ))}
        </ul>
      )}

      <Panel label="Answered" description="The last 25 held calls that were approved, rejected, or ran out of time." flush className="mt-6">
        {queue.decided.length === 0 ? (
          <EmptyState>No held call has been answered yet.</EmptyState>
        ) : (
          <div className="overflow-x-auto">
            <table className={`${TABLE} min-w-[900px]`}>
              <thead>
                <tr>
                  <th className={TH}>Call</th>
                  <th className={TH}>Answer</th>
                  <th className={TH}>By</th>
                  <th className={TH}>Note</th>
                  <th className={TH}>What happened to the call</th>
                </tr>
              </thead>
              <tbody>
                {queue.decided.map(({ approval, call, outcome }) => (
                  <tr key={approval.id} className={TR}>
                    <td className={`${TD} max-w-[320px] font-mono text-xs`}>
                      <Link href={`/app/runs/${approval.run_id}#step-${call?.step ?? 1}`} className={`font-medium ${LINK}`}>
                        {approval.tool}
                      </Link>
                      <div className="truncate text-[11px] text-muted">{argsLine(approval.args)}</div>
                    </td>
                    <td className={TD}>
                      <StatusTag status={approval.status} />
                      {approval.edit && <div className="mt-1 text-[11px] text-muted">with edited arguments</div>}
                    </td>
                    <td className={`${TD} whitespace-nowrap text-xs text-body`}>
                      {approval.decided_by ?? ""}
                      <div className="font-mono text-[11px] text-muted">{clock(approval.decided_at)}</div>
                    </td>
                    <td className={`${TD} max-w-[240px] text-xs text-body`}>{approval.note ?? ""}</td>
                    <td className={`${TD} max-w-[340px]`}>
                      {call && <StatusTag status={call.status} />}
                      {outcome?.state === "refused" && (
                        <div className="mt-1.5 space-y-1.5 text-[11px] leading-relaxed text-body">
                          <div>{outcome.why}</div>
                          <ChangedValues changed={outcome.changed} />
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </>
  );
}
