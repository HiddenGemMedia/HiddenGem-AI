import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase/service";
import { sheetDataCutoff } from "@/lib/sheet-data-cutoff";

function isDashboard(req: NextRequest) {
  return req.headers.get("X-Dashboard-Session") === "1";
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!isDashboard(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const db = getServiceClient();
  const { data, error } = await db
    .from("monthly_performance")
    // Explicit columns the UI reads - skips notes (free text), cost_per_* and
    // ids that the dashboard never renders, trimming the payload.
    .select("month_date, total_booking_revenue, direct_booking_revenue, direct_booking_split_pct, ly_total_booking_revenue, ly_direct_booking_revenue, new_leads, ttl_leads, lead_growth_pct, website_traffic, ad_spend, ig_followers, fb_followers, tiktok_followers, ttl_followers, follower_growth_pct, ig_views, fb_views, tiktok_views, total_views, total_view_growth, synced_at")
    .eq("tenant_id", id)
    .lt("month_date", sheetDataCutoff()) // sheet data: never show the in-progress month
    .order("month_date", { ascending: true });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  const rows = data ?? [];
  const metrics = rows.map((r) => ({
    ...r,
    month_year: r.month_date?.slice(0, 7) ?? "",
    direct_booking_split: r.direct_booking_split_pct != null ? r.direct_booking_split_pct / 100 : null,
    lead_growth: r.lead_growth_pct,
    follower_growth: r.follower_growth_pct != null ? r.follower_growth_pct / 100 : null,
    total_view_growth: r.total_view_growth != null ? r.total_view_growth / 100 : null,
  }));
  const lastSyncedAt = rows.reduce((best, r) => {
    if (!r.synced_at) return best;
    return !best || r.synced_at > best ? r.synced_at : best;
  }, null as string | null);
  return NextResponse.json({ metrics, lastSyncedAt });
}
