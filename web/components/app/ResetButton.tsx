"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useHealth } from "@/components/app/Shell";
import { Button } from "@/components/ui";
import { sendChange } from "@/lib/client";

/** Wipe the demo store and seed it again. Hidden when the console is attached to a real store. */
export default function ResetButton({ onDone }: { onDone?: () => void }) {
  const router = useRouter();
  const { demo } = useHealth();
  const [busy, setBusy] = useState(false);
  if (!demo) return null;
  return (
    <Button
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        await sendChange("/api/demo/reset").catch(() => {});
        setBusy(false);
        onDone?.();
        router.refresh();
      }}
    >
      {busy ? "Resetting" : "Reset demo data"}
    </Button>
  );
}
