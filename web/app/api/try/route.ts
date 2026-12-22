import { DEMO_SCENARIOS } from "@/lib/core";
import { findScenario, playDirect, playScenario } from "@/lib/demo";
import { json, readBody } from "@/lib/http";
import { ready } from "@/lib/runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return json({ scenarios: DEMO_SCENARIOS });
}

/**
 * Start a scripted run. mode "enforce" or "shadow" goes through the gateway and answers with the run id to
 * poll; mode "off" sends every call straight to the tools and answers with what they did.
 */
export async function POST(request: Request) {
  const body = await readBody(request);
  const scenario = typeof body?.scenario === "string" ? findScenario(body.scenario) : undefined;
  if (!scenario) return json({ error: "Unknown scenario." }, 400);
  if (body?.mode === "off") return json({ mode: "off", ...playDirect(scenario) });
  if (body?.mode !== "enforce" && body?.mode !== "shadow") return json({ error: 'mode must be "enforce", "shadow" or "off".' }, 400);
  const rt = await ready();
  const run = playScenario(rt, scenario, { mode: body.mode, paceMs: scenario.steps.length > 10 ? 220 : 650 });
  return json({ mode: body.mode, runId: run.runId, hold_s: rt.settings.holdS });
}
