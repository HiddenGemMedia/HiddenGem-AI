import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase/service";

function isDashboard(req: NextRequest) {
  return req.headers.get("X-Dashboard-Session") === "1";
}

const COLORS = [
  "#B8860B","#1E9E51","#2563EB","#7C5CE0","#D9486C","#0E9AA7",
  "#5856D6","#E36414","#2E86AB","#6A994E","#A4774B","#8E6FC2",
  "#C44536","#3A7CA5","#52796F","#9D4EDD","#BC6C25","#C9A227",
  "#1E9E51","#2563EB","#7C5CE0","#D9486C",
];

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join("");
}

function calcScore(rev: number, roas: number, leads: number, visits: number, maxRev: number, maxRoas: number, maxLeads: number, maxVisits: number): number {
  const r  = maxRev   > 0 ? rev    / maxRev   : 0;
  const ro = maxRoas  > 0 ? roas   / maxRoas  : 0;
  const l  = maxLeads > 0 ? leads  / maxLeads : 0;
  const v  = maxVisits> 0 ? visits / maxVisits: 0;
  return Math.round((r * 0.35 + ro * 0.30 + l * 0.20 + v * 0.15) * 100);
}

export async function GET(req: NextRequest) {
  if (!isDashboard(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const db = getServiceClient();

  // Get all active tenants
  const { data: tenants, error: tErr } = await db
    .from("tenants")
    .select("id, name, slug")
    .eq("is_active", true)
    .order("name");

  if (tErr) return NextResponse.json({ error: tErr.message }, { status: 500 });

  // Get all ads_roi rows
  const { data: roiRows, error: rErr } = await db
    .from("ads_roi")
    .select("tenant_id, month, campaign_type, spend, ad_revenue, fb_ads_revenue, ig_bio_leads, followers_leads, website_visits, fb_bookings, email_bookings");

  if (rErr) return NextResponse.json({ error: rErr.message }, { status: 500 });

  // Find the most recent month that has data
  const months = [...new Set((roiRows ?? []).map((r) => r.month as string))].sort().reverse();
  const latestMonth = months[0] ?? null;

  // Aggregate per tenant for the latest month
  type TenantAgg = {
    spend: number; revenue: number; leads: number; visits: number; bookings: number;
  };
  const byTenant = new Map<string, TenantAgg>();

  for (const row of roiRows ?? []) {
    if (row.month !== latestMonth) continue;
    const existing = byTenant.get(row.tenant_id) ?? { spend: 0, revenue: 0, leads: 0, visits: 0, bookings: 0 };
    existing.spend    += Number(row.spend ?? 0);
    existing.revenue  += Number(row.ad_revenue ?? row.fb_ads_revenue ?? 0);
    existing.leads    += Number(row.ig_bio_leads ?? 0) + Number(row.followers_leads ?? 0);
    existing.visits   += Number(row.website_visits ?? 0);
    existing.bookings += Number(row.fb_bookings ?? 0) + Number(row.email_bookings ?? 0);
    byTenant.set(row.tenant_id, existing);
  }

  // Only include tenants that have ads_roi data
  const tenantsWithData = (tenants ?? []).filter((t) => byTenant.has(t.id));

  if (tenantsWithData.length === 0) {
    return NextResponse.json({ clients: [], latestMonth, source: "ads_roi" });
  }

  // Compute maxes for normalisation
  const maxRev    = Math.max(...tenantsWithData.map((t) => byTenant.get(t.id)!.revenue));
  const maxLeads  = Math.max(...tenantsWithData.map((t) => byTenant.get(t.id)!.leads));
  const maxVisits = Math.max(...tenantsWithData.map((t) => byTenant.get(t.id)!.visits));
  const maxRoas   = Math.max(...tenantsWithData.map((t) => {
    const a = byTenant.get(t.id)!;
    return a.spend > 0 ? a.revenue / a.spend : 0;
  }));

  // Build ranked clients
  const clients = tenantsWithData
    .map((t, i) => {
      const a = byTenant.get(t.id)!;
      const roas = a.spend > 0 ? a.revenue / a.spend : 0;
      const score = calcScore(a.revenue, roas, a.leads, a.visits, maxRev, maxRoas, maxLeads, maxVisits);
      return {
        id:     initials(t.name),
        name:   t.name,
        loc:    t.slug,
        open:   0,
        ctr:    0,
        views:  a.visits,
        netNew: a.leads,
        rev:    a.revenue,
        spend:  a.spend,
        roas:   Math.round(roas * 10) / 10,
        dp:     0,
        o30:    0, o60: 0, o90: 0,
        col:    COLORS[i % COLORS.length],
        score,
      };
    })
    .sort((a, b) => b.score - a.score);

  return NextResponse.json({ clients, latestMonth, source: "ads_roi" });
}
