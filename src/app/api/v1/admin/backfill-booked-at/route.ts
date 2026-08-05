import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase/service";
import { isSuperPlus } from "@/lib/roles";
import { extractGuestData } from "@/lib/meta/guest-data";

// One-time backfill of pms_bookings.booked_at from raw_data, using the same
// per-PMS field normalizer CAPI uses (extractGuestData). Safe to re-run: only
// touches rows where booked_at is null, and only writes when a creation date
// is actually present in raw_data. Rows with no extractable date are skipped
// and reported; pass ?after=<id> to continue past them on the next call.
//
// POST /api/v1/admin/backfill-booked-at            first batch
// POST /api/v1/admin/backfill-booked-at?after=<id> continue from a cursor

export const runtime = "nodejs";
export const maxDuration = 60;

const PAGE = 500;      // rows fetched per query (raw_data is heavy)
const MAX_PAGES = 20;  // hard cap per invocation, stays well inside maxDuration

export async function POST(req: NextRequest) {
  if (!(await isSuperPlus(req))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const db = getServiceClient();
  let cursor = req.nextUrl.searchParams.get("after") ?? "";

  let scanned = 0, updated = 0, noDate = 0, pages = 0;

  while (pages < MAX_PAGES) {
    let q = db.from("pms_bookings")
      .select("id, tenant_id, property_id, external_id, raw_data")
      .is("booked_at", null)
      .order("id", { ascending: true })
      .limit(PAGE);
    if (cursor) q = q.gt("id", cursor);
    const { data: rows, error } = await q;
    if (error) return NextResponse.json({ error: error.message, scanned, updated }, { status: 500 });
    if (!rows?.length) break;

    pages++;
    scanned += rows.length;
    cursor = rows[rows.length - 1].id;

    const upserts: Array<{ id: string; tenant_id: string; property_id: string; external_id: string; booked_at: string }> = [];
    for (const r of rows) {
      const ts = extractGuestData((r.raw_data ?? {}) as Record<string, unknown>).reservationTs;
      if (ts) {
        upserts.push({
          id: r.id, tenant_id: r.tenant_id, property_id: r.property_id,
          external_id: r.external_id, booked_at: new Date(ts * 1000).toISOString(),
        });
      } else {
        noDate++;
      }
    }

    for (let i = 0; i < upserts.length; i += 100) {
      const { error: upErr } = await db.from("pms_bookings")
        .upsert(upserts.slice(i, i + 100), { onConflict: "id" });
      if (upErr) return NextResponse.json({ error: upErr.message, scanned, updated }, { status: 500 });
      updated += Math.min(100, upserts.length - i);
    }

    if (rows.length < PAGE) break;
  }

  const done = pages < MAX_PAGES;
  return NextResponse.json({
    scanned, updated, no_date_in_raw: noDate,
    done,
    ...(done ? {} : { continue_with: `?after=${cursor}` }),
  });
}
