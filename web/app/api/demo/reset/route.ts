import { resetDemo } from "@/lib/demo";
import { json } from "@/lib/http";
import { ready } from "@/lib/runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Wipe the demo store and seed it again. Refused when the dashboard is attached to a real store. */
export async function POST() {
  const rt = await ready();
  if (!rt.settings.demo) return json({ error: "This dashboard is attached to a store (CHECKPOST_DB is set). It will not wipe it." }, 409);
  await resetDemo(rt);
  return json({ ok: true });
}
