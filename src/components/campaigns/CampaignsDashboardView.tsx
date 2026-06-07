"use client";

import { useState, useEffect, useCallback, useMemo } from "react";
import { ChevronDown } from "lucide-react";
import { PageLoader } from "@/components/ui/PageLoader";

// ── types ──────────────────────────────────────────────────────────────────

type AdsRoiRow = {
  campaign_type: string;
  month: string | null;
  spend: number | null;
  impressions: number | null;
  website_visits: number | null;
  followers_leads: number | null;
  cost_per_follower_lead: number | null;
  fb_bookings: number | null;
  fb_ads_revenue: number | null;
  fb_roas: number | null;
  ig_bio_leads: number | null;
  email_bookings: number | null;
  avg_booking_value: number | null;
  cost_per_booking: number | null;
  pct_booking_value_spend: number | null;
  ad_revenue: number | null;
  roas: number | null;
  blended_roas: number | null;
  total_direct_booking_revenue: number | null;
  recommended_action: string | null;
  synced_at: string | null;
};

type Props = { clientId: string; clientName: string };

// ── formatters ─────────────────────────────────────────────────────────────

const moneyFmt = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const numFmt   = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
function $m(v: number | null) { return v == null ? "—" : moneyFmt.format(v); }
function nm(v: number | null) { return v == null ? "—" : numFmt.format(v); }
function shortK(v: number | null) {
  if (v == null) return "—";
  return v >= 1000 ? `${Math.round(v / 1000)}K` : String(v);
}
function monthLabel(m: string) {
  return new Date(`${m}T00:00:00`).toLocaleDateString("en-US", { month: "long", year: "numeric" });
}
function syncLabel(iso: string) {
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

// ── stat card ──────────────────────────────────────────────────────────────

function StatCard({ label, value, dark = false }: { label: string; value: string; dark?: boolean }) {
  return (
    <div className={`rounded-[18px] px-5 py-5 ${dark ? "bg-[#0f1e3c]" : "border border-[#dbe6f3] bg-white"}`}>
      <div className="text-[11px] font-semibold uppercase tracking-[0.08em] text-slate-400">{label}</div>
      <div className={`mt-1.5 text-[26px] font-bold tracking-[-0.04em] ${dark ? "text-white" : "text-slate-900"}`}>
        {value}
      </div>
    </div>
  );
}

// ── campaign tab content ───────────────────────────────────────────────────

function CampaignTabContent({ row }: { row: AdsRoiRow }) {
  const blended = row.blended_roas ?? row.roas;
  const isNewLeads = row.campaign_type === "new_leads";

  type CardDef = { label: string; value: string; dark?: boolean; wide?: boolean };
  const cards: CardDef[] = [];

  if (row.spend != null)               cards.push({ label: "Spend",                          value: $m(row.spend), dark: true });
  if (row.impressions != null)         cards.push({ label: "Impressions",                    value: shortK(row.impressions) });
  if (row.followers_leads != null)     cards.push({ label: isNewLeads ? "Leads" : "Followers", value: nm(row.followers_leads) });
  if (row.cost_per_follower_lead != null) cards.push({ label: isNewLeads ? "Cost / Lead" : "Cost / Follower", value: $m(row.cost_per_follower_lead) });
  if (row.email_bookings != null)      cards.push({ label: "Email Bookings",                 value: nm(row.email_bookings) });
  if (row.avg_booking_value != null)   cards.push({ label: "Avg Booking Value",              value: $m(row.avg_booking_value) });
  if (row.cost_per_booking != null)    cards.push({ label: "Cost / Booking",                 value: $m(row.cost_per_booking) });
  if (blended != null)                 cards.push({ label: "Blended ROAS",                   value: `${blended.toFixed(2)}x`, dark: true });
  if (row.total_direct_booking_revenue != null) cards.push({ label: "Total Direct Booking Revenue", value: $m(row.total_direct_booking_revenue), dark: true, wide: true });
  if (row.ig_bio_leads != null)        cards.push({ label: "IG Bio Leads",                   value: nm(row.ig_bio_leads) });
  if (row.ad_revenue != null)          cards.push({ label: "Ad Revenue",                     value: $m(row.ad_revenue) });
  if (row.fb_bookings != null)         cards.push({ label: "FB Bookings",                    value: nm(row.fb_bookings) });
  if (row.fb_ads_revenue != null)      cards.push({ label: "FB Ad Revenue",                  value: $m(row.fb_ads_revenue) });
  if (row.website_visits != null)      cards.push({ label: "Website Visits",                 value: nm(row.website_visits) });
  if (row.roas != null && blended == null) cards.push({ label: "ROAS", value: `${row.roas.toFixed(2)}x`, dark: true });

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        {cards.map((c) => (
          <div key={c.label} className={c.wide ? "col-span-2" : ""}>
            <StatCard label={c.label} value={c.value} dark={c.dark} />
          </div>
        ))}
      </div>
      {row.recommended_action && (
        <div className="rounded-[14px] border border-[#dbe6f3] bg-[rgba(239,246,255,0.6)] px-5 py-3">
          <span className="text-[11px] font-bold uppercase tracking-[0.12em] text-slate-400">Recommended Action · </span>
          <span className="text-[12px] font-medium text-slate-700">{row.recommended_action}</span>
        </div>
      )}
    </div>
  );
}

// ── main ───────────────────────────────────────────────────────────────────

export default function CampaignsDashboardView({ clientId, clientName }: Props) {
  const [roiRows, setRoiRows]     = useState<AdsRoiRow[]>([]);
  const [loading, setLoading]     = useState(true);
  const [activeTab, setActiveTab] = useState<string>("Discovery");
  const [selectedMonth, setSelectedMonth] = useState<string>("latest");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/v1/clients/${clientId}/ads-roi`, { headers: { "X-Dashboard-Session": "1" } });
      if (res.ok) {
        const j = await res.json();
        setRoiRows(j.data?.rows ?? j.rows ?? []);
      }
    } finally {
      setLoading(false);
    }
  }, [clientId]);

  useEffect(() => { load(); }, [load]);

  // All available months, most recent first — must be before any early returns
  const availableMonths = useMemo(() => {
    const s = new Set<string>();
    for (const r of roiRows) { if (r.month) s.add(r.month); }
    return [...s].sort().reverse();
  }, [roiRows]);

  if (loading) return <PageLoader label="Loading campaigns data…" />;

  if (roiRows.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4 px-6 py-24 text-center">
        <p className="text-[15px] font-semibold text-slate-800">No campaign data available</p>
        <p className="mt-1 text-[13px] text-slate-500">
          Campaign data for {clientName} will appear here once the ROI sheet has been synced.
        </p>
      </div>
    );
  }

  const latestMonth  = availableMonths[0] ?? null;
  const currentMonth = selectedMonth === "latest" || !availableMonths.includes(selectedMonth)
    ? latestMonth
    : selectedMonth;

  const activeRows = currentMonth ? roiRows.filter(r => r.month === currentMonth) : roiRows;
  const syncedAt   = activeRows[0]?.synced_at ?? null;

  // ── Aggregate summary across all campaign types ─────────────────────────
  const totalSpend          = activeRows.reduce((s, r) => s + (r.spend ?? 0), 0);
  const totalAdRevenue      = activeRows.reduce((s, r) => s + (r.ad_revenue ?? 0), 0);
  const totalEmailBookings  = activeRows.reduce((s, r) => s + (r.email_bookings ?? 0), 0);
  const totalDirectRevenue  = activeRows.reduce((s, r) => s + (r.total_direct_booking_revenue ?? 0), 0);
  const blendedRoas         = activeRows.find(r => r.blended_roas != null)?.blended_roas;

  type StatItem = { label: string; value: string };
  const statItems: StatItem[] = [
    { label: "Ad Spend",       value: $m(totalSpend > 0 ? totalSpend : null) },
    { label: "Ad Revenue",     value: $m(totalAdRevenue > 0 ? totalAdRevenue : null) },
    { label: "Blended ROAS",   value: blendedRoas != null ? `${blendedRoas.toFixed(2)}x` : "—" },
    { label: "Email Bookings", value: nm(totalEmailBookings > 0 ? totalEmailBookings : null) },
    ...(totalDirectRevenue > 0 ? [{ label: "Direct Rev", value: $m(totalDirectRevenue) }] : []),
  ];

  // ── Tabs ────────────────────────────────────────────────────────────────
  const TAB_TO_TYPE: Record<string, string> = {
    Discovery:   "followers",
    Retargeting: "retargeting",
    "New Leads": "new_leads",
  };
  const availableTabs = Object.keys(TAB_TO_TYPE).filter(
    tab => activeRows.some(r => r.campaign_type === TAB_TO_TYPE[tab])
  );
  const currentTab = availableTabs.includes(activeTab) ? activeTab : (availableTabs[0] ?? "Discovery");
  const currentRow = activeRows.find(r => r.campaign_type === TAB_TO_TYPE[currentTab]);

  // ── Promo code analysis ─────────────────────────────────────────────────
  type PromoEntry = { code: string; uses: number | null; revenue: number | null; note: string | null };
  const promos: PromoEntry[] = [];
  for (const row of activeRows) {
    const raw = row.recommended_action?.trim();
    if (!raw) continue;
    const m1 = raw.match(/^([A-Z0-9_-]{3,})\s+(\d+)\s+uses?\s*[·•\-]\s*\$?([\d,]+\.?\d*)/i);
    if (m1) { promos.push({ code: m1[1].toUpperCase(), uses: parseInt(m1[2]), revenue: parseFloat(m1[3].replace(/,/g, "")), note: null }); continue; }
    const m2 = raw.match(/^(\d+)\s+([A-Z0-9_-]{2,})\s+code\s+usages?/i);
    if (m2) { promos.push({ code: m2[2].toUpperCase(), uses: parseInt(m2[1]), revenue: null, note: raw }); continue; }
    const m3 = raw.match(/\b([A-Z0-9_-]{4,})\b.*?(\d+)\s+uses?/i);
    if (m3) promos.push({ code: m3[1].toUpperCase(), uses: parseInt(m3[2]), revenue: null, note: raw });
  }

  // ── render ───────────────────────────────────────────────────────────────
  return (
    <div
      className="relative min-h-full overflow-y-auto text-slate-900"
      style={{
        background: `
          radial-gradient(circle at top right, rgba(47,102,229,0.1), transparent 32%),
          radial-gradient(circle at bottom left, rgba(191,90,242,0.07), transparent 28%),
          #eef4fd
        `,
      }}
    >
      <div className="mx-auto max-w-[1420px] px-4 pb-24 pt-6 sm:px-8 lg:px-12 xl:px-16">

        {/* ── Header ───────────────────────────────────────────────────── */}
        <div className="mb-8 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h1 className="text-[28px] font-semibold tracking-[-0.04em] text-slate-900 sm:text-[34px]">
              Campaign Performance
            </h1>
            <p className="mt-1 text-[13px] font-medium text-slate-500">
              {currentMonth ? monthLabel(currentMonth) : ""}
              {syncedAt ? ` · Synced ${syncLabel(syncedAt)}` : ""}
            </p>
          </div>

          {availableMonths.length > 1 && (
            <div className="flex flex-col items-start gap-1 min-w-[160px]">
              <span className="text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-400">Month</span>
              <div className="relative w-full">
                <select
                  value={currentMonth ?? ""}
                  onChange={(e) => setSelectedMonth(e.target.value)}
                  className="w-full appearance-none rounded-full border border-[rgba(47,102,229,0.16)] bg-white px-4 py-2.5 pr-9 text-center text-[13px] font-semibold text-slate-700 outline-none transition focus:border-[var(--brand)]"
                >
                  {availableMonths.map(m => (
                    <option key={m} value={m}>{monthLabel(m)}</option>
                  ))}
                </select>
                <ChevronDown className="pointer-events-none absolute right-4 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
              </div>
            </div>
          )}
        </div>

        {/* ── Stats bar ────────────────────────────────────────────────── */}
        <div className="mb-10 overflow-hidden rounded-[32px] border border-[rgba(211,223,244,0.92)] bg-white shadow-[0_10px_24px_rgba(15,23,42,0.04)]">
          <div className="flex flex-wrap">
            {statItems.map(({ label, value }) => (
              <div
                key={label}
                className="flex min-h-[108px] w-1/2 flex-col justify-center border-b border-r border-[rgba(211,223,244,0.92)] px-4 py-5 text-center sm:w-auto sm:flex-1 last:border-r-0 [&:nth-last-child(-n+2)]:border-b-0 sm:[&:nth-last-child(-n+5)]:border-b-0"
              >
                <div className="text-[10px] font-bold uppercase tracking-[0.16em] text-slate-400">{label}</div>
                <div className="mt-3 text-[clamp(16px,1.2vw,22px)] font-semibold leading-none tracking-[-0.03em] text-slate-900">
                  {value}
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* ── 01 Promo Code Analysis ────────────────────────────────────── */}
        <div className="flex items-center gap-3">
          <span className="text-[12px] font-semibold uppercase tracking-[0.14em] text-slate-500">01</span>
          <span className="text-[12px] font-semibold uppercase tracking-[0.14em] text-slate-500">Promo Code Analysis</span>
          <div className="h-px flex-1 bg-[#dbe6f3]" />
          <div className="h-1.5 w-10 rounded-full bg-[#2f66e5]" />
        </div>

        {promos.length === 0 ? (
          <div className="mt-5 mb-10 rounded-[28px] border border-[#dbe6f3] bg-white px-7 py-10 shadow-[0_10px_26px_rgba(15,23,42,0.04)] flex flex-col items-center justify-center text-center gap-2">
            <div className="text-[28px]">🏷️</div>
            <div className="text-[14px] font-semibold text-slate-700">No promo code data for this client</div>
            <div className="text-[12px] text-slate-400 max-w-xs">Promo code usage will appear here when noted in the ROI sheet.</div>
          </div>
        ) : (
          <div className="mt-5 mb-10 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {promos.map((p, i) => (
              <div key={i} className="rounded-[24px] border border-[#dbe6f3] bg-white px-6 py-5 shadow-[0_6px_18px_rgba(15,23,42,0.04)]">
                <div className="flex items-center justify-between mb-4">
                  <code className="text-[15px] font-bold tracking-wide text-slate-900 bg-[rgba(47,102,229,0.08)] px-3 py-1 rounded-lg">
                    {p.code}
                  </code>
                  {p.uses != null && (
                    <span className="text-[11px] font-semibold text-slate-500 bg-slate-100 px-2 py-1 rounded-full">
                      {p.uses} use{p.uses !== 1 ? "s" : ""}
                    </span>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <div className="text-[10px] font-bold uppercase tracking-[0.14em] text-slate-400">Uses</div>
                    <div className="mt-1 text-[20px] font-bold tracking-[-0.03em] text-slate-900">{p.uses ?? "—"}</div>
                  </div>
                  <div>
                    <div className="text-[10px] font-bold uppercase tracking-[0.14em] text-slate-400">Revenue</div>
                    <div className="mt-1 text-[20px] font-bold tracking-[-0.03em] text-slate-900">
                      {p.revenue != null ? `$${p.revenue.toLocaleString("en-US", { maximumFractionDigits: 0 })}` : "—"}
                    </div>
                  </div>
                </div>
                {p.note && p.note !== `${p.code} ${p.uses} uses` && (
                  <p className="mt-3 text-[11px] text-slate-500 leading-relaxed border-t border-[#dbe6f3] pt-3">{p.note}</p>
                )}
              </div>
            ))}
          </div>
        )}

        {/* ── 02 Campaign Stats ─────────────────────────────────────────── */}
        <div className="flex items-center gap-3">
          <span className="text-[12px] font-semibold uppercase tracking-[0.14em] text-slate-500">02</span>
          <span className="text-[12px] font-semibold uppercase tracking-[0.14em] text-slate-500">Campaign Stats</span>
          <div className="h-px flex-1 bg-[#dbe6f3]" />
          <div className="h-1.5 w-10 rounded-full bg-[#2f66e5]" />
        </div>

        <div className="mt-5 rounded-[28px] border border-[#dbe6f3] bg-white px-7 pb-7 pt-6 shadow-[0_10px_26px_rgba(15,23,42,0.04)]">
          {availableTabs.length > 0 ? (
            <>
              <div className="mb-5 flex gap-0 border-b border-[#dbe6f3]">
                {availableTabs.map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setActiveTab(tab)}
                    className={`mr-6 pb-3 pt-1 text-[14px] font-semibold transition-colors ${
                      currentTab === tab
                        ? "border-b-2 border-slate-900 text-slate-900"
                        : "text-slate-400 hover:text-slate-600"
                    }`}
                  >
                    {tab}
                  </button>
                ))}
              </div>
              {currentRow
                ? <CampaignTabContent row={currentRow} />
                : <p className="text-[13px] text-slate-400 py-4">No data for this campaign type.</p>
              }
            </>
          ) : (
            <p className="text-[13px] text-slate-400 py-4">No campaign stats available in ROI sheet.</p>
          )}
        </div>

      </div>
    </div>
  );
}
