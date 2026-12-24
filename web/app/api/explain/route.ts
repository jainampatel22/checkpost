import { explain } from "@/lib/data";
import { json, readBody } from "@/lib/http";
import { ready } from "@/lib/runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Dry-run one call against the loaded policy: the verdict and where it fell in the 16 checks. Nothing is stored.
 * `context` is what the run carries. `lookups` is what each lookup of the tool returns, by lookup name; with
 * `fetch: true` the demo reads them from a fresh copy of its own data instead.
 */
export async function POST(request: Request) {
  const body = await readBody(request);
  if (!body) return json({ error: "The request body must be a JSON object." }, 400);
  const { agent, tool, args, context, lookups } = body;
  if (typeof agent !== "string" || !agent) return json({ error: "agent is required." }, 400);
  if (typeof tool !== "string" || !tool) return json({ error: "tool is required." }, 400);
  if (!isObject(args)) return json({ error: "args must be a JSON object." }, 400);
  if (context !== undefined && (!isObject(context) || Object.values(context).some((v) => typeof v !== "string"))) return json({ error: "context must be a JSON object of strings." }, 400);
  if (lookups !== undefined && !isObject(lookups)) return json({ error: "lookups must be a JSON object: one answer per lookup name." }, 400);
  const rt = await ready(request);
  if (body.fetch === true && !rt.fixture) return json({ error: "Only the demo can fetch the facts itself. Give them in lookups." }, 400);
  return json(
    explain(rt, {
      agent, tool, args,
      context: context as Record<string, string> | undefined,
      lookups: lookups as Record<string, unknown> | undefined,
      fetch: body.fetch === true,
      rules: body.rules === "v1" ? "v1" : "v2",
      changed: body.changed === true,
      today: body.today === true,
    }),
  );
}
