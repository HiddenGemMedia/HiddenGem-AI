"use client";

import dynamic from "next/dynamic";

const Chart = dynamic(() => import("react-apexcharts"), { ssr: false });

const INDIGO = "#6366F1";
const EMERALD = "#10B981";
const AMBER = "#F59E0B";
const RED = "#EF4444";
const PURPLE = "#8B5CF6";
const MUTED = "#64748b";
const BORDER = "#dbe6f3";
const SURFACE = "#FFFFFF";
const BG = "#eef4fd";

const days = ["Jun 1","Jun 2","Jun 3","Jun 4","Jun 5","Jun 6","Jun 7","Jun 8","Jun 9","Jun 10","Jun 11","Jun 12"];

const capiEvents = [
  { emoji: "🔍", label: "Searches",   stage: "ToF", stageColor: INDIGO,  count: 2341, pct: 100 },
  { emoji: "👁",  label: "ViewContent",stage: "MoF", stageColor: AMBER,   count: 1187, pct: 50  },
  { emoji: "🛒",  label: "Checkouts",  stage: "MoF", stageColor: AMBER,   count: 284,  pct: 28  },
  { emoji: "⚠️",  label: "Abandoned",  stage: "BoF", stageColor: RED,     count: 82,   pct: 35  },
  { emoji: "✅",  label: "Purchases",  stage: "BoF", stageColor: EMERALD, count: 38,   pct: 16  },
  { emoji: "📧",  label: "Leads",      stage: "ToF", stageColor: PURPLE,  count: 612,  pct: 48  },
];

const utmRows = [
  { source: "meta",     medium: "paid_social", sessions: 1840, bookings: 18, revenue: 19980 },
  { source: "google",   medium: "organic",     sessions: 920,  bookings: 9,  revenue: 9990  },
  { source: "email",    medium: "email",       sessions: 480,  bookings: 6,  revenue: 6660  },
  { source: "direct",   medium: "none",        sessions: 360,  bookings: 4,  revenue: 4440  },
  { source: "linkinbio",medium: "organic",     sessions: 210,  bookings: 1,  revenue: 1110  },
];

const journeyData = [
  { source: "Meta Ad → Email",  steps: ["Meta Ad","Email Capture","Email Flow","Landing Page"], days: 22, bookings: 14, color: INDIGO  },
  { source: "Meta Ad → Direct", steps: ["Meta Ad","Landing Page","Checkout"],                   days: 8,  bookings: 10, color: PURPLE  },
  { source: "Promo Code",       steps: ["Meta Ad","Promo Code","Direct Book"],                  days: 3,  bookings: 7,  color: AMBER   },
  { source: "Retargeting",      steps: ["Website Visit","Retarget Ad","Checkout"],              days: 5,  bookings: 7,  color: EMERALD },
];

const abandonData = [
  { name: "Treetop Escape – 3 nights",    client: "Treetop Escapes", value: 3840, count: 18 },
  { name: "Lakehouse Suite – 2 nights",   client: "Stay Saluda",     value: 2240, count: 12 },
  { name: "Starlight Cabin – 4 nights",   client: "Starlight Haven", value: 4480, count: 8  },
  { name: "Riverside Retreat – 3 nights", client: "Asheville River", value: 2640, count: 8  },
  { name: "Paradise Villa – 2 nights",    client: "Paradise Point",  value: 3200, count: 7  },
  { name: "Taberg Falls Loft – 1 night",  client: "Taberg Falls",    value: 1840, count: 5  },
];

const promoData = [
  { code: "HIDDEN15",  desc: "ToF Email Promo",    uses: 28, revenue: 24640, max: 40 },
  { code: "GIVEAWAY10",desc: "Giveaway Campaign",  uses: 19, revenue: 14820, max: 40 },
  { code: "EARLYBIRD", desc: "Lead Magnet",         uses: 14, revenue: 12320, max: 40 },
  { code: "SUMMER20",  desc: "Retarget Offer",      uses: 9,  revenue: 9900,  max: 40 },
];

const surveyData = [
  { label: "Meta Ad",           pct: 42, color: INDIGO  },
  { label: "Instagram Organic", pct: 21, color: PURPLE  },
  { label: "Google Search",     pct: 18, color: AMBER   },
  { label: "Friend Referral",   pct: 11, color: EMERALD },
  { label: "Email",             pct: 8,  color: RED     },
];

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 11, fontWeight: 700, letterSpacing: "0.1em", textTransform: "uppercase", color: MUTED, marginBottom: 16, marginTop: 40 }}>
      <span>{children}</span>
      <span style={{ flex: 1, height: 1, background: BORDER }} />
    </div>
  );
}

function Delta({ up, children }: { up?: boolean; children: React.ReactNode }) {
  const bg = up === undefined ? "rgba(245,158,11,0.1)" : up ? "rgba(16,185,129,0.1)" : "rgba(239,68,68,0.09)";
  const color = up === undefined ? AMBER : up ? EMERALD : RED;
  return <span style={{ fontSize: 11, fontWeight: 700, padding: "2px 7px", borderRadius: 6, background: bg, color }}>{children}</span>;
}

function KpiCard({ accent, label, value, valueColor, sub }: { accent: string; label: string; value: string; valueColor?: string; sub: React.ReactNode }) {
  return (
    <div style={{ background: SURFACE, border: `1px solid ${BORDER}`, borderRadius: 18, padding: "20px 22px", position: "relative", overflow: "hidden", boxShadow: "0 8px 22px rgba(15,23,42,0.04)" }}>
      <div style={{ position: "absolute", top: 0, left: 0, right: 0, height: 3, borderRadius: "18px 18px 0 0", background: accent }} />
      <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase", color: MUTED, marginBottom: 8 }}>{label}</div>
      <div style={{ fontSize: 28, fontWeight: 600, letterSpacing: "-0.03em", lineHeight: 1, marginBottom: 6, color: valueColor ?? "#0A0A0A" }}>{value}</div>
      <div style={{ fontSize: 11, color: MUTED, display: "flex", alignItems: "center", gap: 5 }}>{sub}</div>
    </div>
  );
}

function ChartCard({ title, sub, headerRight, children }: { title: string; sub?: string; headerRight?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div style={{ background: SURFACE, border: `1px solid ${BORDER}`, borderRadius: 20, padding: 24, boxShadow: "0 8px 22px rgba(15,23,42,0.04)" }}>
      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", marginBottom: 20 }}>
        <div>
          <div style={{ fontSize: 13, fontWeight: 800, marginBottom: 3 }}>{title}</div>
          {sub && <div style={{ fontSize: 11, color: MUTED }}>{sub}</div>}
        </div>
        {headerRight}
      </div>
      {children}
    </div>
  );
}

export default function TrackingDashboardView() {
  const capiOptions: ApexCharts.ApexOptions = {
    chart: { type: "line", toolbar: { show: false }, sparkline: { enabled: false } },
    stroke: { curve: "smooth", width: 2 },
    fill: { type: "gradient", gradient: { shadeIntensity: 1, opacityFrom: 0.15, opacityTo: 0.01 } },
    colors: [INDIGO, AMBER, EMERALD],
    xaxis: { categories: days, labels: { style: { fontFamily: "inherit", fontSize: "10px", colors: MUTED } }, axisBorder: { show: false }, axisTicks: { show: false } },
    yaxis: { labels: { style: { fontFamily: "inherit", fontSize: "10px", colors: MUTED } } },
    grid: { borderColor: "#F0EEE8", strokeDashArray: 3 },
    legend: { show: false },
    tooltip: { shared: true, intersect: false },
    markers: { size: 3 },
  };

  const capiSeries = [
    { name: "Searches",  data: [180,210,195,230,205,248,212,264,240,278,255,290] },
    { name: "Checkouts", data: [18,22,20,26,21,28,24,30,27,32,29,34] },
    { name: "Purchases", data: [2,3,3,4,3,4,3,4,4,5,4,5] },
  ];

  const utmDonutOptions: ApexCharts.ApexOptions = {
    chart: { type: "donut" },
    colors: [INDIGO, EMERALD, AMBER, PURPLE, RED],
    labels: utmRows.map(r => r.source),
    legend: { position: "right", fontSize: "11px", fontFamily: "inherit", fontWeight: 600, labels: { colors: MUTED } },
    plotOptions: { pie: { donut: { size: "68%" } } },
    stroke: { width: 0 },
    tooltip: { y: { formatter: (v: number) => `$${v.toLocaleString()}` } },
  };

  const brandedOptions: ApexCharts.ApexOptions = {
    chart: { type: "bar", toolbar: { show: false } },
    colors: [INDIGO],
    plotOptions: { bar: { borderRadius: 6, columnWidth: "60%" } },
    xaxis: { categories: days, labels: { style: { fontFamily: "inherit", fontSize: "10px", colors: MUTED } }, axisBorder: { show: false }, axisTicks: { show: false } },
    yaxis: { labels: { style: { fontFamily: "inherit", fontSize: "10px", colors: MUTED } } },
    grid: { borderColor: "#F0EEE8", strokeDashArray: 3 },
    legend: { show: false },
    dataLabels: { enabled: false },
  };

  const surveyDonutOptions: ApexCharts.ApexOptions = {
    chart: { type: "donut" },
    colors: surveyData.map(s => s.color),
    labels: surveyData.map(s => s.label),
    legend: { show: false },
    plotOptions: { pie: { donut: { size: "60%" } } },
    stroke: { width: 0 },
    tooltip: { y: { formatter: (v: number) => `${v}%` } },
  };

  const budgetOptions: ApexCharts.ApexOptions = {
    chart: { type: "bar", toolbar: { show: false }, stacked: true },
    colors: [INDIGO, PURPLE, AMBER, EMERALD],
    plotOptions: { bar: { borderRadius: 4, columnWidth: "70%" } },
    xaxis: { categories: days, labels: { style: { fontFamily: "inherit", fontSize: "10px", colors: MUTED } }, axisBorder: { show: false }, axisTicks: { show: false } },
    yaxis: { labels: { style: { fontFamily: "inherit", fontSize: "10px", colors: MUTED }, formatter: (v: number) => `$${v}` } },
    grid: { borderColor: "#F0EEE8", strokeDashArray: 3 },
    legend: { show: false },
    dataLabels: { enabled: false },
  };

  return (
    <div style={{ background: BG, minHeight: "100%", WebkitFontSmoothing: "antialiased" }}>
      <div style={{ maxWidth: 1280, margin: "0 auto", padding: "32px 32px 80px" }}>

        {/* ROAS Banner */}
        <div style={{ background: "linear-gradient(135deg, #0A0A0A 0%, #1a1a2e 100%)", borderRadius: 20, padding: "28px 32px", display: "flex", alignItems: "center", gap: 40, marginBottom: 4 }}>
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: "0.1em", textTransform: "uppercase", color: "rgba(255,255,255,0.4)", marginBottom: 6 }}>Overall ROAS</div>
            <div style={{ fontSize: 48, fontWeight: 600, color: "#fff", letterSpacing: "-0.04em", lineHeight: 1 }}>7.4×</div>
            <div style={{ fontSize: 12, color: "rgba(255,255,255,0.4)", marginTop: 6 }}>Target <span style={{ color: EMERALD, fontWeight: 700 }}>5–10×</span> · On track</div>
          </div>
          <div style={{ width: 1, height: 60, background: "rgba(255,255,255,0.1)" }} />
          {[
            { val: "$42,180", label: "Total Revenue" },
            { val: "$5,700",  label: "Ad Spend" },
            { val: "13.5%",   label: "Cost / Booking" },
            { val: "38",      label: "Bookings" },
          ].map((s, i) => (
            <div key={i} style={{ textAlign: "center" }}>
              <div style={{ fontSize: 24, fontWeight: 600, color: "#fff" }}>{s.val}</div>
              <div style={{ fontSize: 10, color: "rgba(255,255,255,0.4)", marginTop: 4, fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.08em" }}>{s.label}</div>
              {i < 3 && <div style={{ position: "absolute" }} />}
            </div>
          ))}
        </div>

        {/* Funnel */}
        <SectionLabel>Funnel Overview</SectionLabel>
        <div style={{ background: SURFACE, border: `1px solid ${BORDER}`, borderRadius: 20, padding: "28px 32px", marginBottom: 16 }}>
          <div style={{ fontSize: 13, fontWeight: 800, marginBottom: 24 }}>Full Attribution Funnel · ToF → MoF → BoF</div>
          <div style={{ display: "flex", alignItems: "center", gap: 0 }}>
            {/* ToF */}
            <FunnelStage color={INDIGO} tag="Top of Funnel" metric="4,820" label="Awareness Reached" items={["Giveaway Ads","Engagement Ads","Email Matching","Promo Code"]} />
            <FunnelArrow color={INDIGO} rate="18.4%" />
            {/* MoF */}
            <FunnelStage color={AMBER} tag="Mid Funnel" metric="887" label="Leads / Engagers" items={["Lead Campaigns","LoL Retargeting","Email Flows"]} />
            <FunnelArrow color={AMBER} rate="9.2%" />
            {/* Abandon */}
            <FunnelStage color={RED} tag="Abandon" metric="$18,240" label="Lost Cart Value" items={["Checkout Drop","82 carts"]} />
            <FunnelArrow color={EMERALD} rate="4.3%" />
            {/* BoF */}
            <FunnelStage color={EMERALD} tag="Bottom of Funnel" metric="38" label="Purchases / Bookings" items={["Website Retargeting","Purchase Events","CAPI"]} />
          </div>
        </div>

        {/* KPIs */}
        <SectionLabel>Key Metrics</SectionLabel>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(4,1fr)", gap: 14, marginBottom: 14 }}>
          <KpiCard accent={INDIGO} label="ToF Cost / Booking" value="18.2%" valueColor={EMERALD} sub={<Delta up>↓ vs 20% target</Delta>} />
          <KpiCard accent={EMERALD} label="BoF Cost / Booking" value="11.4%" valueColor={EMERALD} sub={<Delta up>↓ vs 15% target</Delta>} />
          <KpiCard accent={AMBER}   label="Avg Booking Value"  value="$1,110" sub={<Delta up>↑ +8% vs last mo</Delta>} />
          <KpiCard accent={RED}     label="Abandon Cart Value" value="$18,240" valueColor={RED} sub={<Delta up={false}>82 carts lost</Delta>} />
        </div>

        {/* CAPI Events */}
        <SectionLabel>CAPI Events</SectionLabel>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16, marginBottom: 16 }}>
          <ChartCard title="Conversion API Events" sub="Searches → Checkouts → Purchases">
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr>
                  {["Event","Stage","Count","Volume"].map(h => (
                    <th key={h} style={{ textAlign: "left", fontSize: 10, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase", color: MUTED, padding: "10px 16px", borderBottom: `1px solid ${BORDER}`, background: BG }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {capiEvents.map(e => (
                  <tr key={e.label}>
                    <td style={{ padding: "13px 16px", borderBottom: `1px solid ${BORDER}`, fontSize: 13, verticalAlign: "middle" }}>
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 11, fontWeight: 700, padding: "4px 10px", borderRadius: 8, background: `${e.stageColor}18`, color: e.stageColor }}>{e.emoji} {e.label}</span>
                    </td>
                    <td style={{ padding: "13px 16px", borderBottom: `1px solid ${BORDER}`, fontSize: 11, fontWeight: 700, color: e.stageColor, verticalAlign: "middle" }}>{e.stage}</td>
                    <td style={{ padding: "13px 16px", borderBottom: `1px solid ${BORDER}`, fontSize: 12, fontWeight: 500, verticalAlign: "middle" }}>{e.count.toLocaleString()}</td>
                    <td style={{ padding: "13px 16px", borderBottom: `1px solid ${BORDER}`, verticalAlign: "middle" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                        <div style={{ flex: 1, height: 6, background: BORDER, borderRadius: 3, overflow: "hidden", maxWidth: 120 }}>
                          <div style={{ height: "100%", width: `${e.pct}%`, background: e.stageColor, borderRadius: 3 }} />
                        </div>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ChartCard>
          <ChartCard title="CAPI Event Trend" sub="Last 12 days" headerRight={
            <div style={{ display: "flex", gap: 12 }}>
              {[["Searches",INDIGO],["Checkouts",AMBER],["Purchases",EMERALD]].map(([l,c]) => (
                <div key={l} style={{ display: "flex", alignItems: "center", gap: 5, fontSize: 10, fontWeight: 600, color: MUTED }}>
                  <div style={{ width: 8, height: 8, borderRadius: "50%", background: c }} />{l}
                </div>
              ))}
            </div>
          }>
            <Chart type="line" series={capiSeries} options={capiOptions} height={200} />
          </ChartCard>
        </div>

        {/* UTM Tracking */}
        <SectionLabel>UTM Tracking</SectionLabel>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16, marginBottom: 16 }}>
          <div style={{ background: SURFACE, border: `1px solid ${BORDER}`, borderRadius: 20, overflow: "hidden" }}>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr>
                  {["UTM Source","Medium","Sessions","Bookings","Revenue","Conv %"].map(h => (
                    <th key={h} style={{ textAlign: "left", fontSize: 10, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase", color: MUTED, padding: "10px 16px", borderBottom: `1px solid ${BORDER}`, background: BG }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {utmRows.map(r => {
                  const conv = ((r.bookings / r.sessions) * 100).toFixed(1);
                  return (
                    <tr key={r.source}>
                      <td style={{ padding: "13px 16px", borderBottom: `1px solid ${BORDER}`, fontSize: 13, fontWeight: 700 }}>{r.source}</td>
                      <td style={{ padding: "13px 16px", borderBottom: `1px solid ${BORDER}` }}><span style={{ fontSize: 10, background: BG, padding: "3px 8px", borderRadius: 6, fontWeight: 600, color: MUTED }}>{r.medium}</span></td>
                      <td style={{ padding: "13px 16px", borderBottom: `1px solid ${BORDER}`, fontSize: 12 }}>{r.sessions.toLocaleString()}</td>
                      <td style={{ padding: "13px 16px", borderBottom: `1px solid ${BORDER}`, fontSize: 12 }}>{r.bookings}</td>
                      <td style={{ padding: "13px 16px", borderBottom: `1px solid ${BORDER}`, fontSize: 12, color: EMERALD }}>${r.revenue.toLocaleString()}</td>
                      <td style={{ padding: "13px 16px", borderBottom: `1px solid ${BORDER}` }}><Delta up={parseFloat(conv) > 1.5}>{conv}%</Delta></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <ChartCard title="Revenue by UTM Source" sub="Attributed bookings this period">
            <Chart type="donut" series={utmRows.map(r => r.revenue)} options={utmDonutOptions} height={220} />
          </ChartCard>
        </div>

        {/* Journey + Abandon Cart */}
        <SectionLabel>Journey Mapping</SectionLabel>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16, marginBottom: 16 }}>
          <div style={{ background: SURFACE, border: `1px solid ${BORDER}`, borderRadius: 20, padding: 24, boxShadow: "0 8px 22px rgba(15,23,42,0.04)" }}>
            <div style={{ fontSize: 13, fontWeight: 800, marginBottom: 4 }}>Customer Journey Paths</div>
            <div style={{ fontSize: 11, color: MUTED, marginBottom: 16 }}>First touch → booking</div>
            {journeyData.map(j => (
              <div key={j.source} style={{ display: "flex", gap: 0, alignItems: "stretch", marginBottom: 10 }}>
                <div style={{ width: 140, flexShrink: 0, display: "flex", alignItems: "center", fontSize: 11, fontWeight: 700, color: MUTED, paddingRight: 12 }}>{j.source}</div>
                <div style={{ flex: 1, display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                  {j.steps.map((s, i) => (
                    <div key={i} style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      {i > 0 && <div style={{ width: 20, height: 2, background: `${j.color}40` }} />}
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "center", height: 36, borderRadius: 10, fontSize: 10, fontWeight: 700, whiteSpace: "nowrap", padding: "0 10px", background: `${j.color}15`, color: j.color, border: `1px solid ${j.color}30` }}>{s}</div>
                    </div>
                  ))}
                  <div style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 6 }}>
                    <span style={{ fontSize: 12, fontWeight: 600, color: EMERALD }}>+{j.bookings} bookings</span>
                    <span style={{ fontSize: 10, color: MUTED }}>{j.days}d avg</span>
                  </div>
                </div>
              </div>
            ))}
          </div>
          <div style={{ background: SURFACE, border: `1px solid ${BORDER}`, borderRadius: 20, overflow: "hidden" }}>
            <div style={{ padding: "20px 20px 0" }}>
              <div style={{ fontSize: 13, fontWeight: 800 }}>Abandoned Cart · Lost Value</div>
              <div style={{ fontSize: 11, color: MUTED, marginBottom: 16 }}>By listing · checkout drop-offs</div>
            </div>
            {abandonData.map(a => (
              <div key={a.name} style={{ display: "flex", alignItems: "center", gap: 14, padding: "13px 20px", borderBottom: `1px solid ${BORDER}` }}>
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 13, fontWeight: 700 }}>{a.name}</div>
                  <div style={{ fontSize: 11, color: MUTED }}>{a.client}</div>
                </div>
                <div style={{ fontSize: 14, fontWeight: 600, color: RED }}>${a.value.toLocaleString()}</div>
                <div style={{ fontSize: 10, fontWeight: 700, padding: "3px 9px", borderRadius: 6, background: "rgba(239,68,68,0.09)", color: RED }}>{a.count} carts</div>
              </div>
            ))}
          </div>
        </div>

        {/* Promo Codes + Email Matching */}
        <SectionLabel>Promo Codes · Email Matching</SectionLabel>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16, marginBottom: 16 }}>
          <div style={{ background: SURFACE, border: `1px solid ${BORDER}`, borderRadius: 20, overflow: "hidden" }}>
            <div style={{ padding: "20px 20px 12px" }}>
              <div style={{ fontSize: 13, fontWeight: 800 }}>Promo Code Tracking</div>
              <div style={{ fontSize: 11, color: MUTED }}>Redemptions & attributed revenue</div>
            </div>
            {promoData.map(p => {
              const pct = Math.round((p.uses / p.max) * 100);
              return (
                <div key={p.code} style={{ display: "flex", alignItems: "center", gap: 16, padding: "14px 20px", borderBottom: `1px solid ${BORDER}` }}>
                  <div style={{ fontSize: 13, fontWeight: 600, background: BG, padding: "4px 10px", borderRadius: 7, border: `1px solid ${BORDER}` }}>{p.code}</div>
                  <div style={{ flex: 1 }}>
                    <div style={{ height: 7, background: BORDER, borderRadius: 4, overflow: "hidden" }}>
                      <div style={{ height: "100%", width: `${pct}%`, background: INDIGO, borderRadius: 4 }} />
                    </div>
                    <div style={{ fontSize: 11, color: MUTED, marginTop: 3 }}>{p.desc}</div>
                  </div>
                  <div style={{ display: "flex", gap: 16, flexShrink: 0 }}>
                    <div style={{ textAlign: "right" }}>
                      <div style={{ fontSize: 13, fontWeight: 600 }}>{p.uses}</div>
                      <div style={{ fontSize: 10, color: MUTED }}>Uses</div>
                    </div>
                    <div style={{ textAlign: "right" }}>
                      <div style={{ fontSize: 13, fontWeight: 600, color: EMERALD }}>${p.revenue.toLocaleString()}</div>
                      <div style={{ fontSize: 10, color: MUTED }}>Revenue</div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
          <ChartCard title="Email Matching" sub="Ad-touched emails matched to bookings">
            <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 0, padding: "20px 0" }}>
              <div style={{ width: 120, height: 120, borderRadius: "50%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", background: "rgba(99,102,241,0.08)", border: "2px solid rgba(99,102,241,0.2)", color: INDIGO }}>
                <div style={{ fontSize: 20, fontWeight: 600 }}>612</div>
                <div style={{ fontSize: 10, marginTop: 2, textAlign: "center" }}>Ad-touched<br />emails</div>
              </div>
              <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 4, margin: "0 -16px", zIndex: 1, background: SURFACE, padding: "0 8px" }}>
                <div style={{ fontSize: 18, fontWeight: 600, color: "#0A0A0A" }}>34%</div>
                <div style={{ fontSize: 9, color: MUTED, fontWeight: 600, textAlign: "center" }}>match<br />rate</div>
              </div>
              <div style={{ width: 120, height: 120, borderRadius: "50%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", background: "rgba(16,185,129,0.1)", border: "2px solid rgba(16,185,129,0.25)", color: EMERALD }}>
                <div style={{ fontSize: 20, fontWeight: 600 }}>208</div>
                <div style={{ fontSize: 10, marginTop: 2, textAlign: "center" }}>Confirmed<br />bookings</div>
              </div>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 10, marginTop: 8 }}>
              {[{ val: "$1,840", lbl: "Rev / email" }, { val: "22d", lbl: "Avg velocity" }, { val: "$382k", lbl: "Matched rev", color: INDIGO }].map(s => (
                <div key={s.lbl} style={{ background: BG, borderRadius: 12, padding: 12, textAlign: "center" }}>
                  <div style={{ fontSize: 16, fontWeight: 600, color: s.color }}>{s.val}</div>
                  <div style={{ fontSize: 10, color: MUTED, marginTop: 3, fontWeight: 600 }}>{s.lbl}</div>
                </div>
              ))}
            </div>
          </ChartCard>
        </div>

        {/* Branded Search + Post Survey */}
        <SectionLabel>Google Search Console · Post Booking Survey</SectionLabel>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16, marginBottom: 16 }}>
          <ChartCard title="Branded Search Volume" sub="Google Search Console · organic branded queries" headerRight={<Delta up>↑ +23% vs last mo</Delta>}>
            <Chart type="bar" series={[{ name: "Branded Searches", data: [820,880,910,870,940,920,980,1010,990,1040,1080,1120] }]} options={brandedOptions} height={180} />
          </ChartCard>
          <ChartCard title="Post-Booking Survey" sub="How did you hear about us? · 38 responses">
            <div style={{ display: "grid", gridTemplateColumns: "180px 1fr", gap: 20, alignItems: "center" }}>
              <Chart type="donut" series={surveyData.map(s => s.pct)} options={surveyDonutOptions} height={180} />
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                {surveyData.map(s => (
                  <div key={s.label} style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <span style={{ fontSize: 12, fontWeight: 600, flex: 1 }}>{s.label}</span>
                    <div style={{ width: 120 }}>
                      <div style={{ height: 6, background: BORDER, borderRadius: 3, overflow: "hidden" }}>
                        <div style={{ height: "100%", width: `${s.pct}%`, background: s.color, borderRadius: 3 }} />
                      </div>
                    </div>
                    <span style={{ fontSize: 11, fontWeight: 600, color: MUTED, width: 32, textAlign: "right" }}>{s.pct}%</span>
                  </div>
                ))}
              </div>
            </div>
          </ChartCard>
        </div>

        {/* BoF Retargeting */}
        <SectionLabel>BoF Retargeting · Budget</SectionLabel>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(4,1fr)", gap: 14, marginBottom: 14 }}>
          <KpiCard accent={INDIGO}  label="Retargeting Pool Size" value="3,840" valueColor={INDIGO}  sub={<><Delta up>↑ +420 this week</Delta>&nbsp;· 180-day window</>} />
          <KpiCard accent={AMBER}   label="BoF CPM"               value="$8.40"                      sub={<Delta up>↓ vs $11 benchmark</Delta>} />
          <KpiCard accent={EMERALD} label="BoF ROAS"              value="11.2×" valueColor={EMERALD} sub={<Delta up>↑ vs 5× target</Delta>} />
          <KpiCard accent={RED}     label="Pixel Match Rate"       value="68%"                        sub={<Delta>Target: 70%+</Delta>} />
        </div>
        <ChartCard title="Budget Allocation vs Spend" sub="Daily · ToF Giveaway / ToF Engagement / MoF Retarget / BoF Retarget" headerRight={
          <div style={{ display: "flex", gap: 12 }}>
            {[["ToF Giveaway",INDIGO],["ToF Engage",PURPLE],["MoF Retarget",AMBER],["BoF Retarget",EMERALD]].map(([l,c]) => (
              <div key={l} style={{ display: "flex", alignItems: "center", gap: 5, fontSize: 10, fontWeight: 600, color: MUTED }}>
                <div style={{ width: 8, height: 8, borderRadius: "50%", background: c }} />{l}
              </div>
            ))}
          </div>
        }>
          <Chart type="bar" series={[
            { name: "ToF Giveaway",  data: [15,15,15,20,20,20,20,20,20,20,20,20] },
            { name: "ToF Engage",    data: [10,10,10,20,20,20,20,20,20,20,20,20] },
            { name: "MoF Retarget",  data: [5,5,5,5,5,5,5,5,10,10,10,10] },
            { name: "BoF Retarget",  data: [0,0,0,0,0,5,5,5,5,5,20,20] },
          ]} options={budgetOptions} height={120} />
        </ChartCard>

      </div>
    </div>
  );
}

function FunnelStage({ color, tag, metric, label, items }: { color: string; tag: string; metric: string; label: string; items: string[] }) {
  return (
    <div style={{ flex: 1, position: "relative", background: `${color}06`, borderRadius: 14, padding: "16px 14px", textAlign: "center", border: `1.5px solid ${color}4D` }}>
      <div style={{ fontSize: 9, fontWeight: 800, letterSpacing: "0.1em", textTransform: "uppercase", color, marginBottom: 8 }}>{tag}</div>
      <div style={{ fontSize: 22, fontWeight: 600, marginBottom: 4, color: color === RED ? RED : "#0A0A0A" }}>{metric}</div>
      <div style={{ fontSize: 11, color: MUTED, marginBottom: 10 }}>{label}</div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 4, justifyContent: "center" }}>
        {items.map(item => <span key={item} style={{ fontSize: 9, fontWeight: 600, padding: "3px 8px", borderRadius: 20, background: `${color}18`, color }}>{item}</span>)}
      </div>
    </div>
  );
}

function FunnelArrow({ color, rate }: { color: string; rate: string }) {
  return (
    <div style={{ width: 40, flexShrink: 0, display: "flex", flexDirection: "column", alignItems: "center", gap: 2, padding: "0 4px" }}>
      <div style={{ height: 2, width: "100%", background: color, borderRadius: 2 }} />
      <div style={{ fontSize: 9, fontWeight: 700, color: MUTED }}>{rate}</div>
      <div style={{ fontSize: 14, color: MUTED }}>→</div>
    </div>
  );
}
