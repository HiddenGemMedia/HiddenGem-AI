import { NextRequest } from "next/server";
import { validateApiKey } from "@/lib/api/auth";
import { error, ok } from "@/lib/api/response";
import { getServiceClient } from "@/lib/supabase/service";
import { invalidatePropertyCache } from "@/lib/pms/property-filter";
import { invalidateDataCache, revintCacheKey, leaderboardCacheKey, couponsCacheKey , pricingCacheKey } from "@/lib/data-cache";
import { displayPropertyName } from "@/lib/pms/property-name";
import { extractGuestData } from "@/lib/meta/guest-data";
import { NET_TIMEOUT, withDeadline } from "@/lib/net/timeout";

// Booking-created timestamp, normalized across per-PMS field names by the same
// extractor CAPI uses. Feeds lead-time and pickup metrics in revenue_snapshots.
function bookedAtIso(raw: unknown): string | null {
  const ts = extractGuestData((raw ?? {}) as Record<string, unknown>).reservationTs;
  return ts ? new Date(ts * 1000).toISOString() : null;
}

export async function POST(req: NextRequest) {
  const isDashboard = req.headers.get("X-Dashboard-Session") === "1";
  let tenantId: string;

  // full=true re-fetches a whole window instead of the incremental "since
  // last sync" delta. Needed to backfill history after property rows were
  // recreated (their bookings cascade-delete and the incremental sync never
  // re-imports bookings the PMS hasn't touched since). Optional from/to
  // narrow the backfill window - a full retention-window fetch on a large
  // account can exceed the background function's 15-minute budget, and the
  // sync only writes after the whole fetch completes.
  let full = false;
  let fullFrom: string | undefined;
  let fullTo: string | undefined;
  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

  if (isDashboard) {
    let body: { tenant_id?: string; full?: boolean; from?: string; to?: string };
    try { body = await req.json(); } catch { body = {}; }
    if (!body.tenant_id) return error("UNAUTHORIZED", "tenant_id required for dashboard session");
    tenantId = body.tenant_id;
    full = body.full === true;
    if (full && body.from && DATE_RE.test(body.from)) fullFrom = body.from;
    if (full && body.to && DATE_RE.test(body.to)) fullTo = body.to;
  } else {
    const auth = await validateApiKey(req);
    if (!auth) return error("UNAUTHORIZED", "Invalid or missing API key");
    tenantId = auth.tenantId;
  }

  const db = getServiceClient();

  const { data: connections } = await db
    .from("pms_connections")
    .select("id, provider, credentials, last_sync_at, sync_status, created_at")
    .eq("tenant_id", tenantId)
    .eq("is_active", true);

  if (!connections?.length) {
    return ok({ started: false, message: "No active PMS connections" });
  }

  // Lock if running within the last 20 minutes.
  // For first-ever syncs (last_sync_at is null), use created_at as the start time
  // so a stuck first sync doesn't prevent any retry after the window expires.
  const LOCK_WINDOW_MS = 20 * 60 * 1000;
  const alreadyRunning = connections.some((c) => {
    if (c.sync_status !== "running") return false;
    const startTime = c.last_sync_at ?? c.created_at;
    return startTime ? Date.now() - new Date(startTime).getTime() < LOCK_WINDOW_MS : false;
  });
  if (alreadyRunning) {
    return ok({ started: false, message: "Sync already in progress" });
  }

  // Mark all connections as running immediately
  await db
    .from("pms_connections")
    .update({ sync_status: "running" })
    .in("id", connections.map((c) => c.id));

  // Fire the Netlify background function - runs up to 15 min, not subject to serverless timeout.
  // Only attempt this in a real Netlify environment; localhost would 404 and mark all connections as error.
  const siteUrl = process.env.URL ?? process.env.NEXT_PUBLIC_SITE_URL;
  const cronSecret = process.env.CRON_SECRET;
  const isNetlify = !!process.env.NETLIFY || (!!siteUrl && !siteUrl.includes("localhost") && !siteUrl.includes("127.0.0.1"));

  if (isNetlify && siteUrl && cronSecret) {
    const connIds = connections.map((c) => c.id);
    fetch(`${siteUrl}/.netlify/functions/pms-sync-bg-background`, withDeadline({
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${cronSecret}`,
      },
      body: JSON.stringify({ tenant_id: tenantId, connection_ids: connIds, full, from: fullFrom, to: fullTo }),
    }, NET_TIMEOUT.interactive)).then(async (bgRes) => {
      if (!bgRes.ok) {
        const text = await bgRes.text().catch(() => "");
        console.error(`[pms/sync] Background function returned ${bgRes.status}: ${text.slice(0, 200)}`);
        await db.from("pms_connections").update({ sync_status: "error" }).in("id", connIds);
      }
    }).catch(async (err) => {
      console.error("[pms/sync] Failed to invoke background function:", err);
      await db.from("pms_connections").update({ sync_status: "error" }).in("id", connIds);
    });
  } else {
    // Local dev fallback - runs inline (no 15-min limit needed locally)
    const { after } = await import("next/server");
    const { createPMSAdapter } = await import("@/lib/pms/factory");
    const { cleanupRelocatedBookings, prunePmsBookings, retentionWindow } = await import("@/lib/pms/sync");
    const { dispatchWebhook } = await import("@/lib/webhooks/dispatcher");
    const { decryptCredentials } = await import("@/lib/crypto/credentials");
    type PMSProvider = import("@/lib/pms/adapter").PMSProvider;

    after(async () => {
      let totalProperties = 0, totalBookings = 0;
      for (const conn of connections) {
        try {
          const credentials = await decryptCredentials(conn.credentials);
          const adapter = createPMSAdapter(conn.provider as PMSProvider, credentials);
          const properties = await adapter.fetchProperties();
          if (properties.length > 0) {
            // One timestamp for the whole run, so the prune below can reliably
            // tell "touched this run" from "no longer in the account".
            const propSyncedAt = new Date().toISOString();
            const propRows = properties.map((p) => ({
              tenant_id: tenantId, connection_id: conn.id, external_id: p.externalId,
              name: displayPropertyName(p.name, p.address), address: p.address as unknown as import("@/types/database").Json, bedrooms: p.bedrooms, bathrooms: p.bathrooms,
              amenities: p.amenities, base_price: p.basePrice, currency: p.currency,
              is_active: p.isActive ?? true,
              raw_data: p.rawData as unknown as import("@/types/database").Json,
              synced_at: propSyncedAt,
            }));
            for (let i = 0; i < propRows.length; i += 100) {
              await db.from("pms_properties").upsert(propRows.slice(i, i + 100), { onConflict: "connection_id,external_id" });
            }
            totalProperties += properties.length;

            // Prune properties that vanished from the account. The upsert just
            // stamped every CURRENT listing with propSyncedAt; any property on
            // this connection with an OLDER synced_at is no longer returned by
            // the PMS (e.g. the credentials were pointed at a different account),
            // so remove it and its bookings to stop stale data stacking up.
            //
            // SAFETY: some PMS listing endpoints return PARTIAL sets between
            // calls (observed on Guesty: 215 -> 133 -> 47 -> 215 within hours).
            // A partial fetch must never cascade into deleting booking history:
            // prune only when this run covered >= 90% of stored properties AND
            // drops no more than 20% (small accounts: at most 3).
            const { data: stale } = await db
              .from("pms_properties")
              .select("id")
              .eq("connection_id", conn.id)
              .lt("synced_at", propSyncedAt);
            const staleIds = (stale ?? []).map((p) => p.id);
            if (staleIds.length > 0) {
              const storedCount = staleIds.length + properties.length;
              const pruneSafe =
                properties.length >= storedCount * 0.9 &&
                staleIds.length <= Math.max(3, Math.floor(storedCount * 0.2));
              if (!pruneSafe) {
                console.warn(
                  `[pms/sync] connection ${conn.id}: SKIPPED pruning ${staleIds.length} properties - ` +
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
                console.warn(`[pms/sync] connection ${conn.id}: pruned ${staleIds.length} stale properties no longer in the account (and their bookings)`);
              }
            }
          }
          const { data: storedProps } = await db.from("pms_properties").select("id, external_id").eq("tenant_id", tenantId).limit(5000);
          const propIdMap: Record<string, string> = Object.fromEntries((storedProps ?? []).map((p) => [p.external_id, p.id]));
          const window = retentionWindow();
          const bookings = await adapter.fetchBookings(
            conn.last_sync_at && !full
              ? { since: conn.last_sync_at }
              : { from: fullFrom ?? window.from, to: fullTo ?? window.to }
          );
          if (bookings.length > 0) {
            const bookingSyncedAt = new Date().toISOString();
            const bookingRows = bookings.filter((b) => propIdMap[b.propertyExternalId]).map((b) => ({
              tenant_id: tenantId, property_id: propIdMap[b.propertyExternalId], external_id: b.externalId,
              status: b.status, check_in: b.checkIn || null, check_out: b.checkOut || null,
              guests: b.guests, total_revenue: b.totalRevenue, platform: b.platform,
              booked_at: bookedAtIso(b.rawData),
              raw_data: b.rawData as unknown as import("@/types/database").Json,
              synced_at: bookingSyncedAt,
            }));
            // booked_at (migration 00069) may not exist yet - retry without it so
            // a not-yet-run migration can never break the sync (capi_enabled pattern).
            let bookedAtSupported = true;
            for (let i = 0; i < bookingRows.length; i += 100) {
              const chunk = bookingRows.slice(i, i + 100);
              const payload = bookedAtSupported ? chunk : chunk.map(({ booked_at: _drop, ...r }) => r);
              let { error: upErr } = await db.from("pms_bookings").upsert(payload, { onConflict: "property_id,external_id" });
              if (upErr && bookedAtSupported && /booked_at/i.test(upErr.message)) {
                bookedAtSupported = false;
                console.warn("[pms/sync] booked_at column missing (migration 00069 not applied) - retrying without it");
                ({ error: upErr } = await db.from("pms_bookings").upsert(chunk.map(({ booked_at: _drop, ...r }) => r), { onConflict: "property_id,external_id" }));
              }
              // Unrecovered failures throw: the catch marks the sync errored and
              // last_sync_at is not advanced, preserving the incremental window.
              if (upErr) throw new Error(`booking upsert failed: ${upErr.message}`);
            }
            await cleanupRelocatedBookings(db, tenantId, bookingRows, bookingSyncedAt);
            totalBookings += bookingRows.length;
          }
          // Enforce the retention window (16mo back / 24mo forward)
          await prunePmsBookings(db, tenantId);
          // Derived metrics: daily for last 90 days, 3 batches of 30
          try {
            const metricsNow = new Date();
            const metricDates: string[] = [];
            for (let d = 0; d < 90; d++) {
              const dt = new Date(metricsNow);
              dt.setDate(dt.getDate() - d);
              metricDates.push(dt.toISOString().split("T")[0]);
            }
            for (let i = 0; i < metricDates.length; i += 30) {
              await Promise.all(
                metricDates.slice(i, i + 30).map((date) =>
                  db.rpc("upsert_pms_derived_metrics", { p_tenant_id: tenantId, p_date: date }).then(() => {}, () => {})
                )
              );
            }
          } catch { /* metric errors don't fail the sync */ }
          await db.from("pms_connections").update({ sync_status: "idle", last_sync_at: new Date().toISOString(), last_error: null }).eq("id", conn.id);
        } catch (err) {
          console.error(`[pms/sync] connection ${conn.id}:`, err);
          await db.from("pms_connections").update({ sync_status: "error" }).eq("id", conn.id);
        }
      }
      invalidatePropertyCache(tenantId); // new properties may have been synced
      // Fresh bookings -> drop cached reads so they recompute immediately
      await invalidateDataCache(revintCacheKey(tenantId), leaderboardCacheKey(), couponsCacheKey(tenantId), pricingCacheKey(tenantId));
      await dispatchWebhook(tenantId, "sync.pms.finished", { properties: totalProperties, bookings: totalBookings }).catch(() => {});
    });
  }

  return ok({ started: true });
}
