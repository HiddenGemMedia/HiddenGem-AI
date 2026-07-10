"use client";

function relativeTime(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime();
  const m = Math.floor(ms / 60000);
  if (m < 2) return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  return `${d}d ago`;
}

export default function SyncBadge({ lastSyncedAt }: { lastSyncedAt: string | null | undefined }) {
  if (!lastSyncedAt) return null;
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-[rgba(16,185,129,0.2)] bg-[rgba(16,185,129,0.08)] px-3 py-1 text-[11px] font-semibold text-[#059669]">
      <span className="h-1.5 w-1.5 rounded-full bg-[#10b981]" />
      Synced {relativeTime(lastSyncedAt)}
    </span>
  );
}
