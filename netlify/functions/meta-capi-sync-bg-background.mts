import { createClient } from "@supabase/supabase-js";
import { NET_TIMEOUT, deadlineFetch, withDeadline } from "../../src/lib/net/timeout";

// The Meta CAPI fan-out: one POST per enabled pixel client to the sync route,
// which owns all send logic and stamps per batch.
//
// ── A CORRECTION LIVES HERE (18 Aug 2026) ──────────────────────────────────
// This file's first version told an outage story that was WRONG. Two clients'
// capi_last_sent_at stamps were frozen weeks back with eligible bookings
// unstamped, and that was read as the 30s scheduled-function budget killing a
// serial loop mid-list - a real trap netlify.toml documents for capacity-sweep.
// The actual cause was the per-client kill switch: capi_enabled = false
// (migration 00065), which the sync route honours BEFORE stamping anything, so
// a paused client is byte-identical to a never-invoked one from the database
// side. The frozen dates were the dates somebody turned each client off.
// Verified: with the four paused clients excluded, every enabled client has
// ZERO eligible unsent bookings - the pipeline was never behind.
//
// The stub -> background shape is kept anyway: it is the repo's established
// idiom for serial fan-outs (pms-sync, site-health, asana-due-alerts,
// update-nudges, capacity-sweep), and a ~20-client serial loop inside a 30s
// scheduled window has no headroom the day a client gets slow. That is a
// margin argument, not an outage claim.
//
// PAUSED CLIENTS ARE NOT INVOKED. The route would refuse them anyway; skipping
// them here keeps the log honest (a "sent=0" line for a paused client reads
// like a problem) and keeps the longest-starved-first ordering meaningful -
// paused clients otherwise sit at the head of every run forever. The filter
// tolerates the column being absent (or() with is.null) for the same reason
// the route's fallback does: migrations here are applied by hand.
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
  const baseUrl = process.env.URL || process.env.NEXT_PUBLIC_SITE_URL;
  if (!baseUrl) {
    console.error("[meta-capi-sync-bg] Missing URL env var");
    return new Response("Missing URL", { status: 500 });
  }

  const db = getDb();
  const { data: assignments } = await db
    .from("meta_client_assignments")
    .select("tenant_id, pixel_id, capi_last_sent_at, capi_enabled")
    .not("pixel_id", "is", null)
    .eq("is_active", true)
    .or("capi_enabled.is.null,capi_enabled.eq.true")
    .order("capi_last_sent_at", { ascending: true, nullsFirst: true });

  if (!assignments?.length) {
    console.log("[meta-capi-sync-bg] No enabled clients with a Pixel ID");
    return new Response("ok: nothing to do", { status: 200 });
  }

  console.log(`[meta-capi-sync-bg] Sending reservations for ${assignments.length} enabled clients, oldest stamp first`);
  let ok = 0;
  let failed = 0;
  for (const { tenant_id } of assignments) {
    const startedAt = Date.now();
    try {
      const res = await fetch(`${baseUrl}/api/v1/clients/${tenant_id}/meta-capi/sync`, withDeadline({
        method: "POST",
        headers: { "X-Dashboard-Session": "1", Authorization: `Bearer ${secret}` },
      }, NET_TIMEOUT.job));
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        failed++;
        console.error(`[meta-capi-sync-bg] tenant=${tenant_id} failed:`, body);
      } else {
        ok++;
        console.log(
          `[meta-capi-sync-bg] tenant=${tenant_id} sent=${body.sent ?? 0} events in ${Date.now() - startedAt}ms`
        );
      }
    } catch (err) {
      failed++;
      console.error(`[meta-capi-sync-bg] tenant=${tenant_id} error:`, err);
    }
  }
  console.log(`[meta-capi-sync-bg] done: ${ok} ok, ${failed} failed of ${assignments.length}`);
  return new Response(`ok: ${ok}/${assignments.length}`, { status: 200 });
}
