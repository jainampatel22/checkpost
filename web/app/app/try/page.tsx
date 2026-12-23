import path from "node:path";
import { PageHeader } from "@/components/app/PageHeader";
import { Note } from "@/components/ui";
import TryItPanel from "@/components/app/TryItPanel";
import { DEMO_SCENARIOS_V2 } from "@/lib/core";
import { policyNames } from "@/lib/data";
import { ready } from "@/lib/runtime";

export const dynamic = "force-dynamic";

export default async function TryPage({ searchParams }: { searchParams: Promise<{ ticket?: string }> }) {
  const rt = await ready();
  const { ticket } = await searchParams;
  if (!rt.settings.demo) {
    return (
      <>
        <PageHeader crumb="Try it" title="Try it" description="Scripted runs are part of the demo." />
        <Note className="max-w-2xl">
          This console is attached to the store at <span className="font-mono text-xs text-bright">{path.basename(rt.settings.dbPath)}</span>. It does not start runs of its own against it. Unset CHECKPOST_DB to open the demo.
        </Note>
      </>
    );
  }
  return (
    <>
      <PageHeader
        crumb="Try it"
        title="Try it"
        description="A scripted agent makes a fixed list of tool calls against a copy of the Peepal Cart shop that runs inside this page's server. Play the same calls with no gateway, with version 1 rules that read only the arguments, and with version 2 rules that also read the run's context and facts fetched from the shop."
      />
      <TryItPanel scenarios={DEMO_SCENARIOS_V2} policies={policyNames(rt)} initial={ticket} />
      <p className="mt-5 max-w-4xl text-xs leading-relaxed text-muted">
        Peepal Cart is a fictional shop and every customer, order and card number here is made up. Held calls in a scripted run wait up to {Math.round(rt.settings.holdS / 60)} minutes for you, so there is time to look around. The policy
        file says {rt.policy.approval.timeout_s} seconds, and that is what a real gateway uses. Every run starts from the same copy of the shop&apos;s data, so one run does not change what the next one finds.
        {rt.policy.budgets.some((b) => b.per === "day") && " Budgets per day do carry over: reset the demo data to start the day again."}
      </p>
    </>
  );
}
