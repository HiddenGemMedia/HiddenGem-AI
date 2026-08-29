import { NextRequest } from "next/server";
import { error, ok } from "@/lib/api/response";
import { getServiceClient } from "@/lib/supabase/service";
import { invalidateDataCache, leaderboardCacheKey } from "@/lib/data-cache";
import { NET_TIMEOUT, withDeadline } from "@/lib/net/timeout";

// Loops over many clients/sheet tabs - extend past the 10s default so the sync
// isn't killed mid-run (surfaces as a bare "sync error").
export const runtime = "nodejs";
export const maxDuration = 60;

const SHEET_ID = "119dqewo4ozPhqFX54SpEJxiGgbxaoSUsamY3oaJpQXY";
const SHEET_GID = "547280617";
const CSV_URL = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/export?format=csv&gid=${SHEET_GID}`;

// Parse the WHOLE document quote-aware, never line-by-line: a quoted cell with
// an embedded newline (e.g. a multi-line subject or note) shatters the record
// when the text is split on \n first - same bug class fixed in sync-ads-roi.
function parseCSV(csv: string): string[][] {
  const records: string[][] = [];
  let fields: string[] = [];
  let cur = "";
  let inQuote = false;
  for (let i = 0; i < csv.length; i++) {
    const ch = csv[i];
    if (ch === '"') {
      if (inQuote && csv[i + 1] === '"') { cur += '"'; i++; }
      else inQuote = !inQuote;
    } else if (ch === "," && !inQuote) {
      fields.push(cur.trim());
      cur = "";
    } else if ((ch === "\n" || ch === "\r") && !inQuote) {
      if (ch === "\r" && csv[i + 1] === "\n") i++;
      fields.push(cur.trim());
      records.push(fields);
      fields = [];
      cur = "";
    } else {
      cur += ch;
    }
  }
  fields.push(cur.trim());
  records.push(fields);
  return records;
}

function parsePct(s: string): number | null {
  const v = parseFloat(s.replace("%", ""));
  return isNaN(v) ? null : v;
}

function parseSize(s: string): number | null {
  const v = parseInt(s.replace(/[^0-9]/g, ""), 10);
  return isNaN(v) ? null : v;
}

const SKIP = ["lily phanthavong", "vicky si", "kristal puguan", "created by", "client name", "reels managed", "client "];

export async function POST(req: NextRequest) {
  function isAuthorized(r: import("next/server").NextRequest) { const s = process.env.ADMIN_SECRET; return r.headers.get("X-Dashboard-Session") === "1" || (!!s && r.headers.get("X-Admin-Secret") === s); }
  if (!isAuthorized(req)) {
    return error("UNAUTHORIZED", "Dashboard session required");
  }

  // Fetch CSV
  const res = await fetch(CSV_URL, withDeadline({ cache: "no-store" }, NET_TIMEOUT.bulk));
  if (!res.ok) return error("INTERNAL_ERROR", `Sheet fetch failed: HTTP ${res.status}`);
  const csv = await res.text();

  const records = parseCSV(csv);

  // Build sheet-name → tenant_id map via email_sheet_client column
  const db = getServiceClient();
  const { data: tenants } = await db
    .from("tenants")
    .select("id, name, email_sheet_client")
    .eq("is_active", true);

  // Keys are accent- and spacing-insensitive so "Táberg Falls" in the sheet
  // matches a mapping typed without the accent (and vice versa)
  const normKey = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
  const clientMap = new Map<string, string>(); // normalized sheetName → tenantId
  for (const t of tenants ?? []) {
    if (t.email_sheet_client) clientMap.set(normKey(t.email_sheet_client), t.id);
  }

  if (!clientMap.size) {
    return error("INTERNAL_ERROR", "No tenants have an email_sheet_client mapping. Set it in Settings → Email tab first.");
  }

  const now = new Date().toISOString();
  const currentYear = new Date().getFullYear();

  const warnings: string[] = [];
  const unmatched = new Map<string, number>(); // sheet client name → dropped row count
  const skipped = {
    unmappedRows: 0,
    placeholderRows: 0,
    blankDateRows: 0,
    invalidDateRows: 0,
    badYearRows: 0,
    duplicateRows: 0,
  };
  let clampedDates = 0;
  let inheritedDates = 0;

  // Parse rows - row 0 = header, data starts at row 1
  // col[0]=empty, col[1]=Client, col[2]=Created By, col[3]=Date Sent,
  // col[4]=Week Day, col[5]=Time Deployed, col[6]=Subject, col[7]=Segment,
  // col[8]=Size, col[9]=Open Rate, col[10]=CTR, col[11]=CTOR, col[12]=Link, col[13]=Notes

  // Pass 1: structural filtering + date resolution for every data row, so a
  // blank Date Sent can be inherited from the surrounding block in pass 2
  // (the sheet groups each send batch under one date).
  type ParsedRow = {
    cols: string[];
    clientName: string;
    dateStatus: "ok" | "blank" | "invalid" | "tooOld" | "clamped";
    date: string | null; // resolved YYYY-MM-DD when dateStatus is ok/clamped
    rawDate: string;
  };
  const parsedRows: ParsedRow[] = [];

  for (let i = 1; i < records.length; i++) {
    const cols = records[i];
    if (cols.length < 10) continue;

    const clientName = cols[1]?.trim();
    if (!clientName) continue;
    if (SKIP.some((s) => clientName.toLowerCase().includes(s))) continue;

    const rawDate = cols[3]?.trim() ?? "";
    let dateStatus: ParsedRow["dateStatus"] = "blank";
    let date: string | null = null;
    if (rawDate) {
      const dateObj = new Date(rawDate);
      if (isNaN(dateObj.getTime())) {
        dateStatus = "invalid";
      } else {
        const year = dateObj.getFullYear();
        if (year < 2020) {
          dateStatus = "tooOld";
        } else if (year > currentYear + 1) {
          // Absurd future year (e.g. "Jan 31, 3036") is a typo, not a real
          // schedule - re-anchor month/day to the most recent past year.
          dateObj.setFullYear(currentYear);
          if (dateObj.getTime() > Date.now()) dateObj.setFullYear(currentYear - 1);
          dateStatus = "clamped";
          date = dateObj.toISOString().split("T")[0];
        } else {
          dateStatus = "ok";
          date = dateObj.toISOString().split("T")[0];
        }
      }
    }
    parsedRows.push({ cols, clientName, dateStatus, date, rawDate });
  }

  // Nearest real date above/below each row, for blank-date inheritance
  const prevDate: (string | null)[] = new Array(parsedRows.length).fill(null);
  const nextDate: (string | null)[] = new Array(parsedRows.length).fill(null);
  let running: string | null = null;
  for (let i = 0; i < parsedRows.length; i++) {
    prevDate[i] = running;
    if (parsedRows[i].date) running = parsedRows[i].date;
  }
  running = null;
  for (let i = parsedRows.length - 1; i >= 0; i--) {
    nextDate[i] = running;
    if (parsedRows[i].date) running = parsedRows[i].date;
  }

  // Pass 2: build upsert rows with per-reason skip accounting
  const rows: {
    tenant_id: string; date_sent: string; subject_line: string;
    audience_segment: string | null; audience_size: number | null;
    open_rate: number | null; ctr: number | null; ctor: number | null;
    send_day: string | null; send_time: string | null; notes: string | null;
    email_link: string | null;
    synced_at: string;
  }[] = [];

  for (let i = 0; i < parsedRows.length; i++) {
    const { cols, clientName, dateStatus, rawDate } = parsedRows[i];
    let { date } = parsedRows[i];

    const tenantId = clientMap.get(normKey(clientName));
    if (!tenantId) {
      skipped.unmappedRows++;
      unmatched.set(clientName, (unmatched.get(clientName) ?? 0) + 1);
      continue;
    }

    const subject = cols[6]?.trim() ?? "";
    const audienceSize = parseSize(cols[8] ?? "");
    const openRate = parsePct(cols[9] ?? "");
    const ctr = parsePct(cols[10] ?? "");
    const ctor = parsePct(cols[11] ?? "");

    // Placeholder rows (no subject AND no metrics) are sheet scaffolding, not
    // campaigns - syncing them creates phantom zero rows in the dashboard.
    if (!subject && audienceSize == null && openRate == null && ctr == null && ctor == null) {
      skipped.placeholderRows++;
      continue;
    }

    if (dateStatus === "invalid") {
      skipped.invalidDateRows++;
      warnings.push(`Unparseable Date Sent "${rawDate}" - skipped: ${clientName} - "${subject}"`);
      continue;
    }
    if (dateStatus === "tooOld") {
      skipped.badYearRows++;
      warnings.push(`Date Sent "${rawDate}" before 2020 - skipped: ${clientName} - "${subject}"`);
      continue;
    }
    if (dateStatus === "clamped") {
      clampedDates++;
      warnings.push(`Clamped typo year in Date Sent "${rawDate}" to ${date}: ${clientName} - "${subject}" (fix the sheet)`);
    }
    if (dateStatus === "blank") {
      const above = prevDate[i];
      const below = nextDate[i];
      if (above && above === below) {
        date = above;
        inheritedDates++;
        warnings.push(`Blank Date Sent - inherited ${date} from surrounding rows: ${clientName} - "${subject}"`);
      } else {
        skipped.blankDateRows++;
        warnings.push(`Blank Date Sent - skipped (surrounding dates ${above ?? "none"} / ${below ?? "none"} differ): ${clientName} - "${subject}" (fill in the sheet)`);
        continue;
      }
    }
    if (!date) continue;

    rows.push({
      tenant_id: tenantId,
      date_sent: date,
      send_day:  cols[4]?.trim() || null,
      send_time: cols[5]?.trim() || null,
      // Never null: subject_line is part of the upsert conflict key, and
      // Postgres treats NULLs as distinct - a NULL here re-inserts the same
      // row on every sync run.
      subject_line:     subject,
      audience_segment: cols[7]?.trim() || null,
      audience_size:    audienceSize,
      open_rate:        openRate,
      ctr:              ctr,
      ctor:             ctor,
      notes:            cols[13]?.trim() || null,
      // Col 12 "Link to Email": keep only real URLs - hyperlinked display
      // text (e.g. the client name) loses its target in the CSV export
      email_link:       /^https?:\/\//i.test(cols[12]?.trim() ?? "") ? cols[12].trim() : null,
      synced_at: now,
    });
  }

  if (!rows.length) {
    return error("INTERNAL_ERROR", "No rows matched any mapped client. Check that email_sheet_client names match the sheet exactly.");
  }

  // Deduplicate by (tenant_id, date_sent, subject_line) - last occurrence
  // wins: refreshed stats are appended below the original row in the sheet,
  // so the later duplicate carries the corrected numbers.
  const byKey = new Map<string, (typeof rows)[number]>();
  for (const r of rows) {
    const k = `${r.tenant_id}|${r.date_sent}|${r.subject_line}`;
    if (byKey.has(k)) skipped.duplicateRows++;
    byKey.set(k, r);
  }
  const deduped = [...byKey.values()];

  // Upsert in batches of 200
  let inserted = 0;
  for (let i = 0; i < deduped.length; i += 200) {
    const { error: upsertErr } = await db
      .from("email_campaigns")
      .upsert(deduped.slice(i, i + 200), { onConflict: "tenant_id,date_sent,subject_line" });
    if (upsertErr) return error("INTERNAL_ERROR", upsertErr.message);
    inserted += Math.min(200, deduped.length - i);
  }

  // Fresh email_campaigns -> cached leaderboard recomputes on next request
  await invalidateDataCache(leaderboardCacheKey());

  return ok({
    inserted,
    total: deduped.length,
    mappedClients: [...clientMap.keys()],
    unmatchedClients: [...unmatched.entries()]
      .map(([name, count]) => ({ name, rows: count }))
      .sort((a, b) => b.rows - a.rows),
    skipped,
    clampedDates,
    inheritedDates,
    warnings,
  });
}
