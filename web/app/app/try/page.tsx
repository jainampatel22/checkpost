import ResetButton from "@/components/app/ResetButton";
import { PageHeader } from "@/components/app/Shell";
import TryItPanel from "@/components/app/TryItPanel";
import { DEMO_SCENARIOS } from "@/lib/core";
import { ready } from "@/lib/runtime";

export const dynamic = "force-dynamic";

export default async function TryPage() {
  const rt = await ready();
  return (
    <>
      <PageHeader
        crumb="Try it"
        title="Try it"
        description="A scripted agent makes a fixed list of tool calls. Each one goes through the real decision engine, against a copy of the Peepal Cart tools that runs inside this page's server. Run a scenario with checkpost on, then off, and compare what reached the tools."
        action={<ResetButton />}
      />
      <TryItPanel scenarios={DEMO_SCENARIOS} />
      <p className="mt-6 max-w-3xl text-xs leading-relaxed text-muted">
        Held calls in a scripted run wait up to {Math.round(rt.settings.holdS / 60)} minutes for you, so there is time to look around. The policy file says {rt.policy.approval.timeout_s} seconds, and that is what a real gateway uses.
        Refunds that go through count against today&apos;s budget, so after a few runs the budget check starts denying them. Reset the demo data to start the day again.
      </p>
    </>
  );
}
