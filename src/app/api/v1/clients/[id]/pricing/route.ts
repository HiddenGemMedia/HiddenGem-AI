import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase/service";

function isDashboard(req: NextRequest) {
  return req.headers.get("X-Dashboard-Session") === "1";
}

type WindowKey = "30" | "60" | "90";

type BookingRow = {
  check_in: string | null;
  check_out: string | null;
  total_revenue: number | null;
  status: string | null;
};

function parseDate(s: string): Date {
  // Handle ISO timestamps and plain YYYY-MM-DD
  const d = new Date(s.length === 10 ? `${s}T00:00:00` : s);
  return isNaN(d.getTime()) ? new Date(0) : d;
}

function computeWindows(bookings: BookingRow[], today: Date) {
  const result = {} as Record<WindowKey, {
    totalDays: number;
    bookedNights: number;
    availableNights: number;
    occupancyRate: number;
    totalRevenue: number;
  }>;

  for (const days of [30, 60, 90] as const) {
    // Backward-looking: last N days of actual occupancy data
    const windowStart = new Date(today.getTime());
    windowStart.setDate(today.getDate() - days);
    let bookedNights = 0;
    let totalRevenue = 0;

    for (const b of bookings) {
      if (!b.check_in || !b.check_out) continue;
      const s = (b.status ?? "").toLowerCase();
      if (s === "cancelled" || s === "canceled" || s === "inquiry") continue;

      const bStart = parseDate(b.check_in);
      const bEnd = parseDate(b.check_out);
      const overlapStart = Math.max(windowStart.getTime(), bStart.getTime());
      const overlapEnd = Math.min(today.getTime(), bEnd.getTime());

      if (overlapEnd > overlapStart) {
        const nights = Math.round((overlapEnd - overlapStart) / 86400000);
        const totalNights = Math.max(1, Math.round((bEnd.getTime() - bStart.getTime()) / 86400000));
        bookedNights += nights;
        totalRevenue += (b.total_revenue ?? 0) * (nights / totalNights);
      }
    }

    result[String(days) as WindowKey] = {
      totalDays: days,
      bookedNights,
      availableNights: days - bookedNights,
      occupancyRate: Math.min(100, Math.round((bookedNights / days) * 100)),
      totalRevenue: Math.round(totalRevenue),
    };
  }

  return result;
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  if (!isDashboard(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;
  const db = getServiceClient();

  const [{ data: properties, error: propErr }, { data: bookings }] = await Promise.all([
    db
      .from("pms_properties")
      .select("id, name, bedrooms, base_price, currency")
      .eq("tenant_id", id)
      .order("name", { ascending: true }),
    // Filter by check_out so we capture bookings that started before the window
    // but ended within it (e.g. 100-day stay that overlaps the last 90 days)
    (() => {
      const since = new Date();
      since.setDate(since.getDate() - 90);
      return db
        .from("pms_bookings")
        .select("property_id, check_in, check_out, total_revenue, status")
        .eq("tenant_id", id)
        .gte("check_out", since.toISOString().split("T")[0])
        .limit(10000);
    })(),
  ]);

  if (propErr) return NextResponse.json({ error: propErr.message }, { status: 500 });

  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const byProperty: Record<string, BookingRow[]> = {};
  for (const b of bookings ?? []) {
    (byProperty[b.property_id] ??= []).push(b);
  }

  const data = (properties ?? []).map((p) => ({
    id: p.id,
    name: p.name,
    bedrooms: p.bedrooms,
    base_price: p.base_price,
    currency: p.currency ?? "USD",
    windows: computeWindows(byProperty[p.id] ?? [], today),
  }));

  return NextResponse.json({ properties: data });
}
