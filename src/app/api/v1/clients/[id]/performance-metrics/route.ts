import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase/service";

function isDashboard(req: NextRequest) {
  return req.headers.get("X-Dashboard-Session") === "1";
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!isDashboard(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const db = getServiceClient();
  const { data, error } = await db
    .from("monthly_performance")
    .select("*")
    .eq("tenant_id", id)
    .order("month_date", { ascending: true });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  const metrics = (data ?? []).map((r) => ({
    ...r,
    month_year: r.month_date?.slice(0, 7) ?? "",
    direct_booking_split: r.direct_booking_split_pct != null ? r.direct_booking_split_pct / 100 : null,
    lead_growth: r.lead_growth_pct,
    follower_growth: r.follower_growth_pct,
  }));
  return NextResponse.json({ metrics });
}
