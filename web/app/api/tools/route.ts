import { toolsPage } from "@/lib/data";
import { json, readBody } from "@/lib/http";
import { pinNow, ready } from "@/lib/runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return json(toolsPage(await ready()));
}

/** Demo only. "drift" changes one tool's description on the server side, "restore" puts it back, "accept" re-pins. */
export async function POST(request: Request) {
  const rt = await ready();
  const action = (await readBody(request))?.action;
  if (!rt.settings.demo) return json({ error: "This dashboard is attached to a store. Pin from the command line: checkpost pin --accept -- <server command>" }, 409);
  if (action === "drift") rt.drift = true;
  else if (action === "restore") rt.drift = false;
  else if (action === "accept") pinNow(rt);
  else return json({ error: 'action must be "drift", "restore" or "accept".' }, 400);
  return json(toolsPage(rt));
}
