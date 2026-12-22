"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { RotateCcw } from "lucide-react";
import { useHealth } from "@/components/app/Shell";
import { Button } from "@/components/ui";

/** Wipe the demo store and seed it again. Hidden when the dashboard is attached to a real store. */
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
        await fetch("/api/demo/reset", { method: "POST" }).catch(() => {});
        setBusy(false);
        onDone?.();
        router.refresh();
      }}
    >
      <RotateCcw className="h-3.5 w-3.5" aria-hidden /> {busy ? "Resetting" : "Reset demo data"}
    </Button>
  );
}
