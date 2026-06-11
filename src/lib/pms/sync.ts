import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Shared post-upsert cleanup for the PMS booking sync paths
 * (netlify/functions/pms-sync-bg-background.mts and the local-dev fallback in
 * src/app/api/v1/pms/sync/route.ts).
 */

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
