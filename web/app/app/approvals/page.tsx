import ApprovalsQueue from "@/components/app/ApprovalsQueue";
import { PageHeader } from "@/components/app/PageHeader";

export default function ApprovalsPage() {
  return (
    <>
      <PageHeader
        crumb="Approvals"
        title="Approvals"
        description="Calls the policy held. The agent is waiting on each one. Approve it, reject it with a note, or change the arguments and approve. Each one shows what the run is about and the facts the gateway fetched. At approval the facts are fetched again, and a call they no longer allow is refused."
      />
      <ApprovalsQueue />
    </>
  );
}
