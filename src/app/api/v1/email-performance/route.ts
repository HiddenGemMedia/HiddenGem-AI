import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase/service";
import { sheetDataCutoff } from "@/lib/sheet-data-cutoff";
import { EXCLUDE_TEST_SENDS_FILTER } from "@/lib/email/test-sends";
import { NET_TIMEOUT, withDeadline } from "@/lib/net/timeout";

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

function parsePct(s: string): number { return parseFloat(s.replace("%", "")) || 0; }
function parseSize(s: string): number { return parseInt(s.replace(/[^0-9]/g, ""), 10) || 0; }

const SKIP = ["lily phanthavong", "vicky si", "kristal puguan", "created by", "client name", "reels managed"];

export async function GET(req: NextRequest) {
  if (req.headers.get("X-Dashboard-Session") !== "1") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const tenantId = req.nextUrl.searchParams.get("tenant_id");

  // If a tenant_id is provided, read from Supabase (fast, AI-accessible)
  if (tenantId) {
    const db = getServiceClient();
    const cutoff = sheetDataCutoff();

    // Pre-July 2026: Google Sheet data (email_campaigns) is the source of truth.
    // July 2026+: GHL data (ghl_email_campaigns) is the source of truth — the
    // sheet may lag or never be updated for recent sends.
    const GHL_CUTOVER = "2026-07-01";

    // Fetch all three slices in parallel:
    // 1. Sheet data for pre-July (primary source for that period)
    // 2. GHL data for pre-July (used to fill missing CTR/CTOR/segment on sheet rows)
    // 3. GHL data for July 2026+ (sole source of truth for recent campaigns)
    const [ecResult, ghlPreResult, ghlPostResult] = await Promise.all([
      db.from("email_campaigns")
        .select("date_sent, subject_line, audience_segment, audience_size, open_rate, ctr, ctor, send_day, send_time, notes, email_link, synced_at")
        .eq("tenant_id", tenantId)
        .lt("date_sent", GHL_CUTOVER)
        .lt("date_sent", cutoff)
        .or(EXCLUDE_TEST_SENDS_FILTER)
        .order("date_sent", { ascending: false })
        .limit(500),
      db.from("ghl_email_campaigns")
        .select("date_sent, subject_line, audience_segment, ctr, ctor")
        .eq("tenant_id", tenantId)
        .lt("date_sent", GHL_CUTOVER)   // pre-July GHL: supplement missing metrics
        .order("date_sent", { ascending: false })
        .limit(500),
      db.from("ghl_email_campaigns")
        .select("date_sent, subject_line, audience_segment, audience_size, open_rate, ctr, ctor, email_link, synced_at")
        .eq("tenant_id", tenantId)
        .gte("date_sent", GHL_CUTOVER)  // July 2026+: sole source
        .or(EXCLUDE_TEST_SENDS_FILTER)
        // No sheetDataCutoff() here - that cutoff exists because the Sheet is
        // manually maintained and lags for the in-progress month. GHL data
        // auto-syncs every 4 hours, so the current month is never stale here;
        // hiding it was cutting off the newest campaigns for no reason.
        .order("date_sent", { ascending: false })
        .limit(500),
    ]);

    if (ecResult.error) return NextResponse.json({ error: ecResult.error.message }, { status: 500 });

    type GhlRow = { date_sent: string | null; subject_line: string | null; audience_segment: string | null; audience_size: number | null; open_rate: number | null; ctr: number | null; ctor: number | null; email_link: string | null; synced_at: string | null };

    // Build a lookup of pre-July GHL data keyed by date_sent for fast supplement
    const ghlPreByDate = new Map<string, { ctr: number | null; ctor: number | null; audience_segment: string | null }>();
    for (const g of (ghlPreResult.data ?? [])) {
      if (g.date_sent && !ghlPreByDate.has(g.date_sent)) {
        ghlPreByDate.set(g.date_sent, { ctr: g.ctr, ctor: g.ctor, audience_segment: g.audience_segment });
      }
    }

    // Merge sheet rows with GHL supplement where sheet is missing CTR/CTOR/segment
    const sheetRows = (ecResult.data ?? []).map((r) => {
      const ghl = r.date_sent ? ghlPreByDate.get(r.date_sent) : undefined;
      return {
        ...r,
        ctr:              (!r.ctr && ghl?.ctr)              ? ghl.ctr              : r.ctr,
        ctor:             (!r.ctor && ghl?.ctor)             ? ghl.ctor             : r.ctor,
        audience_segment: (!r.audience_segment && ghl?.audience_segment) ? ghl.audience_segment : r.audience_segment,
      };
    });

    const combined = [
      ...sheetRows,
      ...(ghlPostResult.data ?? [] as GhlRow[]).map((r) => ({
        date_sent:        r.date_sent,
        subject_line:     r.subject_line,
        audience_segment: r.audience_segment,
        audience_size:    r.audience_size,
        open_rate:        r.open_rate,
        ctr:              r.ctr,
        ctor:             r.ctor,
        send_day:         null as string | null,
        send_time:        null as string | null,
        notes:            null as string | null,
        email_link:       r.email_link,
        synced_at:        r.synced_at,
      })),
    ].sort((a, b) => (b.date_sent ?? "").localeCompare(a.date_sent ?? ""));

    const maxDate = new Date(); maxDate.setDate(maxDate.getDate() + 60); // allow up to 60 days in future
    const minDate = new Date("2020-01-01");

    const rows = combined
      .filter((r) => {
        if (!r.date_sent) return false;
        const d = new Date(r.date_sent);
        return d >= minDate && d <= maxDate; // reject clearly wrong dates like year 3036
      })
      .map((r) => ({
        client: "",
        week: r.date_sent,
        size: r.audience_size ?? 0,
        open: r.open_rate ?? 0,
        ctr: r.ctr ?? 0,
        ctor: r.ctor ?? 0,
        seg: r.audience_segment ?? "",
        subj: r.subject_line ?? "",
        send_day: r.send_day ?? "",
        send_time: r.send_time ?? "",
        notes: r.notes ?? "",
        link: (r as { email_link?: string | null }).email_link ?? "",
      }));

    const lastSyncedAt = combined.reduce((best: string | null, r: { synced_at?: string | null }) => {
      if (!r.synced_at) return best;
      return !best || r.synced_at > best ? r.synced_at : best;
    }, null);
    return NextResponse.json({ rows, source: "supabase", lastSyncedAt });
  }

  // No tenant_id - fall back to full sheet fetch (used by the dropdown to list all clients)
  const res = await fetch(CSV_URL, withDeadline({ cache: "no-store" }, NET_TIMEOUT.bulk));
  if (!res.ok) {
    return NextResponse.json({ error: `Sheet fetch failed: HTTP ${res.status}` }, { status: 502 });
  }
  const csv = await res.text();
  const records = parseCSV(csv);

  const rows: { client: string; week: string; size: number; open: number; ctr: number; seg: string; subj: string }[] = [];

  for (let i = 1; i < records.length; i++) {
    const cols = records[i];
    if (cols.length < 10) continue;
    const client = cols[1]?.trim();
    const dateSent = cols[3]?.trim();
    const subj = cols[6]?.trim();
    const seg = cols[7]?.trim();
    const size = parseSize(cols[8] ?? "");
    const open = parsePct(cols[9] ?? "");
    const ctr = parsePct(cols[10] ?? "");

    if (!client || !dateSent) continue;
    if (SKIP.some((s) => client.toLowerCase().includes(s))) continue;
    // No zero-metrics filter here: this path feeds the Settings client-name
    // dropdowns, and a just-added client's rows have no metrics filled yet.

    rows.push({ client, week: dateSent, size, open, ctr, seg: seg || "Unknown", subj: subj || "" });
  }

  return NextResponse.json({ rows, source: "sheet" });
}
