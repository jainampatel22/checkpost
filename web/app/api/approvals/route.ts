import { approvalsPage } from "@/lib/data";
import { json } from "@/lib/http";
import { ready } from "@/lib/runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request?: Request) {
  return json(approvalsPage(await ready(request)));
}
