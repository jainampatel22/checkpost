import { Skeleton } from "@/components/ui";

export default function Loading() {
  return (
    <div aria-busy="true" aria-label="Loading">
      <div className="label">Console / loading</div>
      <div className="mb-4 mt-3 h-px w-56 bg-strong" />
      <Skeleton rows={9} />
    </div>
  );
}
