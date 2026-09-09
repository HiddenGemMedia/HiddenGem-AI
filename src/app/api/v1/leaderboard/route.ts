import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase/service";
import { EXCLUDE_TEST_SENDS_FILTER } from "@/lib/email/test-sends";
import { classifyEmailTheme, aggregateThemes } from "@/lib/email/themes";
import { canSeeLeaderboard } from "@/lib/internal-access";
import { cachedJson, leaderboardCacheKey, DATA_CACHE_TTL_SECONDS, peekJson, couponsCacheKey } from "@/lib/data-cache";
import type { CouponReport } from "@/lib/revenue/coupons";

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
  // Internal-only dashboard - email is the middleware-verified header
  if (!canSeeLeaderboard(req.headers.get("X-User-Email"))) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  // Cached AFTER auth: the payload is identical for every authorized viewer,
  // and its sources change only on the 4h sync crons (which invalidate this
  // key). Compute errors throw, so failures are never cached.
  try {
    const { value, cache } = await cachedJson(leaderboardCacheKey(), DATA_CACHE_TTL_SECONDS, computeLeaderboard);
    return NextResponse.json(value, { headers: { "X-Data-Cache": cache } });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}

async function computeLeaderboard() {
  const db = getServiceClient();

  // Every dataset below is independent, so fetch them in ONE parallel round-trip
  // (Promise.all) instead of six sequential awaits stacked end-to-end.
  const since90 = new Date(); since90.setDate(since90.getDate() - 90);
  // ads_roi reports through the last COMPLETE month; exclude the current, partial
  // month so rankings aren't skewed by an incomplete (or stale) current month.
  const nowLb = new Date();
  const currentMonthStart = `${nowLb.getUTCFullYear()}-${String(nowLb.getUTCMonth() + 1).padStart(2, "0")}-01`;
  const [
    { data: tenants, error: tErr },
    { data: roiRows, error: rErr },
    { data: emailRows },
    { data: occRows },
    { data: perfRows },
    { data: subjRows },
  ] = await Promise.all([
    db.from("tenants")
      .select("id, name, slug").eq("is_active", true).order("name"),
    db.from("ads_roi")
      .select("tenant_id, month, campaign_type, spend, ad_revenue, fb_ads_revenue, ig_bio_leads, followers_leads, website_visits, fb_bookings, email_bookings")
      .lt("month", currentMonthStart),
    db.from("email_campaigns")
      .select("tenant_id, subject_line, open_rate, ctr")
      .or(EXCLUDE_TEST_SENDS_FILTER)       // team test sends are not campaigns
      .lt("date_sent", currentMonthStart), // sheet data: never show the in-progress month
    db.from("performance_metrics")
      .select("tenant_id, metric_date, metric_value")
      .eq("metric_type", "occupancy_rate").eq("source", "pms_derived")
      .gte("metric_date", since90.toISOString().slice(0, 10)),
    db.from("monthly_performance")
      .select("tenant_id, month_date, ttl_followers, total_views")
      .lt("month_date", currentMonthStart) // sheet data: never show the in-progress month
      .order("month_date", { ascending: false }),
    db.from("email_campaigns")
      .select("subject_line, open_rate, ctr")
      .not("subject_line", "is", null).neq("subject_line", "").not("open_rate", "is", null)
      // Without this a 100%-open test send would top the "best subject lines" list.
      .or(EXCLUDE_TEST_SENDS_FILTER)
      .lt("date_sent", currentMonthStart) // sheet data: never show the in-progress month
      .order("open_rate", { ascending: false }).limit(8),
  ]);

  if (tErr) throw new Error(tErr.message);
  if (rErr) throw new Error(rErr.message);

  // Fleet-wide top promo codes, read ONLY from warm per-tenant caches (the PMS
  // sync re-warms them each cycle). A cold compute per tenant here would be far
  // too slow, so cold tenants are simply absent until their next sync.
  const couponPeeks = await Promise.all(
    (tenants ?? []).map((t) => peekJson<CouponReport>(couponsCacheKey(t.id)))
  );
  const couponAgg = new Map<string, { uses: number; revenue: number; clients: number }>();
  for (const rep of couponPeeks) {
    if (!rep?.coupons) continue;
    for (const c of rep.coupons) {
      if (c.code.startsWith("#")) continue; // unresolved Hostaway ids
      const a = couponAgg.get(c.code) ?? { uses: 0, revenue: 0, clients: 0 };
      a.uses += c.uses; a.revenue += c.revenue; a.clients += 1;
      couponAgg.set(c.code, a);
    }
  }
  const topCoupons = [...couponAgg.entries()]
    .map(([code, a]) => ({ code, ...a }))
    .sort((a, b) => b.uses - a.uses)
    .slice(0, 8);

  // Email open-rate / CTR per tenant (averaged across their campaigns)
  const emailByTenant = new Map<string, { open: number; ctr: number }>();
  {
    const acc = new Map<string, { o: number; on: number; c: number; cn: number }>();
    for (const e of emailRows ?? []) {
      const a = acc.get(e.tenant_id) ?? { o: 0, on: 0, c: 0, cn: 0 };
      if (e.open_rate != null) { a.o += Number(e.open_rate); a.on++; }
      if (e.ctr != null)       { a.c += Number(e.ctr);       a.cn++; }
      acc.set(e.tenant_id, a);
    }
    for (const [tid, a] of acc) emailByTenant.set(tid, {
      open: a.on ? Math.round((a.o / a.on) * 10) / 10 : 0,
      ctr:  a.cn ? Math.round((a.c / a.cn) * 100) / 100 : 0,
    });
  }

  // Occupancy over the last 30/60/90 days per tenant (PMS-derived daily metrics, fetched above)
  const occByTenant = new Map<string, { o30: number; o60: number; o90: number }>();
  {
    const today = new Date();
    const cut = (d: number) => { const x = new Date(today); x.setDate(x.getDate() - d); return x.toISOString().slice(0, 10); };
    const c30 = cut(30), c60 = cut(60);
    const acc = new Map<string, { s30: number; n30: number; s60: number; n60: number; s90: number; n90: number }>();
    for (const r of occRows ?? []) {
      const a = acc.get(r.tenant_id) ?? { s30: 0, n30: 0, s60: 0, n60: 0, s90: 0, n90: 0 };
      const v = Number(r.metric_value); const d = r.metric_date as string;
      a.s90 += v; a.n90++;
      if (d >= c60) { a.s60 += v; a.n60++; }
      if (d >= c30) { a.s30 += v; a.n30++; }
      acc.set(r.tenant_id, a);
    }
    for (const [tid, a] of acc) occByTenant.set(tid, {
      o30: a.n30 ? Math.round(a.s30 / a.n30) : 0,
      o60: a.n60 ? Math.round(a.s60 / a.n60) : 0,
      o90: a.n90 ? Math.round(a.s90 / a.n90) : 0,
    });
  }

  // Social: latest-month followers + total views per tenant (monthly_performance, fetched above)
  const socialByTenant = new Map<string, { followers: number; views: number }>();
  for (const p of perfRows ?? []) {
    if (socialByTenant.has(p.tenant_id)) continue; // first = latest month (ordered desc)
    socialByTenant.set(p.tenant_id, { followers: Number(p.ttl_followers ?? 0), views: Number(p.total_views ?? 0) });
  }

  // Top email subject lines by open rate (real campaigns, fetched above).
  // Each line is tagged with a heuristic theme (see src/lib/email/themes.ts).
  const subjectLines = (subjRows ?? []).map((s) => ({
    t: s.subject_line as string,
    open: Number(s.open_rate ?? 0),
    ctr: Number(s.ctr ?? 0),
    theme: classifyEmailTheme(s.subject_line),
  }));

  // Email themes: classify every campaign's subject line and aggregate the REAL
  // open/CTR per theme. Derived from the live email_campaigns rows fetched
  // above, so it refreshes on each email sync.
  const themes = aggregateThemes(
    (emailRows ?? []) as Array<{ subject_line: string | null; open_rate: number | null; ctr: number | null }>,
  );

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
    return { clients: [], subjectLines, themes, topCoupons, latestMonth, source: "ads_roi" };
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
      const email = emailByTenant.get(t.id) ?? { open: 0, ctr: 0 };
      const occ = occByTenant.get(t.id) ?? { o30: 0, o60: 0, o90: 0 };
      const social = socialByTenant.get(t.id) ?? { followers: 0, views: 0 };
      return {
        id:     initials(t.name),
        name:   t.name,
        loc:    t.slug,
        open:   email.open,
        ctr:    email.ctr,
        views:  a.visits,
        socialViews: social.views,
        followers:   social.followers,
        netNew: a.leads,
        rev:    a.revenue,
        spend:  a.spend,
        roas:   Math.round(roas * 10) / 10,
        dp:     occ.o30, // "dynamic pricing"/occupancy proxy = current 30-day occupancy
        o30:    occ.o30, o60: occ.o60, o90: occ.o90,
        col:    COLORS[i % COLORS.length],
        score,
      };
    })
    .sort((a, b) => b.score - a.score);

  return { clients, subjectLines, themes, topCoupons, latestMonth, source: "ads_roi" };
}
