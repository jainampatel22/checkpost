"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, Note } from "@/components/ui";
import { sendChange } from "@/lib/client";

/** Demo only: change one tool's description behind the gateway's back, and accept the new definition. */
export default function ToolsActions({ drift, anyChanged }: { drift: boolean; anyChanged: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const act = async (action: string) => {
    setBusy(true);
    setError(null);
    const response = await sendChange("/api/tools", { action }).catch(() => null);
    if (response && !response.ok) setError(((await response.json().catch(() => ({}))) as { error?: string }).error ?? "That did not work.");
    setBusy(false);
    router.refresh();
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      {error && (
        <Note role="alert" tone="deny" className="basis-full text-bright">
          {error}
        </Note>
      )}
      {drift ? (
        <Button disabled={busy} onClick={() => act("restore")}>
          Put the original back
        </Button>
      ) : (
        <Button disabled={busy} onClick={() => act("drift")}>
          Simulate a changed tool
        </Button>
      )}
      <Button variant="primary" disabled={busy || !anyChanged} onClick={() => act("accept")}>
        Accept and pin again
      </Button>
    </div>
  );
}
