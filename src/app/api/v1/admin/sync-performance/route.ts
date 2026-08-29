import { NextRequest } from "next/server";
import { error, ok } from "@/lib/api/response";
import { getServiceClient } from "@/lib/supabase/service";
import { invalidateDataCache, leaderboardCacheKey } from "@/lib/data-cache";
import { NET_TIMEOUT, withDeadline } from "@/lib/net/timeout";

// Loops over many clients/sheet tabs - extend past the 10s default so the sync
// isn't killed mid-run (surfaces as a bare "sync error").
export const runtime = "nodejs";
export const maxDuration = 60;

const SHEET_ID = "1VnojM0GKQV7RpAvqmrU3WsEFCkA9bMqU5uOtNu4NZaY";

type SheetRow = { c: ({ v: unknown } | null)[] };

function gvizUrl(sheetName: string) {
  return `https://docs.google.com/spreadsheets/d/${SHEET_ID}/gviz/tq?tqx=out:json&sheet=${encodeURIComponent(sheetName)}`;
}

async function fetchTabJson(tabName: string) {
  const res = await fetch(gvizUrl(tabName), withDeadline({ cache: "no-store" }, NET_TIMEOUT.bulk));
  if (!res.ok) throw new Error(`Sheet fetch failed: HTTP ${res.status}`);
  const text = await res.text();
  // Strip JSONP wrapper: /*O_o*/\ngoogle.visualization.Query.setResponse({...});
  return JSON.parse(text.replace(/^[^(]+\(/, "").replace(/\);\s*$/, ""));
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
  const s = String(v).trim();
  const n = parseFloat(s.replace(/[$,%,\s]/g, ""));
  if (isNaN(n)) return null;
  // gviz numeric percent cells arrive as decimal ratios (0.03), but text
  // cells like "3%" parse to 3 - convert to the same ratio scale so the
  // *100 percent columns aren't inflated 100x.
  return s.endsWith("%") ? n / 100 : n;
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

function buildColMap(headerRow: SheetRow): ColMap {
  const map: ColMap = {};
  headerRow.c.forEach((cell, i) => {
    const rawLabel = String(cell?.v ?? "").toLowerCase().trim();
    const label = rawLabel.replace(/[^a-z0-9\s]/g, "").trim();
    if (!label) return;

    // Timeline / date
    if (label === "timeline") map.timeline = i;
    // "Month #" / "Month No" is the month-number sequence; a bare "Month"
    // header may be either the date column or the sequence - both normalize
    // to "month" once punctuation is stripped, so check the raw label.
    if (/^month\s*(#|no|number)$/.test(rawLabel)) map.month_num = i;
    else if (rawLabel === "month") map.month_label = i;

    // Last-year revenue (must check for "ly" prefix first)
    if (label.includes("ly") && label.includes("total") && label.includes("booking")) map.ly_total = i;
    if (label.includes("ly") && label.includes("direct") && label.includes("booking") && !label.includes("split")) map.ly_direct = i;
    if (label.includes("ly") && label.includes("direct") && label.includes("split")) map.ly_split = i;

    // Current revenue (no "ly" prefix)
    if (!label.includes("ly") && label.includes("total") && label.includes("booking") && label.includes("revenue")) map.total = i;
    // Some tabs label the column just "Total Revenue" (e.g. Stay With Branch)
    if (!label.includes("ly") && label === "total revenue") map.total = i;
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

// Count gviz Date() cells per column - used to find the date column when no
// recognizable "Timeline" header exists.
function dateCellCounts(rows: SheetRow[]): Map<number, number> {
  const counts = new Map<number, number>();
  for (const row of rows) {
    (row.c ?? []).forEach((c, i) => {
      if (typeof c?.v === "string" && /^Date\(\d+,\d+,\d+/.test(c.v)) {
        counts.set(i, (counts.get(i) ?? 0) + 1);
      }
    });
  }
  return counts;
}

function resolveColumns(json: { table?: { cols?: { label?: string }[] } }, rows: SheetRow[]): ColMap {
  // gviz returns column headers in json.table.cols, use that if available
  const colHeaders: SheetRow = {
    c: (json?.table?.cols ?? []).map((col) => ({ v: col.label ?? "" })),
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

  // Some tabs date their rows in a "Month" column instead of "Timeline"
  // (e.g. Three Suns Cabins) - trust it only if it actually holds Date() cells.
  if (COL.timeline == null) {
    const counts = dateCellCounts(rows);
    if (COL.month_label != null && (counts.get(COL.month_label) ?? 0) > 0) {
      COL.timeline = COL.month_label;
    } else {
      let best: number | null = null;
      for (const [i, n] of counts) {
        if (best == null || n > (counts.get(best) ?? 0)) best = i;
      }
      if (best != null) COL.timeline = best;
    }
  }
  // A "Month" column that isn't the date column is the month-number sequence
  if (COL.month_num == null && COL.month_label != null && COL.month_label !== COL.timeline) {
    COL.month_num = COL.month_label;
  }
  return COL;
}

// Normalize case/whitespace/punctuation so configured tab names like
// "Roundhouse Resort and Spa" match the real tab "Roundhouse Resort & Spa",
// "Stayon30A" matches "Stay on 30a", etc.
function normalizeTabName(s: string): string {
  // NFD-strip diacritics first - otherwise the a-z filter deletes accented
  // letters entirely ("Tàberg" would become "tberg" and never match "Taberg")
  return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]/g, "");
}

// Candidate real tab names for a misconfigured one: exact normalized matches
// first, then prefix containment - the latter only when unambiguous.
function rankTabCandidates(configured: string, pool: string[]): string[] {
  const target = normalizeTabName(configured);
  if (!target) return [];
  const exact: string[] = [];
  const prefix: string[] = [];
  for (const c of [...new Set(pool)]) {
    if (c === configured) continue;
    const n = normalizeTabName(c);
    if (!n) continue;
    if (n === target) exact.push(c);
    else if (n.startsWith(target) || target.startsWith(n)) prefix.push(c);
  }
  if (new Set(prefix.map(normalizeTabName)).size > 1) return exact;
  return [...exact, ...prefix];
}

// Known tab/client names, used to fuzzy-resolve misconfigured tab names.
// gviz silently serves the FIRST tab (Overview) for unknown names, so a bad
// config never errors on its own. htmlview exposes most of the real tab list;
// the Overview tab's client column covers the rest. Both are best effort.
async function loadTabNamePool(): Promise<string[]> {
  const names = new Set<string>();
  try {
    const res = await fetch(`https://docs.google.com/spreadsheets/d/${SHEET_ID}/htmlview`, withDeadline({ cache: "no-store" }, NET_TIMEOUT.bulk));
    const html = await res.text();
    for (const m of html.matchAll(/items\.push\(\{name:\s*"((?:[^"\\]|\\.)*)"/g)) {
      const name = m[1].replace(/\\x([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))).trim();
      if (name && name !== "Overview" && !name.startsWith("[")) names.add(name);
    }
  } catch { /* fall through to Overview names */ }
  try {
    const json = await fetchTabJson("Overview");
    const rows: SheetRow[] = json?.table?.rows ?? [];
    for (const row of rows) {
      const name = String(row.c?.[1]?.v ?? "").trim();
      if (name && name !== "Client") names.add(name);
    }
  } catch { /* pool stays partial */ }
  return [...names];
}

function cell(row: SheetRow, idx: number | undefined): unknown {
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
  const results: { name: string; rows: number; error?: string; warnings?: string[] }[] = [];
  let tabPool: string[] | null = null;

  for (const tenant of filtered) {
    try {
      const warnings: string[] = [];
      const configuredTab = tenant.performance_sheet_gid!;
      let json = await fetchTabJson(configuredTab);
      let rows: SheetRow[] = json?.table?.rows ?? [];

      if (!rows.length) throw new Error(`Sheet returned 0 data rows for "${configuredTab}" - verify the tab name matches exactly in the Google Sheet.`);

      let COL = resolveColumns(json, rows);

      // No date column means gviz almost certainly served the Overview
      // fallback for an unknown tab name - try to resolve the real tab.
      if (COL.timeline == null) {
        tabPool ??= await loadTabNamePool();
        let resolved: string | null = null;
        for (const candidate of rankTabCandidates(configuredTab, tabPool).slice(0, 4)) {
          try {
            const candJson = await fetchTabJson(candidate);
            const candRows: SheetRow[] = candJson?.table?.rows ?? [];
            const candCol = resolveColumns(candJson, candRows);
            if (candCol.timeline != null) {
              json = candJson; rows = candRows; COL = candCol; resolved = candidate;
              break;
            }
          } catch { /* try the next candidate */ }
        }
        if (!resolved) {
          throw new Error(`Sheet tab "${configuredTab}" not found (gviz silently returns the first tab for unknown names) and no unambiguous match among known tabs - fix the tab name in Settings.`);
        }
        warnings.push(`Configured tab "${configuredTab}" does not exist - synced from closest matching tab "${resolved}". Update the tab name in Settings.`);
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
      type ParsedRow = { data: UpsertRow; monthNum: number | null };
      const parsedRows: ParsedRow[] = [];
      const skipped: string[] = [];
      for (const row of rows) {
        if (!row.c || row.c.length < 5) { skipped.push("short-row"); continue; }
        const rawDate = cell(row, COL.timeline);
        const parsedDate = parseGvizDate(rawDate);
        if (!parsedDate) { skipped.push(String(rawDate ?? "null")); continue; }
        // Normalize to the 1st - the (tenant_id, month_date) upsert key must
        // not split a month across rows when a cell uses a mid-month day.
        const monthDate = `${parsedDate.slice(0, 7)}-01`;

        parsedRows.push({
          monthNum: getInt(cell(row, COL.month_num)),
          data: {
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
          },
        });
      }

      // Duplicate month_date rows are sheet entry errors (e.g. Cohost's
      // August 2025 row dated July). Infer the true month from the
      // month-number sequence when unambiguous; otherwise the keep-first
      // pass below drops the extras and warns instead of silently
      // overwriting the real month.
      const monthIdx = (d: string) => parseInt(d.slice(0, 4), 10) * 12 + parseInt(d.slice(5, 7), 10) - 1;
      const monthFromIdx = (i: number) => `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}-01`;

      const byDate = new Map<string, ParsedRow[]>();
      for (const p of parsedRows) {
        const group = byDate.get(p.data.month_date);
        if (group) group.push(p); else byDate.set(p.data.month_date, [p]);
      }
      const dupGroups = [...byDate.entries()].filter(([, g]) => g.length > 1);
      if (dupGroups.length > 0) {
        // The offset between month index and month number must be the same
        // for every clean row, otherwise the sequence can't anchor inference.
        const offsets = new Set<number>();
        for (const [date, group] of byDate) {
          if (group.length === 1 && group[0].monthNum != null) offsets.add(monthIdx(date) - group[0].monthNum);
        }
        const offset = offsets.size === 1 ? [...offsets][0] : null;

        for (const [date, group] of dupGroups) {
          if (offset == null || group.some((p) => p.monthNum == null)) continue;
          const inferred = group.map((p) => monthFromIdx(offset + p.monthNum!));
          const collides = inferred.some((d, i) => inferred.indexOf(d) !== i || (d !== date && byDate.has(d)));
          if (collides) continue;
          group.forEach((p, i) => {
            if (inferred[i] !== date) {
              warnings.push(`Duplicate month ${date.slice(0, 7)}: row "Month ${p.monthNum}" stored as ${inferred[i].slice(0, 7)} (inferred from the month-number sequence) - fix its Timeline date in the sheet.`);
              p.data.month_date = inferred[i];
            }
          });
        }
      }

      // Keep-first pass guarantees unique (tenant_id, month_date) keys and
      // surfaces any duplicates that inference couldn't resolve.
      const seenMonths = new Set<string>();
      const finalRows: UpsertRow[] = [];
      for (const p of parsedRows) {
        if (seenMonths.has(p.data.month_date)) {
          warnings.push(`Duplicate month ${p.data.month_date.slice(0, 7)}: kept the first row and skipped a duplicate - fix the Timeline dates in the sheet.`);
          continue;
        }
        seenMonths.add(p.data.month_date);
        finalRows.push(p.data);
      }

      // Fill ad_spend from meta_ad_insights where the sheet doesn't have it.
      // The table has no provenance column, so record the fill in warnings.
      if (finalRows.some(r => r.ad_spend == null)) {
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
          const currentMonth = now.slice(0, 7);
          const metaFilled: string[] = [];
          for (const row of finalRows) {
            if (row.ad_spend == null) {
              const mk = String(row.month_date).slice(0, 7);
              if (spendByMonth[mk] != null) {
                row.ad_spend = Math.round(spendByMonth[mk] * 100) / 100;
                metaFilled.push(mk === currentMonth ? `${mk} (month-to-date)` : mk);
              }
            }
          }
          if (metaFilled.length > 0) {
            warnings.push(`ad_spend backfilled from Meta ad insights (no value in the sheet): ${metaFilled.join(", ")}`);
          }
        }
      }

      // A dated sheet row where every metric cell is blank is a placeholder -
      // skip it instead of storing an all-NULL month. Notes count as content.
      const NON_METRIC_KEYS = new Set(["tenant_id", "month_date", "notes", "synced_at"]);
      const isEmptyMonth = (r: UpsertRow) =>
        r.notes == null &&
        Object.entries(r).every(([k, v]) => NON_METRIC_KEYS.has(k) || v == null);
      const emptyMonths = finalRows.filter(isEmptyMonth).map((r) => r.month_date.slice(0, 7));
      const upsertRows = finalRows.filter((r) => !isEmptyMonth(r));
      if (emptyMonths.length > 0) {
        warnings.push(`Skipped ${emptyMonths.length} empty month row(s) where every metric cell is blank: ${emptyMonths.join(", ")} - fill in or delete the row in the sheet.`);
      }

      if (upsertRows.length > 0) {
        const { error: upsertErr } = await db
          .from("monthly_performance")
          .upsert(upsertRows, { onConflict: "tenant_id,month_date" });
        if (upsertErr) throw new Error(upsertErr.message);
      }

      totalInserted += upsertRows.length;
      const debug = upsertRows.length === 0 && skipped.length > 0
        ? `Parsed 0/${rows.length} rows. Skipped dates: ${skipped.slice(0,5).join(", ")}`
        : undefined;
      results.push({ name: tenant.name, rows: upsertRows.length, ...(debug ? { error: debug } : {}), ...(warnings.length ? { warnings } : {}) });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      results.push({ name: tenant.name, rows: 0, error: msg });
    }
  }

  // Fresh monthly_performance -> cached leaderboard recomputes on next request
  await invalidateDataCache(leaderboardCacheKey());

  return ok({ totalInserted, results });
}
