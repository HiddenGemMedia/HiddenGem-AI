import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Shared post-upsert cleanup for the PMS booking sync paths
 * (netlify/functions/pms-sync-bg-background.mts and the local-dev fallback in
 * src/app/api/v1/pms/sync/route.ts).
 */

// Retention window: at any time we keep bookings whose stay falls within
// [today - 16 months, today + 16 months]. This is the single source of truth
// for both how far the first sync fetches and what the prune trims, so stored
// data exactly matches intent (and pms_bookings - 89% of the DB - stays bounded).
export const RETENTION_MONTHS_BACK = 16;
export const RETENTION_MONTHS_FORWARD = 16;

/** ISO YYYY-MM-DD cutoffs for the retention window, relative to `now`. */
export function retentionWindow(now = new Date()): { from: string; to: string } {
  const back = new Date(now); back.setMonth(back.getMonth() - RETENTION_MONTHS_BACK);
  const fwd = new Date(now); fwd.setMonth(fwd.getMonth() + RETENTION_MONTHS_FORWARD);
  return { from: back.toISOString().split("T")[0], to: fwd.toISOString().split("T")[0] };
}

/**
 * Trim bookings outside the retention window for a tenant. A booking is kept
 * when its stay overlaps [from, to]; rows with no usable dates are left alone.
 * Returns the number of rows deleted.
 */
export async function prunePmsBookings(
  db: SupabaseClient<any, any, any>,
  tenantId: string,
  now = new Date()
): Promise<number> {
  const { from, to } = retentionWindow(now);
  let deleted = 0;

  // 1. Stay ended before the window (check_out known and before `from`).
  const a = await db.from("pms_bookings").delete({ count: "exact" })
    .eq("tenant_id", tenantId).not("check_out", "is", null).lt("check_out", from);
  deleted += a.count ?? 0;

  // 2. No check_out recorded, but arrival is before the window.
  const b = await db.from("pms_bookings").delete({ count: "exact" })
    .eq("tenant_id", tenantId).is("check_out", null).not("check_in", "is", null).lt("check_in", from);
  deleted += b.count ?? 0;

  // 3. Arrival beyond the forward window.
  const c = await db.from("pms_bookings").delete({ count: "exact" })
    .eq("tenant_id", tenantId).not("check_in", "is", null).gt("check_in", to);
  deleted += c.count ?? 0;

  // Keep PMS-derived daily metrics on the same 16-month floor. The sync only
  // recomputes the trailing 90 days, so older rows are frozen snapshots - drop
  // the ones now outside the retention window.
  await db.from("performance_metrics").delete()
    .eq("tenant_id", tenantId).eq("source", "pms_derived").lt("metric_date", from);

  return deleted;
}

// pms_bookings is unique on (property_id, external_id), so when the PMS moves a
// booking to a different listing the upsert inserts a fresh row and the old row
// survives, double-counting the stay. After each upsert run, delete rows that
// share (tenant_id, external_id) with a just-upserted booking but sit on a
// different property_id with an older synced_at.
export async function cleanupRelocatedBookings(
  db: SupabaseClient<any, any, any>,
  tenantId: string,
  upserted: Array<{ external_id: string; property_id: string }>,
  // The synced_at written by this run; rows older than it were not touched by
  // the upsert, so any of them sharing an external_id is a stale duplicate.
  syncedAt: string
): Promise<number> {
  if (upserted.length === 0) return 0;
  const currentPropertyByExternalId = new Map(upserted.map((b) => [b.external_id, b.property_id]));
  const externalIds = [...currentPropertyByExternalId.keys()];
  let deleted = 0;
  for (let i = 0; i < externalIds.length; i += 200) {
    const { data: siblings } = await db
      .from("pms_bookings")
      .select("id, external_id, property_id")
      .eq("tenant_id", tenantId)
      .lt("synced_at", syncedAt)
      .in("external_id", externalIds.slice(i, i + 200));
    const staleIds = (siblings ?? [])
      .filter((r: { external_id: string; property_id: string }) => r.property_id !== currentPropertyByExternalId.get(r.external_id))
      .map((r: { id: string }) => r.id);
    if (staleIds.length > 0) {
      await db.from("pms_bookings").delete().in("id", staleIds);
      deleted += staleIds.length;
    }
  }
  return deleted;
}
