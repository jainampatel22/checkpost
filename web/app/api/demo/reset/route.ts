import { resetDemo } from "@/lib/demo";
import { json, withCookies } from "@/lib/http";
import { ready, settings } from "@/lib/runtime";
import { resetVisit } from "@/lib/visits";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Back to the seeded demo. Locally the one shared store is wiped and seeded again. On the hosted demo the
 * browser forgets its own visit, and nobody else is touched. Refused when the dashboard is attached to a real store.
 */
export async function POST(request?: Request) {
  if (settings().sessions) return withCookies(json({ ok: true }), await resetVisit(request?.headers.get("cookie") ?? null));
  const rt = await ready(request);
  if (!rt.settings.demo) return json({ error: "This dashboard is attached to a store (CHECKPOST_DB is set). It will not wipe it." }, 409);
  await resetDemo(rt);
  return json({ ok: true });
}
