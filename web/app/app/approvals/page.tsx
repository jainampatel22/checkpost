import ApprovalsQueue from "@/components/app/ApprovalsQueue";
import ResetButton from "@/components/app/ResetButton";
import { PageHeader } from "@/components/app/Shell";

export default function ApprovalsPage() {
  return (
    <>
      <PageHeader
        crumb="Approvals"
        title="Approvals"
        description="Calls the policy held. The agent is waiting on each one. Approve it, reject it with a note, or change the arguments and approve. An edit goes through the argument, rule, spend and budget checks again."
        action={<ResetButton />}
      />
      <ApprovalsQueue />
    </>
  );
}
