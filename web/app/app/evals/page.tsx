import EvalsView from "@/components/EvalsView";
import { PageHeader } from "@/components/app/PageHeader";
import { readEvals } from "@/lib/evals";

export const dynamic = "force-dynamic";

export default function EvalsPage() {
  return (
    <>
      <PageHeader crumb="Evals" title="Evals" description="How well it works, measured. Every number here is read from a result file that a test command wrote and that is committed in the repo. Nothing on this page is typed in by hand." />
      <EvalsView evals={readEvals()} />
    </>
  );
}
