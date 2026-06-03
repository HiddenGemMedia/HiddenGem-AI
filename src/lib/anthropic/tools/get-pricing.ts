import { getServiceClient } from "@/lib/supabase/service";

export const getPricingTool = {
  name: "get_pricing_data",
  description:
    "Retrieve forward-looking occupancy and revenue data for each property across 30, 60, and 90 day windows. Use for questions about upcoming occupancy, available nights, booked nights, average daily rate (ADR), revenue forecasts, or which properties have open nights to fill.",
  input_schema: {
    type: "object" as const,
    properties: {
      window: {
        type: "string",
        enum: ["30", "60", "90", "all"],
        description: "Which time window to focus on — 30, 60, or 90 days ahead. Use 'all' to return all three windows (default: all)",
      },
      property_name: {
        type: "string",
        description: "Filter to a specific property by partial name match (optional)",
      },
    },
    required: [],
  },
};

function parseDate(s: string): Date {
  const d = new Date(s.length === 10 ? `${s}T00:00:00Z` : s);
  return isNaN(d.getTime()) ? new Date(0) : d;
}

export async function executeGetPricing(
  tenantId: string,
  input: { window?: string; property_name?: string }
) {
  const db = getServiceClient();

  const { data: tenant } = await db
    .from("tenants")
    .select("pms_property_filter")
    .eq("id", tenantId)
    .maybeSingle();
  const nameFilter = tenant?.pms_property_filter ?? null;

  const today = new Date(); today.setUTCHours(0, 0, 0, 0);
  const future = new Date(today); future.setUTCDate(today.getUTCDate() + 90);
  const todayStr = today.toISOString().split("T")[0];

  const [propsRes, bookingsRes] = await Promise.all([
    db.from("pms_properties")
      .select("id, name, bedrooms, base_price, currency")
      .eq("tenant_id", tenantId)
      .order("name", { ascending: true })
      .then(r => {
        let data = r.data ?? [];
        if (nameFilter) data = data.filter((p: { name: string | null }) => p.name?.toLowerCase().includes(nameFilter.toLowerCase()));
        if (input.property_name) data = data.filter((p: { name: string | null }) => p.name?.toLowerCase().includes(input.property_name!.toLowerCase()));
        return { ...r, data };
      }),
    db.from("pms_bookings")
      .select("property_id, check_in, check_out, total_revenue, status")
      .eq("tenant_id", tenantId)
      .lte("check_in", future.toISOString().split("T")[0])
      .gte("check_out", todayStr)
      .limit(10000),
  ]);

  const properties = propsRes.data ?? [];
  const byProperty: Record<string, Array<{ check_in: string | null; check_out: string | null; total_revenue: number | null; status: string | null }>> = {};
  for (const b of bookingsRes.data ?? []) {
    (byProperty[b.property_id] ??= []).push(b);
  }

  const targetWindows = input.window && input.window !== "all" ? [Number(input.window)] : [30, 60, 90];

  const data = properties.map((p: { id: string; name: string; bedrooms: number | null; base_price: number | null }) => {
    const bookings = byProperty[p.id] ?? [];
    const windows: Record<string, { booked_nights: number; available_nights: number; occupancy_pct: number; revenue: number; adr: number }> = {};

    for (const days of targetWindows) {
      const windowEnd = new Date(today); windowEnd.setUTCDate(today.getUTCDate() + days);
      let booked = 0, revenue = 0;
      for (const b of bookings) {
        if (!b.check_in || !b.check_out) continue;
        const s = (b.status ?? "").toLowerCase();
        if (s === "cancelled" || s === "canceled" || s === "inquiry") continue;
        const bStart = parseDate(b.check_in), bEnd = parseDate(b.check_out);
        const overlapMs = Math.min(windowEnd.getTime(), bEnd.getTime()) - Math.max(today.getTime(), bStart.getTime());
        if (overlapMs <= 0) continue;
        const overlapNights = Math.round(overlapMs / 86400000);
        const totalNights = Math.round((bEnd.getTime() - bStart.getTime()) / 86400000);
        booked += overlapNights;
        revenue += (Number(b.total_revenue) || 0) * (overlapNights / totalNights);
      }
      windows[`${days}d`] = {
        booked_nights: booked,
        available_nights: Math.max(0, days - booked),
        occupancy_pct: Math.min(100, Math.round((booked / days) * 100)),
        revenue: Math.round(revenue),
        adr: booked > 0 ? Math.round(revenue / booked) : (Number(p.base_price) || 0),
      };
    }

    return { name: p.name, bedrooms: p.bedrooms, base_price: p.base_price, windows };
  });

  // Portfolio summary
  const summary: Record<string, { total_booked: number; total_available: number; portfolio_occupancy_pct: number; total_revenue: number }> = {};
  for (const days of targetWindows) {
    const key = `${days}d`;
    const totalNights = days * properties.length;
    const booked = data.reduce((s, p) => s + (p.windows[key]?.booked_nights ?? 0), 0);
    const revenue = data.reduce((s, p) => s + (p.windows[key]?.revenue ?? 0), 0);
    summary[key] = {
      total_booked: booked,
      total_available: Math.max(0, totalNights - booked),
      portfolio_occupancy_pct: totalNights > 0 ? Math.min(100, Math.round((booked / totalNights) * 100)) : 0,
      total_revenue: revenue,
    };
  }

  return { portfolio_summary: summary, properties: data };
}
