"use client";
import { useReviewer } from "@/components/app/Shell";
import TryIt, { type PolicyNames } from "@/components/TryIt";
import type { DemoScenarioV2 } from "@/lib/core";

/** Try it inside the dashboard: approvals made here are recorded against the reviewer in the top bar. */
export default function TryItPanel({ scenarios, policies, initial }: { scenarios: DemoScenarioV2[]; policies: PolicyNames; initial?: string }) {
  const { reviewer } = useReviewer();
  return <TryIt scenarios={scenarios} reviewer={reviewer} policies={policies} initial={initial} />;
}
