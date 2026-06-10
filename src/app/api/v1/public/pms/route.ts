/**
 * GET /api/v1/public/pms
 *
 * PMS analytics for the authenticated tenant.
 *
 * Headers required:
 *   Authorization: Bearer hgm_<your_key>
 *
 * Query params:
 *   ?type=analytics   - revenue by month, stay distribution, ADR (default)
 *   ?type=connection  - PMS connection status and last sync time
 */

import { NextRequest, NextResponse } from "next/server";
import { validateApiKey, requireScope } from "@/lib/api/auth";
import { getServiceClient } from "@/lib/supabase/service";
import { resolvePropertyIds } from "@/lib/pms/property-filter";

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

  const db = getServiceClient();
  const type = req.nextUrl.searchParams.get("type") ?? "analytics";

  if (type === "connection") {
    const { data } = await db.from("pms_connections")
      .select("provider, last_sync_at, sync_status, is_active")
      .eq("tenant_id", auth.tenantId)
      .maybeSingle();
    return NextResponse.json({ connection: data ?? null }, { headers: CORS });
  }

  // analytics
  const includedIds = await resolvePropertyIds(db, auth.tenantId);
  let bookingQuery = db.from("pms_bookings")
    .select("check_in, check_out, total_revenue, status")
    .eq("tenant_id", auth.tenantId)
    .not("status", "in", "(cancelled,canceled,inquiry,declined)")
    .order("check_in", { ascending: false })
    .limit(5000);
  if (includedIds) bookingQuery = bookingQuery.in("property_id", includedIds);
  const { data: rows } = await bookingQuery;
  const bookings = rows ?? [];
  const monthMap = new Map<string, { revenue: number; nights: number }>();
  const stayBuckets = [0, 0, 0, 0, 0];

  // Rolling 12-month window: 6 back, 6 forward
  const today = new Date(); today.setUTCHours(0, 0, 0, 0);
  const months12 = Array.from({ length: 12 }, (_, i) => {
    const d = new Date(today); d.setDate(1); d.setMonth(d.getMonth() - 5 + i);
    return {
      key: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`,
      monthShort: d.toLocaleDateString("en-US", { month: "short" }),
    };
  });

  for (const b of bookings) {
    if (!b.check_in || !b.check_out) continue;
    const nights = Math.round((new Date(b.check_out).getTime() - new Date(b.check_in).getTime()) / 86400000);
    if (nights <= 0) continue;
    const key = String(b.check_in).slice(0, 7);
    const ex = monthMap.get(key) ?? { revenue: 0, nights: 0 };
    ex.revenue += Number(b.total_revenue) || 0;
    ex.nights += nights;
    monthMap.set(key, ex);
    if (nights === 1) stayBuckets[0]++;
    else if (nights === 2) stayBuckets[1]++;
    else if (nights <= 4) stayBuckets[2]++;
    else if (nights <= 7) stayBuckets[3]++;
    else stayBuckets[4]++;
  }

  const revenueByMonth = months12.map(({ key, monthShort }) => {
    const m = monthMap.get(key) ?? { revenue: 0, nights: 0 };
    return { key, monthShort, revenue: Math.round(m.revenue), nights: m.nights, adr: m.nights > 0 ? Math.round(m.revenue / m.nights) : 0 };
  });

  const totalStay = Math.max(stayBuckets.reduce((a, b) => a + b, 0), 1);
  const stayDistribution = [
    { label: "1 night", pct: Math.round(stayBuckets[0] / totalStay * 100) },
    { label: "2 nights", pct: Math.round(stayBuckets[1] / totalStay * 100) },
    { label: "3–4 nights", pct: Math.round(stayBuckets[2] / totalStay * 100) },
    { label: "5–7 nights", pct: Math.round(stayBuckets[3] / totalStay * 100) },
    { label: "7+ nights", pct: Math.round(stayBuckets[4] / totalStay * 100) },
  ];

  return NextResponse.json({ revenueByMonth, stayDistribution, bookingCount: bookings.length }, { headers: CORS });
}
