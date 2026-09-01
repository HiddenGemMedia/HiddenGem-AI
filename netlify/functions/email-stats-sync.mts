import type { Config } from "@netlify/functions";
import { createClient } from "@supabase/supabase-js";
import { NET_TIMEOUT, deadlineFetch } from "../../src/lib/net/timeout";

const STATS_API = "https://hiddengemmedia-email-copystudio-alpha.vercel.app/.netlify/functions/fetch-email-stats";

function getDb() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false }, global: { fetch: deadlineFetch(NET_TIMEOUT.bulk) } }
  );
}

/**
 * Split rows into batches whose objects all carry the SAME keys.
 *
 * supabase-js does not send a batch as written. For a bulk insert or upsert it
 * takes the UNION of every object's keys and fills the gaps with null, so a
 * key that one row omits does not stay omitted - it becomes an explicit null
 * in the statement, and ON CONFLICT DO UPDATE then writes that null over
 * whatever was stored.
 *
 * Rows here are built with conditional spreads for ctr, ctor and
 * audience_segment, so a tenant whose campaigns are only partly tagged
 * produces exactly that mixed shape. Measured against production on
 * 1 Sep 2026: 33 of 35 tenants have both segmented and unsegmented campaigns,
 * so this is the normal case, not an edge case.
 *
 * Measured rather than assumed, on a scratch table on 1 Sep 2026: two rows
 * both holding ctr, upserted in one batch where only one row carried ctr, left
 * the other row's stored 5.55 as NULL. Sent as two key-homogeneous batches,
 * the same write updated the changed metric and left 5.55 intact.
 *
 * (Asking PostgREST directly, bypassing supabase-js, instead returns
 * 400 PGRST102 "All object keys must match". That is the raw HTTP behaviour;
 * it is not what this code path hits, because the client normalizes first.)
 */
function byKeyShape<T extends Record<string, unknown>>(rows: T[]): T[][] {
  const groups = new Map<string, T[]>();
  for (const r of rows) {
    const shape = Object.keys(r).sort().join(",");
    const g = groups.get(shape);
    if (g) g.push(r);
    else groups.set(shape, [r]);
  }
  return [...groups.values()];
}

export default async function handler() {
  const apiKey = process.env.STATS_API_KEY;
  if (!apiKey) {
    console.error("[email-stats-sync] STATS_API_KEY not set");
    return;
  }

  const db = getDb();

  const { data: connections, error } = await db
    .from("ghl_connections")
    .select("tenant_id, location_id")
    .eq("is_active", true);

  if (error || !connections?.length) {
    console.log("[email-stats-sync] No active GHL connections");
    return;
  }

  console.log(`[email-stats-sync] Syncing ${connections.length} clients`);

  let totalUpserted = 0;
  let totalErrors = 0;

  for (const conn of connections) {
    try {
      // Bounded retry on transient rate-limit (429) / server (5xx) errors so a
      // blip doesn't silently drop a client's stats for the whole day.
      let res: Response | null = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        res = await fetch(`${STATS_API}?locationId=${conn.location_id}`, {
          headers: { "x-api-key": apiKey },
          signal: AbortSignal.timeout(20_000),
        });
        if (res.ok) break;
        if ((res.status === 429 || res.status >= 500) && attempt < 2) {
          const retryAfter = Number(res.headers.get("retry-after"));
          const waitMs = Math.min(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : (attempt + 1) * 1500, 15_000);
          await new Promise((r) => setTimeout(r, waitMs));
          continue;
        }
        break; // success handled above; otherwise non-retryable or out of attempts
      }

      if (!res || !res.ok) {
        console.error(`[email-stats-sync] Stats API ${res?.status ?? "no-response"} for location ${conn.location_id}`);
        totalErrors++;
        continue;
      }

      const data = await res.json() as { clients?: Array<{ campaigns?: Array<Record<string, unknown>> }> };
      const campaigns = data.clients?.[0]?.campaigns ?? [];

      if (!campaigns.length) {
        console.log(`[email-stats-sync] No campaigns for tenant ${conn.tenant_id}`);
        continue;
      }

      const now = new Date().toISOString();

      const rows = campaigns
        .filter(c => c.sentTimestamp && c.id) // skip unsent/draft campaigns and any row without a GHL id (campaign_id is NOT NULL)
        .map((c) => {
          const dateSent = new Date(c.sentTimestamp as number).toISOString().split("T")[0];
          const clickRate = (c.clickRate as number) ?? null;
          const openRate  = (c.openRate  as number) ?? null;
          const ctr  = clickRate != null ? parseFloat(clickRate.toFixed(2)) : undefined;
          const ctor = clickRate != null && openRate ? parseFloat((clickRate / openRate * 100).toFixed(2)) : undefined;
          const SEGMENT_MAP: Record<string, string> = { RE: "Recent Engagers", AC: "All Contacts", PG: "Past Guests" };
          // Require an explicit delimiter ("... | RE" or "... (AC)") AND a known
          // segment key - otherwise a name ending in an unrelated acronym would
          // get a bogus segment.
          const abbrev = (c.name as string)?.match(/[|(]\s*([A-Z]{2,4})\s*\)?\s*$/)?.[1];
          const audience_segment = abbrev && SEGMENT_MAP[abbrev] ? SEGMENT_MAP[abbrev] : undefined;
          return {
            tenant_id:        conn.tenant_id,
            location_id:      conn.location_id,
            campaign_id:      c.id as string,
            bulk_request_id:  (c.bulkRequestId as string) ?? null,
            campaign_name:    (c.name as string) ?? null,
            subject_line:     (c.subject as string) ?? "",
            date_sent:        dateSent,
            sent_timestamp:   c.sentTimestamp as number,
            ghl_status:       (c.status as string) ?? null,
            audience_size:    (c.sent as number) ?? null,
            delivered:        (c.delivered as number) ?? null,
            opened:           (c.opened as number) ?? null,
            clicked:          (c.clicked as number) ?? null,
            unsubscribed:     (c.unsubscribed as number) ?? null,
            complained:       (c.complained as number) ?? null,
            failed:           (c.failed as number) ?? null,
            open_rate:        openRate,
            click_rate:       clickRate,
            unsubscribe_rate: (c.unsubscribeRate as number) ?? null,
            bounce_rate:      (c.bounceRate as number) ?? null,
            complaint_rate:   (c.complaintRate as number) ?? null,
            reply_rate:       (c.replyRate as number) ?? null,
            email_link:       (c.previewUrl as string) ?? null,
            template_type:    (c.templateType as string) ?? null,
            synced_at:        now,
            ...(ctr              !== undefined ? { ctr }              : {}),
            ...(ctor             !== undefined ? { ctor }             : {}),
            ...(audience_segment !== undefined ? { audience_segment } : {}),
          };
        });

      // Dedup by campaign_id (last-wins) so a source id repeated within one
      // location response can't trip "ON CONFLICT DO UPDATE cannot affect row a
      // second time" (Postgres 21000) and fail the whole tenant batch.
      const byCampaign = new Map<string, (typeof rows)[number]>();
      for (const r of rows) byCampaign.set(r.campaign_id, r);
      const deduped = [...byCampaign.values()];

      // Two-step write so date_sent / sent_timestamp / audience_segment are
      // captured on first sync and never touched again, while every metric
      // keeps refreshing on every run:
      //
      // 1. Plain insert, ON CONFLICT DO NOTHING - only rows that don't exist
      //    yet get written, with the full first-seen payload (including the
      //    frozen fields). Existing rows are left completely untouched here.
      // 2. Upsert containing ONLY the metric columns (+ the conflict key) -
      //    date_sent/sent_timestamp/audience_segment are simply absent from
      //    this payload, so Postgres's ON CONFLICT DO UPDATE SET never
      //    mentions them and their stored value survives every later sync.
      //
      // Step 1 needs no key-homogeneity care even though the client null-fills
      // it: ON CONFLICT DO NOTHING never updates, so those nulls only ever land
      // on rows being created, where there was nothing to overwrite. Step 2 is
      // the one that updates, and it carries the guard from 49aec66 - see the
      // comment above the batching there.
      const { error: insertErr } = await db
        .from("ghl_email_campaigns")
        .upsert(deduped, { onConflict: "tenant_id,campaign_id", ignoreDuplicates: true });

      if (insertErr) {
        console.error(`[email-stats-sync] Insert error for tenant ${conn.tenant_id}:`, insertErr.message);
        totalErrors++;
        continue;
      }

      const metricsOnly = deduped.map((r) => ({
        tenant_id:        r.tenant_id,
        campaign_id:      r.campaign_id,
        ghl_status:       r.ghl_status,
        audience_size:    r.audience_size,
        delivered:        r.delivered,
        opened:           r.opened,
        clicked:          r.clicked,
        unsubscribed:     r.unsubscribed,
        complained:       r.complained,
        failed:           r.failed,
        open_rate:        r.open_rate,
        click_rate:       r.click_rate,
        unsubscribe_rate: r.unsubscribe_rate,
        bounce_rate:      r.bounce_rate,
        complaint_rate:   r.complaint_rate,
        reply_rate:       r.reply_rate,
        email_link:       r.email_link,
        synced_at:        r.synced_at,
        ...("ctr"  in r ? { ctr:  r.ctr }  : {}),
        ...("ctor" in r ? { ctor: r.ctor } : {}),
      }));

      // THE GUARD FROM 49aec66 ("email sync: stop blanking saved segment and
      // CTOR"), carried across this rewrite. It landed 10 Aug 2026, one day
      // after this branch was cut, so its absence here was never a deliberate
      // removal - it simply was not on the branch to bring forward.
      //
      // This is the step that needs it: it is the ON CONFLICT DO UPDATE, and
      // one tagged campaign in the batch is enough to null the stored ctr and
      // ctor of every untagged campaign beside it. See byKeyShape above for the
      // mechanism and the measurement.
      //
      // The frozen columns are safe here for a different reason: date_sent,
      // sent_timestamp and audience_segment are absent from metricsOnly
      // entirely, so they are in no row's key set, the union never contains
      // them, and the statement never names them.
      const metricBatches = byKeyShape(metricsOnly as unknown as Record<string, unknown>[]);
      let metricsErr: { message: string } | null = null;
      for (const batch of metricBatches) {
        const { error } = await db
          .from("ghl_email_campaigns")
          .upsert(batch as unknown as typeof metricsOnly, { onConflict: "tenant_id,campaign_id" });
        if (error) { metricsErr = error; break; }
      }

      if (metricsErr) {
        console.error(`[email-stats-sync] Metrics update error for tenant ${conn.tenant_id}:`, metricsErr.message);
        totalErrors++;
      } else {
        console.log(`[email-stats-sync] Synced ${deduped.length} campaigns for tenant ${conn.tenant_id} (${metricBatches.length} key-shape batch(es))`);
        totalUpserted += deduped.length;
      }
    } catch (err) {
      console.error(`[email-stats-sync] Error for tenant ${conn.tenant_id}:`, err);
      totalErrors++;
    }
  }

  console.log(`[email-stats-sync] Done — ${totalUpserted} upserted, ${totalErrors} errors`);
}

export const config: Config = {
  schedule: "0 9 * * *", // 9 AM UTC daily
};
