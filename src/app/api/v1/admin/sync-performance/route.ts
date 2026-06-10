import { NextRequest } from "next/server";
import { error, ok } from "@/lib/api/response";
import { getServiceClient } from "@/lib/supabase/service";

// Loops over many clients/sheet tabs - extend past the 10s default so the sync
// isn't killed mid-run (surfaces as a bare "sync error").
export const runtime = "nodejs";
export const maxDuration = 60;

const SHEET_ID = "1VnojM0GKQV7RpAvqmrU3WsEFCkA9bMqU5uOtNu4NZaY";

function gvizUrl(sheetName: string) {
  return `https://docs.google.com/spreadsheets/d/${SHEET_ID}/gviz/tq?tqx=out:json&sheet=${encodeURIComponent(sheetName)}`;
}

// Parse Google's "Date(2025,2,1)" format → "2025-03-01" (month is 0-indexed)
function parseGvizDate(v: unknown): string | null {
  if (!v || typeof v !== "string") return null;
  const m = v.match(/Date\((\d+),(\d+),(\d+)\)/);
  if (!m) return null;
  const year = m[1];
  const month = String(parseInt(m[2]) + 1).padStart(2, "0");
  const day = m[3].padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function getNum(v: unknown): number | null {
  if (v == null) return null;
  if (typeof v === "number") return v;
  const n = parseFloat(String(v).replace(/[$,%,\s]/g, ""));
  return isNaN(n) ? null : n;
}

// For INTEGER DB columns - round decimals; reject values that look like ratios (0 < v < 2)
// but aren't whole numbers, since those are almost certainly percentages or formula errors.
function getInt(v: unknown): number | null {
  const n = getNum(v);
  if (n == null) return null;
  if (n < 0) return null;
  // Values between 0 and 2 that aren't integers are likely ratio/split values, not counts
  if (n > 0 && n < 2 && !Number.isInteger(n)) return null;
  return Math.round(n);
}

// Dynamically detect column positions from the sheet's header row.
// Different client tabs have extra columns at different positions, so
// hardcoding indices causes completely wrong data to be read.
type ColMap = Record<string, number>;

function buildColMap(headerRow: { c: ({ v: unknown } | null)[] }): ColMap {
  const map: ColMap = {};
  headerRow.c.forEach((cell, i) => {
    const label = String(cell?.v ?? "").toLowerCase().replace(/[^a-z0-9\s]/g, "").trim();
    if (!label) return;

    // Timeline / date
    if (label === "timeline") map.timeline = i;

    // Last-year revenue (must check for "ly" prefix first)
    if (label.includes("ly") && label.includes("total") && label.includes("booking")) map.ly_total = i;
    if (label.includes("ly") && label.includes("direct") && label.includes("booking") && !label.includes("split")) map.ly_direct = i;
    if (label.includes("ly") && label.includes("direct") && label.includes("split")) map.ly_split = i;

    // Current revenue (no "ly" prefix)
    if (!label.includes("ly") && label.includes("total") && label.includes("booking") && label.includes("revenue")) map.total = i;
    if (!label.includes("ly") && label.includes("direct") && label.includes("booking") && label.includes("revenue")) map.direct = i;
    if (!label.includes("ly") && label.includes("direct") && label.includes("split") && !label.includes("revenue")) map.split = i;

    // Traffic and costs
    if (label.includes("website") && label.includes("traffic")) map.website = i;
    if (label.includes("ad") && label.includes("spend")) map.ad_spend = i;
    if (label.includes("cost") && label.includes("follower")) map.cpf = i;
    if (label.includes("cost") && label.includes("lead")) map.cpl = i;
    if (label.includes("cost") && label.includes("booking")) map.cpb = i;

    // Leads
    if ((label.includes("new") && label.includes("lead")) || label === "new leads") map.new_leads = i;
    if ((label.includes("ttl") || label.includes("total")) && label.includes("lead") && !label.includes("new") && !label.includes("growth")) map.ttl_leads = i;
    if (label.includes("lead") && label.includes("growth")) map.lead_growth = i;

    // Followers
    if (label.includes("ig") && label.includes("follower")) map.ig_followers = i;
    if (label.includes("fb") && label.includes("follower")) map.fb_followers = i;
    if (label.includes("tiktok") && label.includes("follower")) map.tiktok_followers = i;
    if ((label.includes("ttl") || label.startsWith("total")) && label.includes("follower")) map.ttl_followers = i;
    if (label.includes("follower") && label.includes("growth")) map.follower_growth = i;

    // Views
    if (label.includes("ig") && label.includes("view")) map.ig_views = i;
    if (label.includes("fb") && label.includes("view")) map.fb_views = i;
    if (label.includes("tiktok") && label.includes("view")) map.tiktok_views = i;
    if ((label.startsWith("total") || label.includes("ttl")) && label.includes("view") && !label.includes("growth")) map.total_views = i;
    if (label.includes("view") && label.includes("growth")) map.total_view_growth = i;

    // Notes
    if (label.startsWith("note")) map.notes = i;
  });
  return map;
}

function cell(row: { c: ({ v: unknown } | null)[] }, idx: number | undefined): unknown {
  if (idx == null || idx < 0) return null;
  return row.c[idx]?.v ?? null;
}

export async function POST(req: NextRequest) {
  function isAuthorized(r: import("next/server").NextRequest) { const s = process.env.ADMIN_SECRET; return r.headers.get("X-Dashboard-Session") === "1" || (!!s && r.headers.get("X-Admin-Secret") === s); }
  if (!isAuthorized(req)) {
    return error("UNAUTHORIZED", "Dashboard session required");
  }

  let body: { tenant_id?: string } = {};
  try { body = await req.json(); } catch { body = {}; }

  const db = getServiceClient();
  const query = db
    .from("tenants")
    .select("id, name, performance_sheet_gid")
    .not("performance_sheet_gid", "is", null)
    .eq("is_active", true);

  const { data: tenants } = await query;
  const filtered = body.tenant_id
    ? (tenants ?? []).filter((t) => t.id === body.tenant_id)
    : tenants ?? [];

  if (!filtered.length) {
    return error("INTERNAL_ERROR", "No tenants have a performance sheet configured. Set it in Settings → Performance tab first.");
  }

  const now = new Date().toISOString();
  let totalInserted = 0;
  const results: { name: string; rows: number; error?: string }[] = [];

  for (const tenant of filtered) {
    try {
      const res = await fetch(gvizUrl(tenant.performance_sheet_gid!), { cache: "no-store" });
      if (!res.ok) throw new Error(`Sheet fetch failed: HTTP ${res.status}`);
      const text = await res.text();

      // Strip JSONP wrapper: /*O_o*/\ngoogle.visualization.Query.setResponse({...});
      const json = JSON.parse(text.replace(/^[^(]+\(/, "").replace(/\);\s*$/, ""));
      const rows: { c: ({ v: unknown } | null)[] }[] = json?.table?.rows ?? [];

      if (!rows.length) throw new Error(`Sheet returned 0 data rows for "${tenant.performance_sheet_gid}" - verify the tab name matches exactly in the Google Sheet.`);

      // Detect column layout dynamically from the header row (first row with non-date labels)
      // gviz returns column headers in json.table.cols, use that if available
      const colHeaders: { c: ({ v: unknown } | null)[] } = {
        c: (json?.table?.cols ?? []).map((col: { label?: string }) => ({ v: col.label ?? "" })),
      };
      const COL = buildColMap(colHeaders);

      // Fallback: if cols metadata is empty, try to find a header row in the data
      if (Object.keys(COL).length < 3) {
        for (const row of rows.slice(0, 3)) {
          const maybeHeader = buildColMap(row);
          if (Object.keys(maybeHeader).length >= 3) {
            Object.assign(COL, maybeHeader);
            break;
          }
        }
      }

      type UpsertRow = {
        tenant_id: string; month_date: string;
        ly_total_booking_revenue: number | null; ly_direct_booking_revenue: number | null; ly_direct_booking_split_pct: number | null;
        total_booking_revenue: number | null; direct_booking_revenue: number | null; direct_booking_split_pct: number | null;
        website_traffic: number | null; ad_spend: number | null;
        cost_per_follower: number | null; cost_per_lead: number | null; cost_per_booking: number | null;
        new_leads: number | null; ttl_leads: number | null; lead_growth_pct: number | null;
        ig_followers: number | null; fb_followers: number | null; tiktok_followers: number | null; ttl_followers: number | null; follower_growth_pct: number | null;
        ig_views: number | null; fb_views: number | null; tiktok_views: number | null; total_views: number | null; total_view_growth: number | null;
        notes: string | null; synced_at: string;
      };
      const upsertRows: UpsertRow[] = [];
      const skipped: string[] = [];
      for (const row of rows) {
        if (!row.c || row.c.length < 5) { skipped.push("short-row"); continue; }
        const rawDate = cell(row, COL.timeline);
        const monthDate = parseGvizDate(rawDate);
        if (!monthDate) { skipped.push(String(rawDate ?? "null")); continue; }

        upsertRows.push({
          tenant_id: tenant.id,
          month_date: monthDate,
          ly_total_booking_revenue: getNum(cell(row, COL.ly_total)),
          ly_direct_booking_revenue: getNum(cell(row, COL.ly_direct)),
          // stored as decimal (0.29) → multiply by 100 for percentage
          ly_direct_booking_split_pct: getNum(cell(row, COL.ly_split)) != null ? (getNum(cell(row, COL.ly_split))! * 100) : null,
          total_booking_revenue: getNum(cell(row, COL.total)),
          direct_booking_revenue: getNum(cell(row, COL.direct)),
          direct_booking_split_pct: getNum(cell(row, COL.split)) != null ? (getNum(cell(row, COL.split))! * 100) : null,
          website_traffic: getInt(cell(row, COL.website)),
          ad_spend: getNum(cell(row, COL.ad_spend)),
          cost_per_follower: getNum(cell(row, COL.cpf)),
          cost_per_lead: getNum(cell(row, COL.cpl)),
          cost_per_booking: getNum(cell(row, COL.cpb)),
          new_leads: getInt(cell(row, COL.new_leads)),
          ttl_leads: getInt(cell(row, COL.ttl_leads)),
          lead_growth_pct: getNum(cell(row, COL.lead_growth)),
          ig_followers: getInt(cell(row, COL.ig_followers)),
          fb_followers: getInt(cell(row, COL.fb_followers)),
          tiktok_followers: getInt(cell(row, COL.tiktok_followers)),
          ttl_followers: getInt(cell(row, COL.ttl_followers)),
          follower_growth_pct: getNum(cell(row, COL.follower_growth)) != null ? (getNum(cell(row, COL.follower_growth))! * 100) : null,
          ig_views: getInt(cell(row, COL.ig_views)),
          fb_views: getInt(cell(row, COL.fb_views)),
          tiktok_views: getInt(cell(row, COL.tiktok_views)),
          total_views: getInt(cell(row, COL.total_views)),
          total_view_growth: getNum(cell(row, COL.total_view_growth)) != null ? (getNum(cell(row, COL.total_view_growth))! * 100) : null,
          notes: cell(row, COL.notes) ? String(cell(row, COL.notes)) : null,
          synced_at: now,
        });
      }

      // Fill ad_spend from meta_ad_insights where the sheet doesn't have it
      if (upsertRows.some(r => r.ad_spend == null)) {
        const { data: insights } = await db
          .from("meta_ad_insights")
          .select("date_start, spend")
          .eq("tenant_id", tenant.id)
          .not("spend", "is", null);

        if (insights && insights.length > 0) {
          // Sum spend by month (YYYY-MM)
          const spendByMonth: Record<string, number> = {};
          for (const ins of insights) {
            if (!ins.date_start || ins.spend == null) continue;
            const mk = String(ins.date_start).slice(0, 7);
            spendByMonth[mk] = (spendByMonth[mk] ?? 0) + Number(ins.spend);
          }
          for (const row of upsertRows) {
            if (row.ad_spend == null) {
              const mk = String(row.month_date).slice(0, 7);
              row.ad_spend = spendByMonth[mk] != null ? Math.round(spendByMonth[mk] * 100) / 100 : null;
            }
          }
        }
      }

      // Deduplicate by month_date - the Cohost Company sheet has July 2025 twice
      const finalRows = Object.values(
        upsertRows.reduce((acc: Record<string, typeof upsertRows[0]>, r) => {
          acc[r.month_date] = r; // last row for each date wins
          return acc;
        }, {})
      );

      if (finalRows.length > 0) {
        const { error: upsertErr } = await db
          .from("monthly_performance")
          .upsert(finalRows, { onConflict: "tenant_id,month_date" });
        if (upsertErr) throw new Error(upsertErr.message);
      }

      totalInserted += finalRows.length;
      const debug = finalRows.length === 0 && skipped.length > 0
        ? `Parsed 0/${rows.length} rows. Skipped dates: ${skipped.slice(0,5).join(", ")}`
        : undefined;
      results.push({ name: tenant.name, rows: finalRows.length, ...(debug ? { error: debug } : {}) });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      results.push({ name: tenant.name, rows: 0, error: msg });
    }
  }

  return ok({ totalInserted, results });
}
