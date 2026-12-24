import { json } from "@/lib/http";
import { INSTANCE, ready } from "@/lib/runtime";
import { visitInfo } from "@/lib/visits";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const started = performance.now();
  const rt = await ready(request);
  rt.store.expireStale();
  return json(
    {
      ok: true,
      demo: rt.settings.demo,
      public_demo: rt.settings.publicDemo,
      /** each visitor has their own demo data, kept as a list of what they did in their browser */
      sessions: rt.settings.sessions,
      customer: rt.policy.customer,
      mode: rt.policy.mode,
      pending: rt.store.listApprovals("pending").length,
      instance: INSTANCE.id,
      started_at: INSTANCE.started,
      ...(rt.settings.sessions ? { visit: visitInfo(rt.settings, request.headers.get("cookie")) } : {}),
    },
    200,
    { "server-timing": `total;dur=${(performance.now() - started).toFixed(1)}` },
  );
}
