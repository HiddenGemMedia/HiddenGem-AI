import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase/service";
import { isSuperPlus } from "@/lib/roles";
import { invalidateDataCache, leaderboardCacheKey } from "@/lib/data-cache";

// One-time cleanup: after the live ROI generator was disabled (2026-07), the
// generator's rows for (tenant, campaign_type, month) combos the sheet doesn't
// have were left behind in ads_roi (the auto-purge was intentionally removed as
// unsafe). Those leftovers surface as phantom "new_leads" rows and skew
// avg_booking_value on the Campaigns page.
//
// Discriminator (verified live): every real sheet row is refreshed to the LATEST
// sheet-sync timestamp on each run, so any row with synced_at OLDER than the max
// synced_at is a stale leftover the sheet no longer produces. The generator is
// off, so this set is fixed and won't regrow.
//
// Safe by construction: DRY-RUN by default (returns exactly what it would delete);
// deletes only with { confirm: true }; never deletes rows at the max synced_at
// (the current sheet data) or rows synced within the last hour (guards against an
// in-progress sheet sync). Super-admin / cron only.

export const runtime = "nodejs";

function isCronCaller(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  return !!secret && req.headers.get("authorization") === `Bearer ${secret}`;
}

export async function POST(req: NextRequest) {
  if (!isCronCaller(req) && !(await isSuperPlus(req))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: { confirm?: boolean } = {};
  try { body = await req.json(); } catch { /* dry-run default */ }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = getServiceClient() as any;

  // Latest sheet-sync timestamp = the freshest data; anything older is stale.
  const { data: newest, error: maxErr } = await db
    .from("ads_roi").select("synced_at").order("synced_at", { ascending: false }).limit(1).maybeSingle();
  if (maxErr) return NextResponse.json({ error: maxErr.message }, { status: 500 });
  const maxSyncedAt: string | null = newest?.synced_at ?? null;
  if (!maxSyncedAt) return NextResponse.json({ error: "no ads_roi rows" }, { status: 404 });

  // Guard: never touch rows synced in the last hour (an in-progress sync could
  // still be stamping current rows). Stale generator rows are days old.
  const oneHourAgo = new Date(Date.now() - 3600_000).toISOString();
  const cutoff = maxSyncedAt < oneHourAgo ? maxSyncedAt : oneHourAgo;

  // Rows that would be purged: synced_at strictly older than the latest data.
  const { data: candidates, error: selErr } = await db
    .from("ads_roi")
    .select("id, tenant_id, campaign_type, month, spend, ad_revenue, synced_at")
    .lt("synced_at", cutoff);
  if (selErr) return NextResponse.json({ error: selErr.message }, { status: 500 });

  const rows = (candidates ?? []) as Array<Record<string, unknown>>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const byType: Record<string, number> = {};
  const bySynced: Record<string, number> = {};
  for (const r of rows) {
    byType[String(r.campaign_type)] = (byType[String(r.campaign_type)] ?? 0) + 1;
    bySynced[String(r.synced_at).slice(0, 16)] = (bySynced[String(r.synced_at).slice(0, 16)] ?? 0) + 1;
  }

  if (body.confirm !== true) {
    return NextResponse.json({
      dry_run: true,
      latest_synced_at: maxSyncedAt,
      cutoff,
      would_delete: rows.length,
      by_campaign_type: byType,
      by_synced_at: bySynced,
      sample: rows.slice(0, 10).map((r) => ({ campaign_type: r.campaign_type, month: String(r.month).slice(0, 7), spend: r.spend, ad_revenue: r.ad_revenue, synced_at: r.synced_at })),
      note: "DRY RUN — re-POST with { \"confirm\": true } to delete these rows.",
    });
  }

  // Delete by id in batches.
  const ids = rows.map((r) => String(r.id));
  let deleted = 0;
  for (let i = 0; i < ids.length; i += 200) {
    const { error: delErr, count } = await db
      .from("ads_roi").delete({ count: "exact" }).in("id", ids.slice(i, i + 200));
    if (delErr) return NextResponse.json({ error: delErr.message, deleted }, { status: 500 });
    deleted += count ?? 0;
  }
  // Deleted ads_roi rows -> cached leaderboard recomputes on next request
  await invalidateDataCache(leaderboardCacheKey());
  return NextResponse.json({ deleted, cutoff, by_campaign_type: byType });
}
