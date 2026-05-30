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
    // Forward-looking: next N days of upcoming bookings
    const windowEnd = new Date(today.getTime());
    windowEnd.setDate(today.getDate() + days);
    let bookedNights = 0;
    let totalRevenue = 0;

    for (const b of bookings) {
      if (!b.check_in || !b.check_out) continue;
      const s = (b.status ?? "").toLowerCase();
      if (s === "cancelled" || s === "canceled" || s === "inquiry") continue;

      const bStart = parseDate(b.check_in);
      const bEnd = parseDate(b.check_out);
      // Overlap between [today, windowEnd] and [bStart, bEnd]
      const overlapStart = Math.max(today.getTime(), bStart.getTime());
      const overlapEnd = Math.min(windowEnd.getTime(), bEnd.getTime());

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
    // Forward-looking: get bookings with check_in in the next 90 days
    // Also include bookings already checked-in (check_in <= today, check_out > today)
    (() => {
      const future = new Date();
      future.setDate(future.getDate() + 90);
      const todayStr = new Date().toISOString().split("T")[0];
      return db
        .from("pms_bookings")
        .select("property_id, check_in, check_out, total_revenue, status")
        .eq("tenant_id", id)
        .lte("check_in", future.toISOString().split("T")[0])
        .gte("check_out", todayStr)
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
