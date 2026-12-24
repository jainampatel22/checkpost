import { runDetail } from "@/lib/data";
import { agentCalls } from "@/lib/demo";
import { json } from "@/lib/http";
import { ready } from "@/lib/runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * One run as the store has it, plus what the in-process tools say reached them while a scripted run is live.
 * `executed` is the agent's own calls: the tools' record minus the lookups the gateway made itself.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const rt = await ready(request);
  rt.store.expireStale();
  const detail = runDetail(rt, id);
  if (!detail) return json({ error: `No run with id ${id}.` }, 404);
  const live = rt.live.get(id);
  const lookups = detail.calls.flatMap((c) => c.lookups ?? []);
  return json({
    ...detail,
    audit: undefined,
    audit_entries: detail.audit.length,
    live: live
      ? { done: live.done, cursor: live.cursor, total: live.scenario.steps.length, rules: live.rules, executed: agentCalls(live.executed, lookups), lookups_made: lookups.length, summary: live.summary, events: live.events }
      : null,
  });
}
