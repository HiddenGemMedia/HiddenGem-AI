import { DashboardSkeleton } from "@/components/ui/DashboardSkeleton";

// Route-level loading label shown during navigation / initial load.
export default function Loading() {
  return (
    <div className="h-screen-safe">
      <DashboardSkeleton label="Loading…" />
    </div>
  );
}
