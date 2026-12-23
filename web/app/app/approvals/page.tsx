import ApprovalsQueue from "@/components/app/ApprovalsQueue";
import ResetButton from "@/components/app/ResetButton";
import { PageHeader } from "@/components/app/Shell";

export default function ApprovalsPage() {
  return (
    <>
      <PageHeader
        crumb="Approvals"
        title="Approvals"
        description="Calls the policy held. The agent is waiting on each one. Approve it, reject it with a note, or change the arguments and approve. Each card shows what the run is about and the facts the gateway fetched. At approval the facts are fetched again, and a call they no longer allow is refused."
        action={<ResetButton />}
      />
      <ApprovalsQueue />
    </>
  );
}
