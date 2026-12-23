import { answerApproval } from "@/lib/approve";
import { approvalDetail } from "@/lib/data";
import { json, readBody } from "@/lib/http";
import { ready } from "@/lib/runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** One held call, the facts it was held on, and what the gateway did with it after the answer. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const view = approvalDetail(await ready(), id);
  return view ? json(view) : json({ error: `No approval with id ${id}.` }, 404);
}

/**
 * Approve, reject, or approve with edited arguments. An edit that would be denied is refused with the reason
 * and the facts it was checked on (422). The gateway checks every approval again when it picks it up.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const body = await readBody(request);
  if (!body) return json({ error: "The request body must be a JSON object." }, 400);
  const result = answerApproval(await ready(), (await params).id, body);
  return json(result, result.status);
}
