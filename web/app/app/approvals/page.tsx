import ApprovalsQueue from "@/components/app/ApprovalsQueue";
import { PageHeader } from "@/components/app/PageHeader";

export default function ApprovalsPage() {
  return (
    <>
      <PageHeader
        crumb="Approvals"
        title="Approvals"
        description="Actions that are waiting for a person. The assistant waits until you answer. Approve one, reject it with a note, or change it and then approve. When you approve, the facts are looked up again, and the action is refused if they no longer allow it."
      />
      <ApprovalsQueue />
    </>
  );
}
