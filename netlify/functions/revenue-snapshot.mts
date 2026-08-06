import type { Config } from "@netlify/functions";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "../../src/types/database";
import { computeAndStoreSnapshot, weekStartOf } from "../../src/lib/revenue/snapshot";
import { getCouponReport } from "../../src/lib/revenue/coupons";
import { invalidateDataCache, revintCacheKey, revAnalysisCacheKey } from "../../src/lib/data-cache";

function getDb() {
  return createClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false } }
  );
}

// Revenue Intelligence: one snapshot row per PMS-connected tenant per week. Runs
// Mondays after the 4-hour PMS/Meta syncs, so it captures settled data. A
// failed tenant never aborts the fleet; re-runs are idempotent (upsert on
// tenant_id + week_start). If migration 00069 has not been applied yet, every
// tenant errors with a missing-table message and the run is a no-op.
export default async function handler() {
  const db = getDb();
  const week = weekStartOf();

  const { data: connections, error } = await db
    .from("pms_connections")
    .select("tenant_id")
    .eq("is_active", true);

  if (error || !connections?.length) {
    console.log("[revenue-snapshot] no active PMS connections", error?.message ?? "");
    return;
  }

  const tenantIds = [...new Set(connections.map((c) => c.tenant_id))];
  console.log(`[revenue-snapshot] week ${week}: ${tenantIds.length} tenants`);

  let stored = 0, skipped = 0, failed = 0;
  for (const tenantId of tenantIds) {
    try {
      const res = await computeAndStoreSnapshot(db, tenantId, week);
      if (res.stored) {
        stored++;
        // New snapshot changes the cached revenue-intelligence response (signal
        // block) AND makes Jarvis's cached weekly read stale - drop both keys so
        // the next page view recomputes and rewrites them. Best-effort.
        await invalidateDataCache(revintCacheKey(tenantId), revAnalysisCacheKey(tenantId));
        // Re-warm the coupon report (the PMS sync invalidates it; warming here
        // keeps the leaderboard's fleet-wide peek populated). Best-effort.
        await getCouponReport(tenantId).catch(() => null);
      } else {
        skipped++;
        console.log(`[revenue-snapshot] tenant ${tenantId} skipped: ${res.reason}`);
      }
    } catch (err) {
      failed++;
      console.error(`[revenue-snapshot] tenant ${tenantId} FAILED:`, err instanceof Error ? err.message : err);
    }
  }

  console.log(`[revenue-snapshot] done - ${stored} stored, ${skipped} skipped, ${failed} failed`);
}

export const config: Config = {
  schedule: "30 10 * * 1", // Mondays 10:30 UTC, after the 08:00/08:30 sync wave
};
