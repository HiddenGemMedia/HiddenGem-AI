/**
 * GET /api/v1/public/pricing
 *
 * Per-property occupancy windows (30/60/90 day), booked nights,
 * available nights, revenue and ADR for the authenticated tenant.
 *
 * Headers required:
 *   Authorization: Bearer hgm_<your_key>
 */

import { NextRequest, NextResponse } from "next/server";
import { validateApiKey, requireScope } from "@/lib/api/auth";
import { getServiceClient } from "@/lib/supabase/service";

export const maxDuration = 30;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
};

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS });
}

function parseDate(s: string): Date {
  const d = new Date(s.length === 10 ? `${s}T00:00:00Z` : s);
  return isNaN(d.getTime()) ? new Date(0) : d;
}

export async function GET(req: NextRequest) {
  const auth = await validateApiKey(req);
  if (!auth) return NextResponse.json({ error: "Unauthorized — provide a valid Bearer token" }, { status: 401, headers: CORS });
  if (!requireScope(auth, "read")) return NextResponse.json({ error: "Forbidden — key requires 'read' scope" }, { status: 403, headers: CORS });

  const db = getServiceClient();
  const tenantId = auth.tenantId;

  const { data: tenant } = await db.from("tenants").select("pms_property_filter").eq("id", tenantId).maybeSingle();
  const nameFilter = tenant?.pms_property_filter ?? null;

  const today = new Date(); today.setUTCHours(0, 0, 0, 0);
  const future = new Date(today); future.setUTCDate(today.getUTCDate() + 90);
  const todayStr = today.toISOString().split("T")[0];

  const [propsRes, bookingsRes] = await Promise.all([
    db.from("pms_properties")
      .select("id, name, bedrooms, base_price, currency")
      .eq("tenant_id", tenantId)
      .order("name", { ascending: true })
      .then(r => nameFilter ? { ...r, data: (r.data ?? []).filter((p: { name: string | null }) => p.name?.toLowerCase().includes(nameFilter.toLowerCase())) } : r),
    db.from("pms_bookings")
      .select("property_id, check_in, check_out, total_revenue, status")
      .eq("tenant_id", tenantId)
      .lte("check_in", future.toISOString().split("T")[0])
      .gte("check_out", todayStr)
      .limit(10000),
  ]);

  const properties = propsRes.data ?? [];
  const propIds = new Set(properties.map((p: { id: string }) => p.id));

  const byProperty: Record<string, typeof bookingsRes.data> = {};
  for (const b of bookingsRes.data ?? []) {
    if (!propIds.has(b.property_id)) continue;
    (byProperty[b.property_id] ??= []).push(b);
  }

  const data = properties.map((p: { id: string; name: string; bedrooms: number | null; base_price: number | null; currency: string | null }) => {
    const bookings = byProperty[p.id] ?? [];
    const windows: Record<string, { totalDays: number; bookedNights: number; availableNights: number; occupancyRate: number; totalRevenue: number; adr: number }> = {};

    for (const days of [30, 60, 90]) {
      const windowEnd = new Date(today); windowEnd.setUTCDate(today.getUTCDate() + days);
      let booked = 0, revenue = 0;
      for (const b of bookings) {
        if (!b.check_in || !b.check_out) continue;
        const s = (b.status ?? "").toLowerCase();
        if (s === "cancelled" || s === "canceled" || s === "inquiry") continue;
        const bStart = parseDate(b.check_in), bEnd = parseDate(b.check_out);
        if (bEnd <= bStart) continue;
        const overlapMs = Math.min(windowEnd.getTime(), bEnd.getTime()) - Math.max(today.getTime(), bStart.getTime());
        if (overlapMs <= 0) continue;
        const overlapNights = Math.round(overlapMs / 86400000);
        const totalNights = Math.round((bEnd.getTime() - bStart.getTime()) / 86400000);
        booked += overlapNights;
        revenue += (Number(b.total_revenue) || 0) * (overlapNights / totalNights);
      }
      windows[String(days)] = {
        totalDays: days,
        bookedNights: booked,
        availableNights: Math.max(0, days - booked),
        occupancyRate: Math.min(100, Math.round((booked / days) * 100)),
        totalRevenue: Math.round(revenue),
        adr: booked > 0 ? Math.round(revenue / booked) : 0,
      };
    }
    return { id: p.id, name: p.name, bedrooms: p.bedrooms, base_price: p.base_price, currency: p.currency ?? "USD", windows };
  });

  return NextResponse.json({ properties: data }, { headers: CORS });
}
