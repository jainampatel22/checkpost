import { answerApproval } from "@/lib/approve";
import { json, readBody } from "@/lib/http";
import { ready } from "@/lib/runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Approve, reject, or approve with edited arguments. An edit that would be denied is refused with the reason (422). */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const body = await readBody(request);
  if (!body) return json({ error: "The request body must be a JSON object." }, 400);
  const result = answerApproval(await ready(), (await params).id, body);
  return json(result, result.status);
}
