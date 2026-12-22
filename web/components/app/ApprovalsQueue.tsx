"use client";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Check, Clock, Inbox, Pencil, X } from "lucide-react";
import { useReviewer } from "@/components/app/Shell";
import { Badge, Button, Card, EmptyState, INPUT, Json, Skeleton, StatusBadge, TD, TH, TR, argsLine } from "@/components/ui";
import type { ApprovalView } from "@/lib/data";
import { clock, countdown } from "@/lib/format";

type Queue = { pending: ApprovalView[]; decided: ApprovalView[] };

function PendingCard({ item, onAnswered }: { item: ApprovalView; onAnswered: () => void }) {
  const { reviewer } = useReviewer();
  const { approval, call } = item;
  const [note, setNote] = useState("");
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(() => JSON.stringify(approval.args, null, 2));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
    const response = await fetch(`/api/approvals/${approval.id}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action, by: reviewer || "dashboard", note, ...(withEdit ? { args } : {}) }),
    });
    const body = await response.json().catch(() => ({}));
    setBusy(false);
    if (!response.ok) return setError(body.error ?? "That did not work.");
    onAnswered();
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
        </div>
        <div className="min-w-0">
          <div className="mb-1.5 text-[11px] uppercase tracking-[0.08em] text-muted">Why it is held</div>
          <p className="text-sm text-ink">{approval.detail}</p>
          <p className="mt-1.5 text-xs leading-relaxed text-muted">
            {item.rule ? (
              <>
                Rule: <span className="font-mono text-body">{item.rule}</span>
              </>
            ) : (
              "No rule matched. The tool is marked irreversible, so the default is to ask."
            )}
            <br />
            Check {call?.check_no ?? "?"} of 14, reason <span className="font-mono">{approval.reason}</span>.{" "}
            <Link href={`/app/runs/${approval.run_id}#step-${call?.step ?? 1}`} className="text-teal-700 hover:underline">
              See the run
            </Link>
          </p>
        </div>
      </div>

      {error && (
        <p role="alert" className="mt-4 rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700 ring-1 ring-inset ring-red-100">
          {error}
        </p>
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

export default function ApprovalsQueue() {
  const [queue, setQueue] = useState<Queue | null>(null);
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
  return (
    <>
      {queue.pending.length === 0 ? (
        <Card flush>
          <EmptyState
            icon={Inbox}
            action={
              <Link href="/app/try" className="text-sm text-teal-700 hover:underline">
                Run the large refund scenario
              </Link>
            }
          >
            Nothing is waiting. A held call shows up here the moment an agent makes it.
          </EmptyState>
        </Card>
      ) : (
        <ul className="space-y-4">
          {queue.pending.map((item) => (
            <PendingCard key={item.approval.id} item={item} onAnswered={load} />
          ))}
        </ul>
      )}

      <div className="mt-10">
        <Card title="Answered" description="The last 25 held calls that were approved, rejected, or ran out of time." flush>
          {queue.decided.length === 0 ? (
            <EmptyState icon={Inbox}>No held call has been answered yet.</EmptyState>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[720px] text-sm">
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
                  {queue.decided.map(({ approval, call }) => (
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
                      <td className={TD}>{call && <StatusBadge status={call.status} />}</td>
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
