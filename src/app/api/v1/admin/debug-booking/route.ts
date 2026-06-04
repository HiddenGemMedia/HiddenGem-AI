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
  const { data } = await db
    .from("pms_bookings")
    .select("external_id, total_revenue, status, check_in, raw_data")
    .eq("tenant_id", tenantId)
    .not("status", "in", "(cancelled,canceled,inquiry,declined)")
    .order("check_in", { ascending: false })
    .limit(1);

  if (!data?.length) return NextResponse.json({ error: "No bookings found" });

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

  return NextResponse.json({
    external_id: b.external_id,
    stored_revenue: b.total_revenue,
    status: b.status,
    check_in: b.check_in,
    top_level_keys: raw ? Object.keys(raw) : [],
    pricing_fields: pricingFields,
  });
}
