/**
 * GET /api/v1/public/revenue-intelligence
 *
 * Public endpoint - authenticates via API key (Bearer token).
 * Tenant is derived from the key; no client UUID needed in the URL.
 *
 * Headers required:
 *   Authorization: Bearer hgm_<your_key>
 *
 * Optional query param:
 *   ?fields=summary,monthlyTrend,propertyBreakdown  (comma-separated subset)
 */

import { NextRequest, NextResponse } from "next/server";
import { validateApiKey, requireScope } from "@/lib/api/auth";
import { getRevenueIntelligence } from "@/lib/pms/revenue-intelligence";
import { getCouponReport } from "@/lib/revenue/coupons";

export const maxDuration = 30;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
};

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS });
}

export async function GET(req: NextRequest) {
  const auth = await validateApiKey(req);
  if (!auth) return NextResponse.json({ error: "Unauthorized - provide a valid Bearer token" }, { status: 401, headers: CORS });
  if (!requireScope(auth, "read")) return NextResponse.json({ error: "Forbidden - key requires 'read' scope" }, { status: 403, headers: CORS });

  // Coupons join the payload as a first-class field (18 Aug 2026): usage per
  // code with revenue and discount totals, all-time, 6h-cached. It rides the
  // same ?fields= filter as every other section, so existing callers see it
  // only if they ask for everything - additive, never a breaking change.
  const [ri, couponReport] = await Promise.all([
    getRevenueIntelligence(auth.tenantId),
    getCouponReport(auth.tenantId).catch(() => null),
  ]);
  const data = { ...ri, coupons: couponReport?.coupons ?? [] };

  const fieldsParam = req.nextUrl.searchParams.get("fields");
  const out = fieldsParam
    ? Object.fromEntries(fieldsParam.split(",").map(f => f.trim()).filter(f => f in data).map(f => [f, (data as Record<string, unknown>)[f]]))
    : data;

  return NextResponse.json(out, { headers: CORS });
}
