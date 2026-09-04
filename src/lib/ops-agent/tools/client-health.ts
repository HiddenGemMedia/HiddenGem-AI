import type { Tool } from "@anthropic-ai/sdk/resources";
import { getOpsDb } from "@/lib/supabase/ops-service";
import type { SupabaseClient } from "@supabase/supabase-js";
import { resolvePropertyIds } from "@/lib/pms/property-filter";
import { REVENUE_STATUSES, clampBookingRevenue } from "@/lib/pms/statuses";
import { isDirectPlatform, isOwnerStay } from "@/lib/meta/direct-booking-platforms";

export const clientHealthTool: Tool = {
  name: "client_health",
  description:
    "Check client health from real data: new lead volume (today vs the 30-day daily average, with an anomaly flag for sharp drops), upcoming bookings (every guest channel), and upcoming DIRECT booking revenue (upcoming_revenue_direct; the all-channel figure sits beside it as upcoming_revenue_all_channels). Provide 'client' for a deep check on one client, or omit it to scan all active clients and surface anomalies. Use this to catch problems (e.g. a lead drop) before the client notices.",
  input_schema: {
    type: "object" as const,
    properties: {
      client: { type: "string", description: "Client name (partial match). Omit to scan all active clients." },
    },
  },
};

async function countSince(db: SupabaseClient, table: string, tenantId: string, sinceIso: string) {
  const { count } = await db
    .from(table)
    .select("id", { count: "exact", head: true })
    .eq("tenant_id", tenantId)
    .gte("created_at", sinceIso);
  return count ?? 0;
}

export async function executeClientHealth(input: Record<string, unknown>) {
  const db = getOpsDb();
  const now = Date.now();
  const ago = (ms: number) => new Date(now - ms).toISOString();
  const today = new Date().toISOString().slice(0, 10);
  const DAY = 24 * 3600 * 1000;

  const clientName = (input.client as string | undefined)?.trim();
  let tenants: { id: string; name: string }[];

  if (clientName) {
    const { data } = await db.from("tenants").select("id, name").ilike("name", `%${clientName}%`).eq("is_active", true).limit(5);
    tenants = data ?? [];
    if (!tenants.length) return { error: `No active client found matching "${clientName}".` };
  } else {
    const { data } = await db.from("tenants").select("id, name").eq("is_active", true).order("name").limit(30);
    tenants = data ?? [];
  }

  const detailed = !!clientName;
  const results: Record<string, unknown>[] = [];

  for (const t of tenants) {
    const leadsToday = await countSince(db, "client_contacts", t.id, ago(DAY));
    const leads30 = await countSince(db, "client_contacts", t.id, ago(30 * DAY));
    const avgDaily = +(leads30 / 30).toFixed(1);
    // Flag a meaningful drop: clients that normally get a few leads/day but cratered today.
    const anomaly = avgDaily >= 3 && leadsToday < avgDaily * 0.4;

    const row: Record<string, unknown> = {
      client: t.name,
      leads_today: leadsToday,
      avg_daily_leads_30d: avgDaily,
      lead_drop_flag: anomaly,
    };

    if (detailed) {
      row.leads_7d = await countSince(db, "client_contacts", t.id, ago(7 * DAY));
      // Scope to the tenant's own properties - tenants sharing a PMS account
      // sync the whole account's bookings under each tenant_id.
      const propertyIds = await resolvePropertyIds(db, t.id);
      // Real stays only, from the shared allowlist. Without it cancelled
      // bookings and dead inquiries (which carry quote amounts) were counted as
      // upcoming revenue. Rows instead of a head count because owner stays can
      // only be recognised from the platform label, and they are not bookings.
      type UpcomingRow = { status: string | null; platform: string | null; total_revenue: number | null };
      const upcomingRows: UpcomingRow[] = [];
      for (let offset = 0; ; offset += 1000) {
        let q = db
          .from("pms_bookings").select("status, platform, total_revenue")
          .eq("tenant_id", t.id).gte("check_in", today)
          .in("status", REVENUE_STATUSES)
          .order("id", { ascending: true })
          .range(offset, offset + 999);
        if (propertyIds) q = q.in("property_id", propertyIds);
        const { data } = await q;
        upcomingRows.push(...((data ?? []) as UpcomingRow[]));
        if (!data || data.length < 1000) break;
      }
      let upcoming = 0, revenueDirect = 0, revenueAll = 0;
      for (const r of upcomingRows) {
        if (isOwnerStay(r.platform)) continue;
        upcoming += 1;
        const rev = clampBookingRevenue(r.total_revenue);
        revenueAll += rev;
        if (isDirectPlatform(r.platform)) revenueDirect += rev;
      }
      // The booking count keeps every guest channel (a stay is a stay). Money
      // is DIRECT only, per the team's PMS Reporting sheet (27 Aug 2026) - the
      // figure an account manager would quote - and is named so the response
      // says what it is. The all-channel total keeps its own name so nothing
      // is lost, rather than changing the old number under the old label.
      row.upcoming_bookings = upcoming;
      row.upcoming_revenue_direct = Math.round(revenueDirect);
      row.upcoming_revenue_all_channels = Math.round(revenueAll);
    }

    results.push(row);
  }

  results.sort((a, b) => Number(b.lead_drop_flag) - Number(a.lead_drop_flag));
  return {
    as_of: today,
    clients: results,
    flagged: results.filter((r) => r.lead_drop_flag).map((r) => r.client),
  };
}
