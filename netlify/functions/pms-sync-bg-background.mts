import type { Config } from "@netlify/functions";
import { createClient } from "@supabase/supabase-js";
import { createPMSAdapter } from "../../src/lib/pms/factory";
import { cleanupRelocatedBookings, prunePmsBookings, retentionWindow } from "../../src/lib/pms/sync";
import { displayPropertyName } from "../../src/lib/pms/property-name";
import type { PMSProvider } from "../../src/lib/pms/adapter";
import { decryptCredentials } from "../../src/lib/crypto/credentials";
import { sanitizeSyncError } from "../../src/lib/pms/sanitize-error";
import { extractGuestData } from "../../src/lib/meta/guest-data";
import { invalidateDataCache, revintCacheKey, leaderboardCacheKey, couponsCacheKey, pricingCacheKey } from "../../src/lib/data-cache";
import { getCouponReport } from "../../src/lib/revenue/coupons";
import { NET_TIMEOUT, deadlineFetch } from "../../src/lib/net/timeout";

// Booking-created timestamp, normalized across per-PMS field names by the same
// extractor CAPI uses. Feeds lead-time and pickup metrics in revenue_snapshots.
function bookedAtIso(raw: unknown): string | null {
  const ts = extractGuestData((raw ?? {}) as Record<string, unknown>).reservationTs;
  return ts ? new Date(ts * 1000).toISOString() : null;
}

function getDb() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false }, global: { fetch: deadlineFetch(NET_TIMEOUT.bulk) } }
  );
}

export default async function handler(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("Unauthorized", { status: 401 });
  }

  let body: { tenant_id: string; connection_ids: string[]; full?: boolean; from?: string; to?: string };
  try {
    body = await req.json();
  } catch {
    return new Response("Invalid JSON", { status: 400 });
  }

  const { tenant_id: tenantId, connection_ids: connectionIds, full = false, from: fullFrom, to: fullTo } = body;
  if (!tenantId || !connectionIds?.length) {
    return new Response("Missing tenant_id or connection_ids", { status: 400 });
  }

  const db = getDb();

  const { data: connections } = await db
    .from("pms_connections")
    .select("id, provider, credentials, last_sync_at, sync_status")
    .in("id", connectionIds);

  if (!connections?.length) return new Response("No connections found", { status: 404 });

  for (const conn of connections) {
    try {
      const credentials = await decryptCredentials(conn.credentials);
      const adapter = createPMSAdapter(conn.provider as PMSProvider, credentials);

      // ── Properties ────────────────────────────────────────────────
      const properties = await adapter.fetchProperties();
      if (properties.length > 0) {
        // One timestamp for the whole run so the prune below can tell
        // "touched this run" from "no longer in the account".
        const propSyncedAt = new Date().toISOString();
        const propRows = properties.map((p) => ({
          tenant_id: tenantId,
          connection_id: conn.id,
          external_id: p.externalId,
          name: displayPropertyName(p.name, p.address),
          address: p.address as unknown as import("../../src/types/database").Json,
          bedrooms: p.bedrooms,
          bathrooms: p.bathrooms,
          amenities: p.amenities,
          base_price: p.basePrice,
          currency: p.currency,
          is_active: p.isActive ?? true,
          raw_data: p.rawData as unknown as import("../../src/types/database").Json,
          synced_at: propSyncedAt,
        }));
        for (let i = 0; i < propRows.length; i += 100) {
          await db
            .from("pms_properties")
            .upsert(propRows.slice(i, i + 100), { onConflict: "connection_id,external_id" });
        }

        // Prune properties that vanished from the account (e.g. credentials
        // repointed at a different PMS account). Every CURRENT listing was just
        // stamped with propSyncedAt; any property on this connection with an
        // older synced_at is gone from the account, so remove it + its bookings
        // so stale data can't stack up.
        //
        // SAFETY: some PMS listing endpoints return PARTIAL sets between calls
        // (observed on Guesty: 215 -> 133 -> 47 -> 215 listings on one account
        // within hours). A partial fetch must never cascade into deleting
        // booking history, so prune only when this run looks complete: it must
        // cover >= 90% of what we have stored AND drop no more than 20% of
        // stored properties (small accounts: at most 3). Otherwise skip and
        // log - a genuinely removed listing gets pruned by a later full fetch.
        const { data: stale } = await db
          .from("pms_properties")
          .select("id")
          .eq("connection_id", conn.id)
          .lt("synced_at", propSyncedAt);
        const staleIds = (stale ?? []).map((p: { id: string }) => p.id);
        if (staleIds.length > 0) {
          const storedCount = staleIds.length + properties.length;
          const pruneSafe =
            properties.length >= storedCount * 0.9 &&
            staleIds.length <= Math.max(3, Math.floor(storedCount * 0.2));
          if (!pruneSafe) {
            console.warn(
              `[pms-sync-bg] connection ${conn.id}: SKIPPED pruning ${staleIds.length} properties - ` +
                `fetch returned ${properties.length}/${storedCount} stored properties and looks partial; ` +
                `refusing to delete booking history on an incomplete listing fetch`
            );
          } else {
            for (let i = 0; i < staleIds.length; i += 100) {
              await db.from("pms_bookings").delete().in("property_id", staleIds.slice(i, i + 100));
            }
            for (let i = 0; i < staleIds.length; i += 100) {
              await db.from("pms_properties").delete().in("id", staleIds.slice(i, i + 100));
            }
            console.warn(`[pms-sync-bg] connection ${conn.id}: pruned ${staleIds.length} stale properties no longer in the account (and their bookings)`);
          }
        }
      }

      // Build external_id → internal UUID map in one query
      const { data: storedProps } = await db
        .from("pms_properties")
        .select("id, external_id")
        .eq("tenant_id", tenantId)
        .limit(5000);
      const propIdMap: Record<string, string> = Object.fromEntries(
        (storedProps ?? []).map((p: { id: string; external_id: string }) => [p.external_id, p.id])
      );

      // ── Bookings ───────────────────────────────────────────────────
      // First sync fetches exactly the retention window so stored data matches
      // intent; later syncs fetch incrementally by modification time.
      // full=true forces the window fetch to backfill history (e.g. after
      // property rows were recreated and their bookings cascade-deleted).
      const window = retentionWindow();
      const bookings = await adapter.fetchBookings(
        conn.last_sync_at && !full
          ? { since: conn.last_sync_at }
          : { from: (full && fullFrom) || window.from, to: (full && fullTo) || window.to }
      );
      console.log(`[pms-sync-bg] ${conn.provider} ${conn.id} - fetched ${bookings.length} bookings`);

      if (bookings.length > 0) {
        const unmatched = bookings.filter((b) => !propIdMap[b.propertyExternalId]);
        if (unmatched.length > 0) {
          const sample = [...new Set(unmatched.slice(0, 5).map((b) => b.propertyExternalId))];
          console.warn(`[pms-sync-bg] ${conn.provider} - ${unmatched.length}/${bookings.length} bookings have unmatched propertyExternalId. Sample: ${sample.join(", ")}`);
        }
        const bookingSyncedAt = new Date().toISOString();
        const bookingRows = bookings
          .filter((b) => propIdMap[b.propertyExternalId])
          .map((b) => ({
            tenant_id: tenantId,
            property_id: propIdMap[b.propertyExternalId],
            external_id: b.externalId,
            status: b.status,
            check_in: b.checkIn || null,
            check_out: b.checkOut || null,
            guests: b.guests,
            total_revenue: b.totalRevenue,
            platform: b.platform,
            booked_at: bookedAtIso(b.rawData),
            raw_data: b.rawData as unknown as import("../../src/types/database").Json,
            synced_at: bookingSyncedAt,
          }));
        // booked_at (migration 00069) may not exist yet in prod - migrations are
        // applied by hand. If the column is missing, retry the chunk without it
        // so a not-yet-run migration can never break the booking sync (same
        // fallback pattern as capi_enabled).
        let bookedAtSupported = true;
        for (let i = 0; i < bookingRows.length; i += 100) {
          const chunk = bookingRows.slice(i, i + 100);
          const payload = bookedAtSupported ? chunk : chunk.map(({ booked_at: _drop, ...r }) => r);
          let { error: upErr } = await db
            .from("pms_bookings")
            .upsert(payload, { onConflict: "property_id,external_id" });
          if (upErr && bookedAtSupported && /booked_at/i.test(upErr.message)) {
            bookedAtSupported = false;
            console.warn("[pms-sync-bg] booked_at column missing (migration 00069 not applied) - retrying without it");
            ({ error: upErr } = await db
              .from("pms_bookings")
              .upsert(chunk.map(({ booked_at: _drop, ...r }) => r), { onConflict: "property_id,external_id" }));
          }
          // Any unrecovered failure must THROW: the per-connection catch marks the
          // sync errored and last_sync_at is NOT advanced, so the incremental
          // window is preserved and cleanupRelocatedBookings (which deletes old
          // rows of relocated bookings) never runs against unwritten data.
          if (upErr) throw new Error(`booking upsert failed: ${upErr.message}`);
        }
        const staleRemoved = await cleanupRelocatedBookings(db, tenantId, bookingRows, bookingSyncedAt);
        if (staleRemoved > 0) {
          console.log(`[pms-sync-bg] ${conn.provider} - removed ${staleRemoved} stale rows left by property reassignment`);
        }
      }

      // Enforce the retention window (16mo back / 24mo forward) every run.
      {
        const pruned = await prunePmsBookings(db, tenantId);
        if (pruned > 0) console.log(`[pms-sync-bg] ${conn.provider} - pruned ${pruned} bookings outside the retention window`);
      }

      // ── Derived metrics: daily for last 90 days only ─────────────────
      // Run in 3 batches of 30 (was 14 batches of 10 + 45 historical months).
      // Historical monthly metrics removed - nothing reads further than 90 days back.
      try {
        const metricsNow = new Date();
        const metricDates: string[] = [];
        for (let d = 0; d < 90; d++) {
          const dt = new Date(metricsNow);
          dt.setDate(dt.getDate() - d);
          metricDates.push(dt.toISOString().split("T")[0]);
        }
        let metricErrors = 0;
        for (let i = 0; i < metricDates.length; i += 30) {
          await Promise.all(
            metricDates.slice(i, i + 30).map((date) =>
              db
                .rpc("upsert_pms_derived_metrics", { p_tenant_id: tenantId, p_date: date })
                .then(
                  () => {},
                  (err) => { metricErrors++; if (metricErrors <= 3) console.error("[pms-sync-bg] metric RPC failed for", date, err); }
                )
            )
          );
        }
        if (metricErrors > 0) console.warn(`[pms-sync-bg] ${metricErrors} metric dates failed for tenant ${tenantId}`);
      } catch (metricErr) {
        console.error("[pms-sync-bg] metric loop threw unexpectedly:", metricErr);
      }

      await db
        .from("pms_connections")
        // Clear last_error: a stale failure message reads as a live outage to
        // the admin UI and to Jarvis
        .update({ sync_status: "idle", last_sync_at: new Date().toISOString(), last_error: null })
        .eq("id", conn.id);

      console.log(`[pms-sync-bg] ${conn.provider} connection ${conn.id} - OK`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[pms-sync-bg] ${conn.provider} connection ${conn.id} - FAILED:`, msg);
      await db
        .from("pms_connections")
        .update({ sync_status: "error", last_error: sanitizeSyncError(msg) })
        .eq("id", conn.id);
    }
  }

  // Fresh bookings/derived metrics for this tenant -> drop cached reads so the
  // next dashboard request recomputes. Best-effort; never fails the sync.
  await invalidateDataCache(revintCacheKey(tenantId), leaderboardCacheKey(), couponsCacheKey(tenantId), pricingCacheKey(tenantId));
  // Re-warm the coupon report so the leaderboard's fleet-wide peek stays
  // populated between syncs. Best-effort; never fails the sync.
  await getCouponReport(tenantId).catch(() => null);

  return new Response("OK");
}

export const config: Config = {};
