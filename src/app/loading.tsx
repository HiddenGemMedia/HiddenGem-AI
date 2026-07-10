import { PageLoader } from "@/components/ui/PageLoader";

// Route-level loading label shown during navigation / initial load.
export default function Loading() {
  return (
    <div className="h-screen-safe">
      <PageLoader label="Loading…" />
    </div>
  );
}
