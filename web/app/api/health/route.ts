import { json } from "@/lib/http";
import { ready } from "@/lib/runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// one id per server process: on a serverless host two requests can land on two processes, each with its own store
const INSTANCE = Math.random().toString(16).slice(2, 8);
const STARTED = new Date().toISOString();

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
    instance: INSTANCE,
    started_at: STARTED,
  });
}
