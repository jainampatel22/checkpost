import { runDetail } from "@/lib/data";
import { json } from "@/lib/http";
import { ready } from "@/lib/runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** One run as the store has it, plus what the in-process tools say reached them while a scripted run is live. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const rt = await ready();
  const { id } = await params;
  rt.store.expireStale();
  const detail = runDetail(rt, id);
  if (!detail) return json({ error: `No run with id ${id}.` }, 404);
  const live = rt.live.get(id);
  return json({
    ...detail,
    audit: undefined,
    audit_entries: detail.audit.length,
    live: live ? { done: live.done, cursor: live.cursor, total: live.scenario.steps.length, executed: live.executed, summary: live.summary } : null,
  });
}
