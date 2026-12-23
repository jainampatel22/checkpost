"use client";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Check, Clock, Inbox, Pencil, X } from "lucide-react";
import { ChangedValues, ContextChips, LookupList, ReadValues } from "@/components/Facts";
import { useReviewer } from "@/components/app/Shell";
import { Badge, Button, Card, EmptyState, INPUT, Json, Skeleton, StatusBadge, TD, TH, TR, argsLine } from "@/components/ui";
import type { ApprovalView } from "@/lib/data";
import type { FactRead, FetchedFact } from "@/lib/facts";
import { clock, countdown } from "@/lib/format";

type Queue = { pending: ApprovalView[]; decided: ApprovalView[] };

/** What the gateway did with a call a person just answered. Shown until the page is left. */
function Outcome({ item, note }: { item: ApprovalView; note?: string }) {
  const { approval, outcome } = item;
  const refused = outcome?.state === "refused";
  const waiting = !outcome || outcome.state === "pending";
  const tone = refused ? "bg-teal-50/70 ring-teal-100" : approval.status === "rejected" ? "bg-slate-50 ring-slate-200" : waiting ? "bg-amber-50 ring-amber-100" : "bg-emerald-50 ring-emerald-100";
  return (
    <li className={`rounded-2xl px-5 py-4 text-sm leading-relaxed text-ink ring-1 ring-inset ${tone}`} data-outcome={outcome?.state ?? "pending"} role="status">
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
    const response = await fetch(`/api/approvals/${approval.id}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action, by: reviewer || "dashboard", note, ...(withEdit ? { args } : {}) }),
    });
    const body = await response.json().catch(() => ({}));
    setBusy(false);
    if (!response.ok) return setCheckedOn(body.facts ?? []), setReadThen(body.read ?? []), setError(body.error ?? "That did not work.");
    onAnswered(approval.id, body.note);
  };

  return (
    <li className="rounded-2xl border border-line bg-white p-5 shadow-soft" data-approval={approval.id}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-sm font-medium">{approval.tool}</span>
        <Badge tone="amber">held</Badge>
        <span className="text-xs text-body">
          asked by <span className="font-mono text-ink">{approval.agent}</span>
          {item.label && ` · ${item.label}`}
        </span>
        <span className="ml-auto inline-flex items-center gap-1.5 font-mono text-xs text-muted" title="A held call nobody answers is denied when this runs out">
          <Clock className="h-3.5 w-3.5" aria-hidden /> {countdown(item.secondsLeft)} left
        </span>
      </div>

      <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="min-w-0">
          <div className="mb-1.5 text-[11px] uppercase tracking-[0.08em] text-muted">The call</div>
          {editing ? (
            <textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={Math.min(12, draft.split("\n").length + 1)} spellCheck={false} aria-label="Edited arguments" className={`${INPUT} font-mono text-xs leading-relaxed`} />
          ) : (
            <Json value={approval.args} />
          )}
          {editing && (
            <p className="mt-1.5 text-xs leading-relaxed text-muted">
              {item.lookups.length === 0
                ? "An edit goes through the argument, rule, spend and budget checks again."
                : item.canCheckEdit
                  ? "An edit is checked before it is accepted: the facts are fetched for the new arguments, then the rules run on them."
                  : "This dashboard cannot read the tools behind this gateway. The gateway fetches the facts for the new arguments and checks the edit when it picks your answer up."}
            </p>
          )}
        </div>
        <div className="min-w-0">
          <div className="mb-1.5 text-[11px] uppercase tracking-[0.08em] text-muted">Why it is held</div>
          <p className="text-sm text-ink">{approval.detail}</p>
          <p className="mt-1.5 text-xs leading-relaxed text-muted">
            {item.rule ? (
              <>
                Rule: {item.ruleWords} <span className="font-mono text-body">({item.rule})</span>
              </>
            ) : (
              "No rule matched. The tool is marked irreversible, so the default is to ask."
            )}
            <br />
            Check {call?.check_no ?? "?"} of 16, reason <span className="font-mono">{approval.reason}</span>.{" "}
            <Link href={`/app/runs/${approval.run_id}#step-${call?.step ?? 1}`} className="text-teal-700 hover:underline">
              See the run
            </Link>
          </p>
        </div>
      </div>

      <div className="mt-4 space-y-2 rounded-xl border border-line bg-canvas/60 px-3 py-2.5" data-held-facts>
        <div className="text-[11px] uppercase tracking-[0.08em] text-muted">The facts</div>
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-xs text-body">
          <span className="text-muted">This run is about</span>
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
        <div role="alert" className="mt-4 rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700 ring-1 ring-inset ring-red-100">
          {error}
          {checkedOn.length > 0 && (
            <div className="mt-2 space-y-2 rounded-lg bg-white/70 px-2.5 py-2 text-ink">
              <LookupList lookups={checkedOn} label="Checked on a fresh lookup:" />
              <ReadValues read={readThen} />
            </div>
          )}
        </div>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-4">
        <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note for the log (optional)" aria-label="Note" className={`${INPUT} min-w-[180px] flex-1 rounded-full`} />
        {editing ? (
          <>
            <Button variant="primary" disabled={busy} onClick={() => send("approve", true)}>
              <Check className="h-3.5 w-3.5" aria-hidden /> Approve with these arguments
            </Button>
            <Button disabled={busy} onClick={() => (setEditing(false), setError(null), setDraft(JSON.stringify(approval.args, null, 2)))}>
              Cancel edit
            </Button>
          </>
        ) : (
          <>
            <Button variant="primary" disabled={busy} onClick={() => send("approve")}>
              <Check className="h-3.5 w-3.5" aria-hidden /> Approve
            </Button>
            <Button disabled={busy} onClick={() => setEditing(true)}>
              <Pencil className="h-3.5 w-3.5" aria-hidden /> Edit arguments
            </Button>
          </>
        )}
        <Button variant="danger" disabled={busy} onClick={() => send("reject")}>
          <X className="h-3.5 w-3.5" aria-hidden /> Reject
        </Button>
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

  if (!queue) return <Skeleton className="h-64" />;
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
        <Card flush>
          <EmptyState
            icon={Inbox}
            action={
              <Link href="/app/try" className="text-sm text-teal-700 hover:underline">
                Run a ticket that needs a person
              </Link>
            }
          >
            Nothing is waiting. A held call shows up here the moment an agent makes it.
          </EmptyState>
        </Card>
      ) : (
        <ul className="space-y-4">
          {queue.pending.map((item) => (
            <PendingCard key={item.approval.id} item={item} onAnswered={(id, note) => (setAnswered((a) => [{ id, note }, ...a]), load(), setTimeout(load, 400), setTimeout(load, 1200))} />
          ))}
        </ul>
      )}

      <div className="mt-10">
        <Card title="Answered" description="The last 25 held calls that were approved, rejected, or ran out of time." flush>
          {queue.decided.length === 0 ? (
            <EmptyState icon={Inbox}>No held call has been answered yet.</EmptyState>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[860px] text-sm">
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
                      <td className={`${TD} max-w-[320px]`}>
                        <Link href={`/app/runs/${approval.run_id}#step-${call?.step ?? 1}`} className="font-mono text-xs font-medium text-teal-700 hover:underline">
                          {approval.tool}
                        </Link>
                        <div className="mt-0.5 truncate font-mono text-[11px] text-muted">{argsLine(approval.args)}</div>
                      </td>
                      <td className={TD}>
                        <StatusBadge status={approval.status} />
                        {approval.edit && <div className="mt-1 text-[11px] text-muted">with edited arguments</div>}
                      </td>
                      <td className={`${TD} whitespace-nowrap text-xs text-body`}>
                        {approval.decided_by ?? ""}
                        <div className="font-mono text-[11px] text-muted">{clock(approval.decided_at)}</div>
                      </td>
                      <td className={`${TD} max-w-[240px] text-xs text-body`}>{approval.note ?? ""}</td>
                      <td className={`${TD} max-w-[320px]`}>
                        {call && <StatusBadge status={call.status} />}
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
        </Card>
      </div>
    </>
  );
}
