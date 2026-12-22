"use client";
import { useReviewer } from "@/components/app/Shell";
import TryIt from "@/components/TryIt";
import type { DemoScenario } from "@/lib/core";

/** Try it inside the dashboard: approvals made here are recorded against the reviewer in the top bar. */
export default function TryItPanel({ scenarios }: { scenarios: DemoScenario[] }) {
  const { reviewer } = useReviewer();
  return <TryIt scenarios={scenarios} reviewer={reviewer} />;
}
