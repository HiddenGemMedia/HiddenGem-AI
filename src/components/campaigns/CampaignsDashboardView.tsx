"use client";

import React, { useState, useEffect, useCallback, useMemo } from "react";
import { PageLoader } from "@/components/ui/PageLoader";

/* ────────────────────────── colour tokens ────────────────────────── */
const C = {
  brand:      "#2f66e5",
  brandLight: "rgba(47,102,229,0.10)",
  purple:     "#7c4df3",
  emerald:    "#10b981",
  emeraldBg:  "rgba(16,185,129,0.10)",
  amber:      "#f59e0b",
  amberBg:    "rgba(245,158,11,0.10)",
  red:        "#ef4444",
  redBg:      "rgba(239,68,68,0.10)",
  ink:        "#0f172a",
  sub:        "#64748b",
  muted:      "#94a3b8",
  border:     "#dbe6f3",
  bg:         "#eef4fd",
  surface:    "#ffffff",
  offWhite:   "#f8fafc",
};

/* ────────────────────────── shared styles ────────────────────────── */
const card: React.CSSProperties = {
  background: C.surface,
  borderRadius: 22,
  border: `1px solid ${C.border}`,
  boxShadow: "0 8px 22px rgba(15,23,42,0.04)",
  padding: 26,
};

const sectionLabelStyle: React.CSSProperties = {
  fontSize: 11,
  fontWeight: 700,
  letterSpacing: "0.14em",
  textTransform: "uppercase",
  color: C.sub,
  marginBottom: 16,
  marginTop: 36,
  display: "flex",
  alignItems: "center",
  gap: 10,
};

/* ────────────────────────── section rail ────────────────────────── */
function SectionRail({ num, title }: { num: string; title: string }) {
  return (
    <div style={sectionLabelStyle}>
      <span style={{ color: C.sub }}>{num}</span>
      <span style={{ color: C.sub }}>{title}</span>
      <div style={{ flex: 1, height: 1, background: C.border }}/>
      <div style={{ width: 24, height: 4, borderRadius: 99, background: C.brand }}/>
    </div>
  );
}

/* ────────────────────────── badge ────────────────────────── */
function Badge({ children, color, bg }: { children: React.ReactNode; color: string; bg: string }) {
  return (
    <span style={{ fontSize: 11, fontWeight: 700, padding: "4px 12px", borderRadius: 99, color, background: bg, display: "inline-block" }}>
      {children}
    </span>
  );
}

/* ────────────────────────── kpi card (matches PMSDashboardView exactly) ─────── */
function KpiCard({ icon, value, label, delta, deltaUp, accent }: {
  icon: string; value: string; label: string; delta: string; deltaUp?: boolean | null; accent?: boolean;
}) {
  const bg         = accent ? C.brand : C.surface;
  const textColor  = accent ? "#fff" : C.ink;
  const labelColor = accent ? "rgba(255,255,255,0.65)" : C.sub;
  const iconBg     = accent ? "rgba(255,255,255,0.15)" : C.offWhite;
  let badgeBg: string, badgeColor: string;
  if (accent)               { badgeBg = "rgba(255,255,255,0.18)"; badgeColor = "#fff"; }
  else if (deltaUp === true)  { badgeBg = C.emeraldBg;  badgeColor = "#059669"; }
  else if (deltaUp === false) { badgeBg = C.redBg;      badgeColor = C.red; }
  else                        { badgeBg = C.amberBg;    badgeColor = "#b45309"; }
  return (
    <div style={{ ...card, background: bg, padding: "22px 20px 18px" }}>
      <div style={{ width: 36, height: 36, borderRadius: 10, background: iconBg, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 17, marginBottom: 14 }}>
        {icon}
      </div>
      <div style={{ fontSize: 30, fontWeight: 800, lineHeight: 1, letterSpacing: "-0.04em", marginBottom: 4, color: textColor }}>
        {value}
      </div>
      <div style={{ fontSize: 12, fontWeight: 500, marginBottom: 10, color: labelColor }}>{label}</div>
      <span style={{ fontSize: 11, fontWeight: 700, padding: "3px 10px", borderRadius: 99, background: badgeBg, color: badgeColor }}>{delta}</span>
    </div>
  );
}

/* ────────────────────────── metric mini-grid ────────────────────────── */
function MetricGrid({ rows }: { rows: { label: string; value: string; dark?: boolean }[] }) {
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(2, 1fr)", gap: 10 }}>
      {rows.map(({ label, value, dark }) => (
        <div key={label} style={{
          background: dark ? C.ink : C.offWhite,
          border: dark ? "none" : `1px solid ${C.border}`,
          borderRadius: 12,
          padding: "10px 14px",
        }}>
          <div style={{ fontSize: 10, fontWeight: 700, color: dark ? "rgba(255,255,255,0.5)" : C.muted, textTransform: "uppercase", letterSpacing: "0.1em", marginBottom: 4 }}>
            {label}
          </div>
          <div style={{ fontSize: 18, fontWeight: 800, letterSpacing: "-0.03em", color: dark ? "#fff" : C.ink }}>
            {value}
          </div>
        </div>
      ))}
    </div>
  );
}

/* ────────────────────────── types ────────────────────────── */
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

/* ────────────────────────── formatters ────────────────────────── */
const moneyFmt = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const numFmt   = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
function $m(v: number | null) { return v == null ? "—" : moneyFmt.format(v); }
function nm(v: number | null) { return v == null ? "—" : numFmt.format(v); }
function shortK(v: number | null) { return v == null ? "—" : v >= 1000 ? `${Math.round(v / 1000)}K` : String(v); }
function monthLabel(m: string) {
  return new Date(`${m}T00:00:00`).toLocaleDateString("en-US", { month: "long", year: "numeric" });
}

/* ────────────────────────── build metric rows ────────────────────────── */
function buildMetrics(row: AdsRoiRow, isNewLeads: boolean): { label: string; value: string; dark?: boolean }[] {
  const out: { label: string; value: string; dark?: boolean }[] = [];
  const blended = row.blended_roas ?? row.roas;
  if (row.spend != null)                  out.push({ label: "Spend",                               value: $m(row.spend), dark: true });
  if (row.impressions != null)            out.push({ label: "Impressions",                         value: shortK(row.impressions) });
  if (row.followers_leads != null)        out.push({ label: isNewLeads ? "Leads" : "Followers",    value: nm(row.followers_leads) });
  if (row.cost_per_follower_lead != null) out.push({ label: isNewLeads ? "Cost / Lead" : "Cost / Follower", value: $m(row.cost_per_follower_lead) });
  if (row.email_bookings != null)         out.push({ label: "Email Bookings",                      value: nm(row.email_bookings) });
  if (row.ad_revenue != null)             out.push({ label: "Ad Revenue",                          value: $m(row.ad_revenue) });
  if (row.cost_per_booking != null)       out.push({ label: "Cost / Booking",                      value: $m(row.cost_per_booking) });
  if (blended != null)                    out.push({ label: "Blended ROAS",                        value: `${blended.toFixed(2)}x`, dark: true });
  if (row.total_direct_booking_revenue != null) out.push({ label: "Direct Rev",                   value: $m(row.total_direct_booking_revenue), dark: true });
  if (row.ig_bio_leads != null)           out.push({ label: "IG Bio Leads",                        value: nm(row.ig_bio_leads) });
  if (row.avg_booking_value != null)      out.push({ label: "Avg Booking Value",                   value: $m(row.avg_booking_value) });
  if (row.fb_bookings != null)            out.push({ label: "FB Bookings",                         value: nm(row.fb_bookings) });
  if (row.fb_ads_revenue != null)         out.push({ label: "FB Ad Revenue",                       value: $m(row.fb_ads_revenue) });
  if (row.website_visits != null)         out.push({ label: "Website Visits",                      value: nm(row.website_visits) });
  return out;
}

/* ────────────────────────── main ────────────────────────── */
export default function CampaignsDashboardView({ clientId, clientName }: Props) {
  const [roiRows, setRoiRows]         = useState<AdsRoiRow[]>([]);
  const [loading, setLoading]         = useState(true);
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

  // Must be before early returns (Rules of Hooks)
  const availableMonths = useMemo(() => {
    const s = new Set<string>();
    for (const r of roiRows) { if (r.month) s.add(r.month); }
    return [...s].sort().reverse();
  }, [roiRows]);

  if (loading) return <PageLoader label="Loading campaigns data…" />;

  if (roiRows.length === 0) {
    return (
      <div style={{ fontFamily: "inherit", background: C.bg, color: C.ink, minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center" }}>
        <div style={{ textAlign: "center" }}>
          <div style={{ fontSize: 32, marginBottom: 12 }}>📊</div>
          <div style={{ fontSize: 15, fontWeight: 700, color: C.ink, marginBottom: 8 }}>No campaign data available</div>
          <div style={{ fontSize: 13, color: C.sub }}>
            Campaign data for {clientName} will appear here once the ROI sheet has been synced.
          </div>
        </div>
      </div>
    );
  }

  /* ── Resolve current month ── */
  const latestMonth  = availableMonths[0] ?? null;
  const currentMonth = (selectedMonth === "latest" || !availableMonths.includes(selectedMonth))
    ? latestMonth
    : selectedMonth;

  const activeRows = currentMonth ? roiRows.filter(r => r.month === currentMonth) : roiRows;
  const syncedAt   = activeRows[0]?.synced_at ?? null;

  /* ── Per-type rows ── */
  const followersRow   = activeRows.find(r => r.campaign_type === "followers");
  const retargetRow    = activeRows.find(r => r.campaign_type === "retargeting");
  const newLeadsRow    = activeRows.find(r => r.campaign_type === "new_leads");

  /* ── Aggregate KPIs ── */
  const totalSpend         = activeRows.reduce((s, r) => s + (r.spend ?? 0), 0);
  const totalAdRevenue     = activeRows.reduce((s, r) => s + (r.ad_revenue ?? 0), 0);
  const totalEmailBookings = activeRows.reduce((s, r) => s + (r.email_bookings ?? 0), 0);
  const totalDirectRevenue = activeRows.reduce((s, r) => s + (r.total_direct_booking_revenue ?? 0), 0);
  const blendedRoas        = activeRows.find(r => r.blended_roas != null)?.blended_roas;

  /* ── Promo codes ── */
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

  /* ── Recommended actions (non-promo) ── */
  const recommendations = activeRows
    .filter(r => r.recommended_action)
    .filter(r => !promos.some(p => r.recommended_action?.toUpperCase().includes(p.code)))
    .map(r => ({
      type: r.campaign_type === "followers" ? "Discovery" : r.campaign_type === "retargeting" ? "Retargeting" : "New Leads",
      text: r.recommended_action!,
    }));

  /* ── render ── */
  return (
    <div style={{ fontFamily: "inherit", background: C.bg, color: C.ink, minHeight: "100vh" }}>

      {/* ── HEADER ── */}
      <header style={{
        background: C.surface,
        borderBottom: `1px solid ${C.border}`,
        padding: "0 clamp(16px, 4vw, 36px)",
        height: 64,
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        boxShadow: "0 2px 12px rgba(15,23,42,0.04)",
        position: "sticky",
        top: 0,
        zIndex: 100,
        gap: 16,
      }}>
        <div style={{ fontWeight: 800, fontSize: 18, letterSpacing: "-0.04em", display: "flex", alignItems: "center", gap: 10, color: C.ink, flexShrink: 0 }}>
          <div style={{ width: 28, height: 28, background: C.brand, borderRadius: 8, display: "flex", alignItems: "center", justifyContent: "center", color: "white", fontSize: 13, fontWeight: 700 }}>✦</div>
          Campaigns{clientName ? ` · ${clientName}` : ""}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          {syncedAt && (
            <div style={{ display: "flex", alignItems: "center", gap: 7, background: C.emeraldBg, color: "#059669", fontSize: 12, fontWeight: 600, padding: "6px 14px", borderRadius: 99, border: `1px solid rgba(16,185,129,0.20)` }}>
              <div style={{ width: 7, height: 7, background: C.emerald, borderRadius: "50%" }}/>
              Synced {new Date(syncedAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}
            </div>
          )}
          {/* Always render the month select so it's always visible */}
          <select
            value={currentMonth ?? ""}
            onChange={e => setSelectedMonth(e.target.value)}
            disabled={availableMonths.length <= 1}
            style={{ fontFamily: "inherit", fontSize: 13, fontWeight: 600, border: `1.5px solid ${C.border}`, borderRadius: 10, padding: "7px 14px", background: C.surface, cursor: availableMonths.length > 1 ? "pointer" : "default", outline: "none", color: C.ink, opacity: availableMonths.length <= 1 ? 0.7 : 1 }}
          >
            {availableMonths.map(m => (
              <option key={m} value={m}>{monthLabel(m)}</option>
            ))}
          </select>
        </div>
      </header>

      <main style={{ padding: "clamp(16px, 4vw, 28px) clamp(16px, 4vw, 36px) 60px", maxWidth: 1480, margin: "0 auto" }}>

        {/* ── 01 SUMMARY KPIs ── */}
        <SectionRail num="01" title="Campaign Summary" />
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 16 }}>
          <KpiCard
            icon="💸" accent
            value={$m(totalSpend > 0 ? totalSpend : null)}
            label="Total Ad Spend"
            delta={currentMonth ? monthLabel(currentMonth) : "All months"}
            deltaUp={null}
          />
          <KpiCard
            icon="💰"
            value={$m(totalAdRevenue > 0 ? totalAdRevenue : null)}
            label="Ad Revenue"
            delta={totalAdRevenue > totalSpend ? "Positive return" : totalAdRevenue > 0 ? "Attributed from ads" : "No revenue data"}
            deltaUp={totalAdRevenue > 0 ? totalAdRevenue >= totalSpend : null}
          />
          <KpiCard
            icon="📊"
            value={blendedRoas != null ? `${blendedRoas.toFixed(2)}x` : "—"}
            label="Blended ROAS"
            delta={blendedRoas != null ? (blendedRoas >= 3 ? "Strong performance" : blendedRoas >= 1 ? "Moderate return" : "Below breakeven") : "Revenue ÷ spend"}
            deltaUp={blendedRoas != null ? blendedRoas >= 2 : null}
          />
          <KpiCard
            icon="📧"
            value={nm(totalEmailBookings > 0 ? totalEmailBookings : null)}
            label="Email Bookings"
            delta={totalEmailBookings > 0 ? `${totalEmailBookings} booking${totalEmailBookings !== 1 ? "s" : ""} tracked` : "From campaigns"}
            deltaUp={totalEmailBookings > 0 ? true : null}
          />
          {totalDirectRevenue > 0 && (
            <KpiCard
              icon="🏠"
              value={$m(totalDirectRevenue)}
              label="Direct Booking Rev"
              delta="Total direct channel"
              deltaUp={null}
            />
          )}
        </div>

        {/* ── 02 CAMPAIGN BREAKDOWN ── */}
        <SectionRail num="02" title="Campaign Type Breakdown" />
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: 20 }}>

          {followersRow && (
            <div style={card}>
              <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", marginBottom: 18 }}>
                <div>
                  <div style={{ fontSize: 15, fontWeight: 700, letterSpacing: "-0.03em", color: C.ink }}>Discovery</div>
                  <div style={{ fontSize: 12, color: C.sub, marginTop: 2 }}>Followers growth campaign</div>
                </div>
                <Badge color="#059669" bg={C.emeraldBg}>Top-of-funnel</Badge>
              </div>
              <MetricGrid rows={buildMetrics(followersRow, false)} />
              {followersRow.recommended_action && !promos.some(p => followersRow.recommended_action?.toUpperCase().includes(p.code)) && (
                <div style={{ marginTop: 14, padding: "8px 12px", background: C.brandLight, borderRadius: 10, fontSize: 12, color: C.ink }}>
                  <span style={{ fontWeight: 700, color: C.brand }}>Recommended · </span>
                  {followersRow.recommended_action}
                </div>
              )}
            </div>
          )}

          {retargetRow && (
            <div style={card}>
              <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", marginBottom: 18 }}>
                <div>
                  <div style={{ fontSize: 15, fontWeight: 700, letterSpacing: "-0.03em", color: C.ink }}>Retargeting</div>
                  <div style={{ fontSize: 12, color: C.sub, marginTop: 2 }}>High-intent conversion campaign</div>
                </div>
                <Badge color="#b45309" bg={C.amberBg}>Conversion</Badge>
              </div>
              <MetricGrid rows={buildMetrics(retargetRow, false)} />
              {retargetRow.recommended_action && !promos.some(p => retargetRow.recommended_action?.toUpperCase().includes(p.code)) && (
                <div style={{ marginTop: 14, padding: "8px 12px", background: C.brandLight, borderRadius: 10, fontSize: 12, color: C.ink }}>
                  <span style={{ fontWeight: 700, color: C.brand }}>Recommended · </span>
                  {retargetRow.recommended_action}
                </div>
              )}
            </div>
          )}

          {newLeadsRow && (
            <div style={card}>
              <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", marginBottom: 18 }}>
                <div>
                  <div style={{ fontSize: 15, fontWeight: 700, letterSpacing: "-0.03em", color: C.ink }}>New Leads</div>
                  <div style={{ fontSize: 12, color: C.sub, marginTop: 2 }}>Lead generation campaign</div>
                </div>
                <Badge color={C.brand} bg={C.brandLight}>Lead gen</Badge>
              </div>
              <MetricGrid rows={buildMetrics(newLeadsRow, true)} />
              {newLeadsRow.recommended_action && !promos.some(p => newLeadsRow.recommended_action?.toUpperCase().includes(p.code)) && (
                <div style={{ marginTop: 14, padding: "8px 12px", background: C.brandLight, borderRadius: 10, fontSize: 12, color: C.ink }}>
                  <span style={{ fontWeight: 700, color: C.brand }}>Recommended · </span>
                  {newLeadsRow.recommended_action}
                </div>
              )}
            </div>
          )}

        </div>

        {/* Standalone recommendations (non-promo, multi-line) */}
        {recommendations.length > 0 && (
          <div style={{ marginTop: 16, display: "flex", flexDirection: "column", gap: 8 }}>
            {recommendations.map(r => (
              <div key={r.type} style={{ display: "flex", alignItems: "flex-start", gap: 10, background: C.brandLight, borderRadius: 12, border: `1px solid rgba(47,102,229,0.18)`, padding: "10px 16px" }}>
                <span style={{ fontSize: 11, fontWeight: 700, color: C.brand, flexShrink: 0, textTransform: "uppercase", letterSpacing: "0.08em", paddingTop: 1 }}>
                  {r.type} ·
                </span>
                <span style={{ fontSize: 12, color: C.ink }}>{r.text}</span>
              </div>
            ))}
          </div>
        )}

        {/* ── 03 PROMO CODE ANALYSIS ── */}
        <SectionRail num="03" title="Promo Code Analysis" />

        {promos.length === 0 ? (
          <div style={{ ...card, textAlign: "center", padding: "40px 26px" }}>
            <div style={{ fontSize: 28, marginBottom: 10 }}>🏷️</div>
            <div style={{ fontSize: 14, fontWeight: 700, color: C.ink, marginBottom: 6 }}>No promo code data for this client</div>
            <div style={{ fontSize: 12, color: C.sub }}>Promo code usage will appear here when noted in the ROI sheet.</div>
          </div>
        ) : (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 16 }}>
            {promos.map((p, i) => (
              <div key={i} style={card}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 16 }}>
                  <code style={{ fontSize: 15, fontWeight: 800, letterSpacing: "0.04em", color: C.brand, background: C.brandLight, padding: "4px 12px", borderRadius: 8 }}>
                    {p.code}
                  </code>
                  {p.uses != null && (
                    <Badge color={C.sub} bg={C.offWhite}>{p.uses} use{p.uses !== 1 ? "s" : ""}</Badge>
                  )}
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                  <div style={{ background: C.offWhite, border: `1px solid ${C.border}`, borderRadius: 12, padding: "10px 14px" }}>
                    <div style={{ fontSize: 10, fontWeight: 700, color: C.muted, textTransform: "uppercase", letterSpacing: "0.1em", marginBottom: 4 }}>Uses</div>
                    <div style={{ fontSize: 22, fontWeight: 800, letterSpacing: "-0.03em", color: C.ink }}>{p.uses ?? "—"}</div>
                  </div>
                  <div style={{ background: C.offWhite, border: `1px solid ${C.border}`, borderRadius: 12, padding: "10px 14px" }}>
                    <div style={{ fontSize: 10, fontWeight: 700, color: C.muted, textTransform: "uppercase", letterSpacing: "0.1em", marginBottom: 4 }}>Revenue</div>
                    <div style={{ fontSize: 22, fontWeight: 800, letterSpacing: "-0.03em", color: C.ink }}>
                      {p.revenue != null ? `$${p.revenue.toLocaleString("en-US", { maximumFractionDigits: 0 })}` : "—"}
                    </div>
                  </div>
                </div>
                {p.note && (
                  <div style={{ marginTop: 12, fontSize: 11, color: C.sub, borderTop: `1px solid ${C.border}`, paddingTop: 12 }}>{p.note}</div>
                )}
              </div>
            ))}
          </div>
        )}

      </main>
    </div>
  );
}
