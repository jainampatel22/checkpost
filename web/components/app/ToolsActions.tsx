"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { BadgeCheck, Shuffle, Undo2 } from "lucide-react";
import { Button } from "@/components/ui";

/** Demo only: change one tool's description behind the gateway's back, and accept the new definition. */
export default function ToolsActions({ drift, anyChanged }: { drift: boolean; anyChanged: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const act = async (action: string) => {
    setBusy(true);
    await fetch("/api/tools", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action }) }).catch(() => {});
    setBusy(false);
    router.refresh();
  };
  return (
    <div className="flex flex-wrap gap-2">
      {drift ? (
        <Button disabled={busy} onClick={() => act("restore")}>
          <Undo2 className="h-3.5 w-3.5" aria-hidden /> Put the original back
        </Button>
      ) : (
        <Button disabled={busy} onClick={() => act("drift")}>
          <Shuffle className="h-3.5 w-3.5" aria-hidden /> Simulate a changed tool
        </Button>
      )}
      <Button variant="primary" disabled={busy || !anyChanged} onClick={() => act("accept")}>
        <BadgeCheck className="h-3.5 w-3.5" aria-hidden /> Accept and pin again
      </Button>
    </div>
  );
}
