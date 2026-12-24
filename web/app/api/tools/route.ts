import { toolsPage } from "@/lib/data";
import { json, readBody } from "@/lib/http";
import { ready } from "@/lib/runtime";
import { change, toolsAction } from "@/lib/visits";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return json(toolsPage(await ready(request)));
}

/** Demo only. "drift" changes one tool's description on the server side, "restore" puts it back, "accept" re-pins. */
export async function POST(request: Request) {
  const action = (await readBody(request))?.action;
  return change(request, (rt, journal) => {
    if (!rt.settings.demo) return json({ error: "This dashboard is attached to a store. Pin from the command line: checkpost pin --accept -- <server command>" }, 409);
    if (action !== "drift" && action !== "restore" && action !== "accept") return json({ error: 'action must be "drift", "restore" or "accept".' }, 400);
    toolsAction(rt, action);
    journal.add((at) => ["t", action, at]);
    return json(toolsPage(rt));
  });
}
