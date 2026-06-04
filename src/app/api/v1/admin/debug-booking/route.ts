import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase/service";

function isAdmin(req: NextRequest) {
  const secret = process.env.ADMIN_SECRET ?? process.env.CRON_SECRET;
  return secret && req.headers.get("X-Admin-Secret") === secret;
}

// GET /api/v1/admin/debug-booking?tenant_id=XXX
// Returns raw_data keys and revenue fields from a sample booking
export async function GET(req: NextRequest) {
  if (!isAdmin(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const tenantId = req.nextUrl.searchParams.get("tenant_id");
  if (!tenantId) return NextResponse.json({ error: "tenant_id required" }, { status: 400 });

  const db = getServiceClient();
  // Prefer a confirmed booking with revenue; fall back to most recent
  let { data } = await db
    .from("pms_bookings")
    .select("external_id, total_revenue, status, check_in, raw_data")
    .eq("tenant_id", tenantId)
    .eq("status", "confirmed")
    .gt("total_revenue", 0)
    .gte("check_in", "2025-01-01")
    .order("synced_at", { ascending: false })
    .limit(1);

  if (!data?.length) {
    ({ data } = await db
      .from("pms_bookings")
      .select("external_id, total_revenue, status, check_in, raw_data")
      .eq("tenant_id", tenantId)
      .gte("check_in", "2025-01-01")
      .order("synced_at", { ascending: false })
      .limit(1));
  }

  // Also count by status
  const { data: statusData } = await db
    .from("pms_bookings")
    .select("status")
    .eq("tenant_id", tenantId);
  const statusCounts: Record<string, number> = {};
  for (const b of statusData ?? []) {
    statusCounts[b.status ?? "null"] = (statusCounts[b.status ?? "null"] ?? 0) + 1;
  }

  if (!data?.length) return NextResponse.json({ error: "No bookings found", statusCounts });

  const b = data[0];
  const raw = b.raw_data as Record<string, unknown> | null;

  // Extract all numeric/pricing fields from raw_data
  const pricingFields: Record<string, unknown> = {};
  if (raw) {
    for (const [k, v] of Object.entries(raw)) {
      if (typeof v === "number" || (typeof v === "string" && !isNaN(Number(v)) && v !== "")) {
        pricingFields[k] = v;
      }
      // Also check one level deep
      if (typeof v === "object" && v !== null && !Array.isArray(v)) {
        const nested = v as Record<string, unknown>;
        for (const [nk, nv] of Object.entries(nested)) {
          if (typeof nv === "number" || (typeof nv === "string" && !isNaN(Number(nv)) && nv !== "")) {
            pricingFields[`${k}.${nk}`] = nv;
          }
        }
      }
    }
  }

  // Also show nested metadata/channel content that might have pricing
  const metadata = raw?.metadata as Record<string, unknown> | null;
  const channel  = raw?.channel  as Record<string, unknown> | null;

  return NextResponse.json({
    status_counts: statusCounts,
    external_id: b.external_id,
    stored_revenue: b.total_revenue,
    status: b.status,
    check_in: b.check_in,
    top_level_keys: raw ? Object.keys(raw) : [],
    pricing_fields: pricingFields,
    metadata_keys: metadata ? Object.keys(metadata) : [],
    metadata_values: metadata ?? {},
    channel_keys: channel ? Object.keys(channel) : [],
    channel_values: channel ?? {},
  });
}
