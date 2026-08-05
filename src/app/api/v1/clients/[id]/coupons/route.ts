import { NextRequest, NextResponse } from "next/server";
import { getCouponReport } from "@/lib/revenue/coupons";

// Coupon usage for a client, read from the booking payloads we already store
// (plus a best-effort Hostaway ID-to-name resolution). Cached ~6h per tenant
// and invalidated when a PMS sync completes. Read-only; never touches a PMS
// beyond the one coupons-list lookup.

export const runtime = "nodejs";
export const maxDuration = 30;

function isDashboard(req: NextRequest) {
  return req.headers.get("X-Dashboard-Session") === "1";
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  if (!isDashboard(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const report = await getCouponReport(id);
  return NextResponse.json(report ?? { provider: null, coupons: [], bookingsWithCoupon: 0, bookingsScanned: 0 }, {
    headers: { "Cache-Control": "no-store" },
  });
}
