import { DEMO_SCENARIOS_V2 } from "@/lib/core";
import { findScenario, playDirect, playScenario } from "@/lib/demo";
import { json, readBody } from "@/lib/http";
import { ready } from "@/lib/runtime";
import { change, startRun } from "@/lib/visits";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return json({ scenarios: DEMO_SCENARIOS_V2 });
}

/**
 * Start a scripted run. rules "v1" (arguments only) or "v2" (context and lookups) goes through the gateway and
 * answers with the run id to poll; rules "off" sends every call straight to the tools and answers with what
 * they did. mode "shadow" logs what the rules would have stopped and forwards everything.
 * Locally the calls keep arriving after this answers, with a pause between them. On the hosted demo the run has
 * finished, or is waiting for a person, before this answers: no work is left for after the response.
 */
export async function POST(request: Request) {
  const body = await readBody(request);
  const scenario = typeof body?.scenario === "string" ? findScenario(body.scenario) : undefined;
  if (!scenario) return json({ error: "Unknown scenario." }, 400);
  const rules = body?.rules;
  if (rules !== "off" && rules !== "v1" && rules !== "v2") return json({ error: 'rules must be "off", "v1" or "v2".' }, 400);
  const mode = body?.mode ?? "enforce";
  if (mode !== "enforce" && mode !== "shadow") return json({ error: 'mode must be "enforce" or "shadow".' }, 400);
  const notDemo = () => json({ error: "Scripted runs are part of the demo. This dashboard is attached to a store." }, 409);
  if (rules === "off") {
    // straight to a fresh copy of the tools: nothing is stored, so there is nothing to keep
    const rt = await ready(request);
    return rt.settings.demo ? json({ rules, ...playDirect(rt, scenario) }) : notDemo();
  }
  return change(request, (rt, journal) => {
    if (!rt.settings.demo) return notDemo();
    if (rt.settings.sessions) {
      const run = startRun(rt, scenario.id, rules, mode)!;
      journal.add((at) => ["r", scenario.id, rules, mode, at, run.runId]);
      return json({ rules, mode, runId: run.runId, hold_s: null });
    }
    const run = playScenario(rt, scenario, { rules, mode, paceMs: scenario.steps.length > 10 ? 220 : 650 });
    return json({ rules, mode, runId: run.runId, hold_s: rt.settings.holdS });
  });
}
