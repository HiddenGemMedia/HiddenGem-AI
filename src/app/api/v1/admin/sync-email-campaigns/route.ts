import { NextRequest } from "next/server";
import { error, ok } from "@/lib/api/response";
import { getServiceClient } from "@/lib/supabase/service";

// Loops over many clients/sheet tabs - extend past the 10s default so the sync
// isn't killed mid-run (surfaces as a bare "sync error").
export const runtime = "nodejs";
export const maxDuration = 60;

const SHEET_ID = "119dqewo4ozPhqFX54SpEJxiGgbxaoSUsamY3oaJpQXY";
const SHEET_GID = "547280617";
const CSV_URL = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/export?format=csv&gid=${SHEET_GID}`;

function parseCSVRow(line: string): string[] {
  const fields: string[] = [];
  let cur = "";
  let inQuote = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuote && line[i + 1] === '"') { cur += '"'; i++; }
      else { inQuote = !inQuote; }
    } else if (ch === "," && !inQuote) {
      fields.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  fields.push(cur.trim());
  return fields;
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
  const res = await fetch(CSV_URL, { cache: "no-store" });
  if (!res.ok) return error("INTERNAL_ERROR", `Sheet fetch failed: HTTP ${res.status}`);
  const csv = await res.text();

  const lines = csv.split("\n").map((l) => l.replace(/\r$/, ""));

  // Build sheet-name → tenant_id map via email_sheet_client column
  const db = getServiceClient();
  const { data: tenants } = await db
    .from("tenants")
    .select("id, name, email_sheet_client")
    .eq("is_active", true);

  const clientMap = new Map<string, string>(); // sheetName → tenantId
  for (const t of tenants ?? []) {
    if (t.email_sheet_client) clientMap.set(t.email_sheet_client, t.id);
  }

  if (!clientMap.size) {
    return error("INTERNAL_ERROR", "No tenants have an email_sheet_client mapping. Set it in Settings → Email tab first.");
  }

  // Parse rows - row 0 = header, data starts at row 1
  // col[0]=empty, col[1]=Client, col[2]=Created By, col[3]=Date Sent,
  // col[4]=Week Day, col[5]=Time Deployed, col[6]=Subject, col[7]=Segment,
  // col[8]=Size, col[9]=Open Rate, col[10]=CTR, col[11]=CTOR, col[12]=Link, col[13]=Notes
  const rows: {
    tenant_id: string; date_sent: string; subject_line: string | null;
    audience_segment: string | null; audience_size: number | null;
    open_rate: number | null; ctr: number | null; ctor: number | null;
    send_day: string | null; send_time: string | null; notes: string | null;
    synced_at: string;
  }[] = [];

  const now = new Date().toISOString();

  for (let i = 1; i < lines.length; i++) {
    const cols = parseCSVRow(lines[i]);
    if (cols.length < 10) continue;

    const clientName = cols[1]?.trim();
    if (!clientName) continue;
    if (SKIP.some((s) => clientName.toLowerCase().includes(s))) continue;

    const tenantId = clientMap.get(clientName);
    if (!tenantId) continue; // not mapped

    const rawDate = cols[3]?.trim();
    if (!rawDate) continue;
    const dateObj = new Date(rawDate);
    if (isNaN(dateObj.getTime())) continue;
    // Reject clearly wrong dates - emails are past sends, not 1000 years in the future
    const year = dateObj.getFullYear();
    if (year < 2020 || year > new Date().getFullYear() + 1) continue;
    const dateSent = dateObj.toISOString().split("T")[0];

    rows.push({
      tenant_id: tenantId,
      date_sent: dateSent,
      send_day:  cols[4]?.trim() || null,
      send_time: cols[5]?.trim() || null,
      subject_line:     cols[6]?.trim() || null,
      audience_segment: cols[7]?.trim() || null,
      audience_size:    parseSize(cols[8]),
      open_rate:        parsePct(cols[9]),
      ctr:              parsePct(cols[10]),
      ctor:             parsePct(cols[11]),
      notes:            cols[13]?.trim() || null,
      synced_at: now,
    });
  }

  if (!rows.length) {
    return error("INTERNAL_ERROR", "No rows matched any mapped client. Check that email_sheet_client names match the sheet exactly.");
  }

  // Deduplicate by (tenant_id, date_sent, subject_line) - sheet may have duplicate rows
  const seen = new Set<string>();
  const deduped = rows.filter((r) => {
    const k = `${r.tenant_id}|${r.date_sent}|${r.subject_line ?? ""}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });

  // Upsert in batches of 200
  let inserted = 0;
  for (let i = 0; i < deduped.length; i += 200) {
    const { error: upsertErr } = await db
      .from("email_campaigns")
      .upsert(deduped.slice(i, i + 200), { onConflict: "tenant_id,date_sent,subject_line" });
    if (upsertErr) return error("INTERNAL_ERROR", upsertErr.message);
    inserted += Math.min(200, deduped.length - i);
  }

  return ok({ inserted, total: deduped.length, mappedClients: [...clientMap.keys()] });
}
