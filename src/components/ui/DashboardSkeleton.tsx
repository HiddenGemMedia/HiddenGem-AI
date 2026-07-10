// The single, app-wide loading treatment: a layout-aware skeleton that renders
// the rough SHAPE of the page (header, KPI cards, charts, table) with a moving
// shimmer sweep, PLUS a frosted "Loading …" label pill so every load reads as
// intentional and consistent. Used for lazy-view fallbacks, route loading, and
// each view's data-loading state.

type Variant = "metrics" | "table" | "leaderboard";

// Shimmer sweep (moving highlight) — reads more premium than an opacity pulse.
// Uses the `brand-shimmer` keyframe (background-position -200% -> 200%) from globals.css.
const Block = ({ className = "" }: { className?: string }) => (
  <div
    className={`rounded bg-[linear-gradient(90deg,#dfe6f1_25%,#eef3fb_37%,#dfe6f1_63%)] bg-[length:200%_100%] animate-brand-shimmer ${className}`}
  />
);

const Card = ({ children }: { children: React.ReactNode }) => (
  <div className="rounded-[20px] border border-[rgba(211,223,244,0.92)] bg-white p-5 shadow-[0_6px_18px_rgba(15,23,42,0.04)]">
    {children}
  </div>
);

// Frosted pill with a brand spinner + label. Slides up on mount.
function LoadingLabel({ label }: { label: string }) {
  return (
    <div className="mb-8 flex justify-center">
      <div className="animate-slide-up inline-flex items-center gap-2.5 rounded-full border border-[rgba(211,223,244,0.92)] bg-white/70 px-4 py-2 shadow-[0_8px_24px_rgba(47,102,229,0.10)] backdrop-blur-md">
        <span className="h-4 w-4 animate-spin rounded-full border-2 border-[var(--brand)] border-t-transparent" aria-hidden />
        <span className="text-[13px] font-semibold tracking-[-0.01em] text-slate-600">{label}</span>
      </div>
    </div>
  );
}

function MetricsSkeleton() {
  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div className="space-y-2">
          <Block className="h-6 w-56" />
          <Block className="h-4 w-32" />
        </div>
        <Block className="h-9 w-40 rounded-full" />
      </div>
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
        {Array.from({ length: 6 }).map((_, i) => (
          <Card key={i}>
            <Block className="h-3 w-20" />
            <Block className="mt-4 h-7 w-16" />
            <Block className="mt-4 h-3 w-24" />
          </Card>
        ))}
      </div>
      <div className="grid gap-5 xl:grid-cols-2">
        {Array.from({ length: 2 }).map((_, i) => (
          <Card key={i}>
            <Block className="h-4 w-44" />
            <Block className="mt-5 h-[220px] w-full" />
          </Card>
        ))}
      </div>
      <Card>
        <Block className="h-4 w-40" />
        <div className="mt-5 space-y-3">
          {Array.from({ length: 5 }).map((_, i) => (
            <Block key={i} className="h-9 w-full" />
          ))}
        </div>
      </Card>
    </div>
  );
}

function TableSkeleton() {
  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <Block className="h-6 w-48" />
        <Block className="h-9 w-48 rounded-full" />
      </div>
      <Card>
        <div className="space-y-3">
          <Block className="h-8 w-full" />
          {Array.from({ length: 8 }).map((_, i) => (
            <Block key={i} className="h-12 w-full" />
          ))}
        </div>
      </Card>
    </div>
  );
}

function LeaderboardSkeleton() {
  return (
    <div className="space-y-8">
      <div className="flex items-end justify-center gap-4">
        <Block className="h-28 w-24 rounded-[20px]" />
        <Block className="h-40 w-28 rounded-[20px]" />
        <Block className="h-24 w-24 rounded-[20px]" />
      </div>
      <div className="mx-auto max-w-2xl space-y-3">
        {Array.from({ length: 7 }).map((_, i) => (
          <Block key={i} className="h-14 w-full rounded-[16px]" />
        ))}
      </div>
    </div>
  );
}

export function DashboardSkeleton({
  variant = "metrics",
  label = "Loading…",
}: {
  variant?: Variant;
  label?: string;
}) {
  return (
    <div className="h-full overflow-y-auto bg-[#eef4fd] px-5 py-6 sm:px-8" role="status" aria-live="polite" aria-busy="true">
      <div className="mx-auto max-w-[1400px]">
        <LoadingLabel label={label} />
        {variant === "table" ? <TableSkeleton /> : variant === "leaderboard" ? <LeaderboardSkeleton /> : <MetricsSkeleton />}
        <span className="sr-only">{label}</span>
      </div>
    </div>
  );
}
