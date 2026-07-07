import type { Tool } from "@anthropic-ai/sdk/resources";
import { getOpsDb } from "@/lib/supabase/ops-service";
import type { SupabaseClient } from "@supabase/supabase-js";
import { resolvePropertyIds } from "@/lib/pms/property-filter";

export const clientHealthTool: Tool = {
  name: "client_health",
  description:
    "Check client health from real data: new lead volume (today vs the 30-day daily average, with an anomaly flag for sharp drops), upcoming bookings, and upcoming revenue. Provide 'client' for a deep check on one client, or omit it to scan all active clients and surface anomalies. Use this to catch problems (e.g. a lead drop) before the client notices.",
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
      let upcomingQuery = db
        .from("pms_bookings").select("id", { count: "exact", head: true })
        .eq("tenant_id", t.id).gte("check_in", today);
      if (propertyIds) upcomingQuery = upcomingQuery.in("property_id", propertyIds);
      const { count: upcoming } = await upcomingQuery;
      let revQuery = db
        .from("pms_bookings").select("total_revenue")
        .eq("tenant_id", t.id).gte("check_in", today).gt("total_revenue", 0).limit(3000);
      if (propertyIds) revQuery = revQuery.in("property_id", propertyIds);
      const { data: revRows } = await revQuery;
      row.upcoming_bookings = upcoming ?? 0;
      row.upcoming_revenue = Math.round((revRows ?? []).reduce((s, r) => s + (Number(r.total_revenue) || 0), 0));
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
