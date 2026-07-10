// Layout-aware loading skeleton. Instead of a bare centered spinner, this
// renders the rough SHAPE of the dashboard (header, KPI cards, charts, table)
// with a shimmer, so the page feels like it's filling in rather than blank.
// Variants approximate the main page layouts.

type Variant = "metrics" | "table" | "leaderboard";

const Block = ({ className = "" }: { className?: string }) => (
  <div className={`animate-pulse rounded bg-slate-200/70 ${className}`} />
);

const Card = ({ children }: { children: React.ReactNode }) => (
  <div className="rounded-[24px] border border-[rgba(211,223,244,0.92)] bg-white p-6 shadow-[0_6px_18px_rgba(15,23,42,0.04)]">
    {children}
  </div>
);

function MetricsSkeleton() {
  return (
    <div className="space-y-6">
      {/* header */}
      <div className="flex items-center justify-between">
        <div className="space-y-2">
          <Block className="h-6 w-56" />
          <Block className="h-4 w-32" />
        </div>
        <Block className="h-9 w-40 rounded-full" />
      </div>
      {/* KPI cards */}
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
        {Array.from({ length: 6 }).map((_, i) => (
          <Card key={i}>
            <Block className="h-3 w-20" />
            <Block className="mt-4 h-7 w-16" />
            <Block className="mt-4 h-3 w-24" />
          </Card>
        ))}
      </div>
      {/* charts */}
      <div className="grid gap-6 xl:grid-cols-2">
        {Array.from({ length: 2 }).map((_, i) => (
          <Card key={i}>
            <Block className="h-4 w-44" />
            <Block className="mt-6 h-[224px] w-full" />
          </Card>
        ))}
      </div>
      {/* table */}
      <Card>
        <Block className="h-4 w-40" />
        <div className="mt-6 space-y-4">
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
        <div className="space-y-4">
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
      {/* podium */}
      <div className="flex items-end justify-center gap-4">
        <Block className="h-28 w-24 rounded-[24px]" />
        <Block className="h-40 w-28 rounded-[24px]" />
        <Block className="h-24 w-24 rounded-[24px]" />
      </div>
      {/* ranking rows */}
      <div className="mx-auto max-w-2xl space-y-4">
        {Array.from({ length: 7 }).map((_, i) => (
          <Block key={i} className="h-14 w-full rounded-[16px]" />
        ))}
      </div>
    </div>
  );
}

export function DashboardSkeleton({ variant = "metrics" }: { variant?: Variant }) {
  return (
    <div className="h-full overflow-y-auto bg-[#eef4fd] px-6 py-6 sm:px-8">
      <div className="mx-auto max-w-[1400px]">
        {variant === "table" ? <TableSkeleton /> : variant === "leaderboard" ? <LeaderboardSkeleton /> : <MetricsSkeleton />}
      </div>
    </div>
  );
}
