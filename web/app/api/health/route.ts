import { json } from "@/lib/http";
import { ready } from "@/lib/runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const rt = await ready();
  rt.store.expireStale();
  return json({
    ok: true,
    demo: rt.settings.demo,
    public_demo: rt.settings.publicDemo,
    customer: rt.policy.customer,
    mode: rt.policy.mode,
    pending: rt.store.listApprovals("pending").length,
  });
}
