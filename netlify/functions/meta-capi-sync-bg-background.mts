import { createClient } from "@supabase/supabase-js";

// The Meta CAPI fan-out, moved to a background function (900s) from the
// scheduled stub (30s). THE 30s BUDGET WAS THE OUTAGE: the old scheduled
// function looped every pixel client SERIALLY inside its own invocation, so
// each run processed whatever prefix of the client list fit in 30 seconds and
// Netlify killed the rest mid-loop. Which clients got reached varied run to
// run - the staggered capi_last_sent_at stamps across clients (12:30 for one,
// 04:30 for another, 20:30 the day before for a third) are that prefix moving.
// The two heaviest fell off the end almost every run: measured 18 Aug 2026,
// Flohom frozen since 28 Jul with 103 eligible unsent direct bookings, Taberg
// Falls frozen since 7 Jul with 94 - while Meta's own side was verified
// healthy (pixels firing nightly, token live, the results route reading
// stats), no alert ever fired and nothing was stamped, because the per-client
// sync was never INVOKED for them: a killed parent looks exactly like nothing
// happened. Same trap netlify.toml documents for capacity-sweep, same fix,
// same stub -> background shape as pms-sync, site-health, asana-due-alerts
// and update-nudges.
//
// STARVED CLIENTS DRAIN FIRST: assignments are ordered by capi_last_sent_at
// ascending with nulls first, so whoever has waited longest is at the head of
// the loop. Under the 900s budget the whole list fits with room to spare; if
// anything ever slows the loop down again, the ordering makes the failure
// rotate instead of starving the same clients forever.
function getDb() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false } }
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
    .select("tenant_id, pixel_id, capi_last_sent_at")
    .not("pixel_id", "is", null)
    .eq("is_active", true)
    .order("capi_last_sent_at", { ascending: true, nullsFirst: true });

  if (!assignments?.length) {
    console.log("[meta-capi-sync-bg] No clients with Pixel ID configured");
    return new Response("ok: nothing to do", { status: 200 });
  }

  console.log(`[meta-capi-sync-bg] Sending reservations for ${assignments.length} clients, longest-starved first`);
  let ok = 0;
  let failed = 0;
  for (const { tenant_id } of assignments) {
    const startedAt = Date.now();
    try {
      const res = await fetch(`${baseUrl}/api/v1/clients/${tenant_id}/meta-capi/sync`, {
        method: "POST",
        headers: { "X-Dashboard-Session": "1", Authorization: `Bearer ${secret}` },
      });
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
