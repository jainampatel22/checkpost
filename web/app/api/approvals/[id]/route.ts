import { answerApproval } from "@/lib/approve";
import { approvalDetail } from "@/lib/data";
import { json, readBody } from "@/lib/http";
import { ready } from "@/lib/runtime";
import { change } from "@/lib/visits";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** One held call, the facts it was held on, and what the gateway did with it after the answer. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const view = approvalDetail(await ready(request), id);
  return view ? json(view) : json({ error: `No approval with id ${id}.` }, 404);
}

/**
 * Approve, reject, or approve with edited arguments. An edit that would be denied is refused with the reason
 * and the facts it was checked on (422). The gateway checks every approval again when it picks it up.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const body = await readBody(request);
  if (!body) return json({ error: "The request body must be a JSON object." }, 400);
  const { id } = await params;
  return change(request, (rt, journal) => {
    const result = answerApproval(rt, id, body);
    // an answer that was taken is what another server has to do again; one that was turned down changed nothing
    if (result.status === 200) {
      const { approval, edited } = result;
      const args = edited && typeof body.args === "object" && body.args !== null ? (body.args as Record<string, unknown>) : null;
      journal.add((at) => ["a", id, approval.status === "approved" ? 1 : 0, approval.decided_by ?? "dashboard", approval.note, args, at]);
    }
    return json(result, result.status);
  });
}
