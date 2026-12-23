import { explain } from "@/lib/data";
import { json, readBody } from "@/lib/http";
import { ready } from "@/lib/runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Dry-run one call against the loaded policy: the verdict and where it fell in the 16 checks. Nothing is stored. */
export async function POST(request: Request) {
  const body = await readBody(request);
  if (!body) return json({ error: "The request body must be a JSON object." }, 400);
  const { agent, tool, args } = body;
  if (typeof agent !== "string" || !agent) return json({ error: "agent is required." }, 400);
  if (typeof tool !== "string" || !tool) return json({ error: "tool is required." }, 400);
  if (typeof args !== "object" || args === null || Array.isArray(args)) return json({ error: "args must be a JSON object." }, 400);
  return json(explain(await ready(), { agent, tool, args: args as Record<string, unknown>, changed: body.changed === true, today: body.today === true }));
}
