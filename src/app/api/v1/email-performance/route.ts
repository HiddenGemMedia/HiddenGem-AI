import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase/service";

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
    const { data, error } = await db
      .from("email_campaigns")
      .select("date_sent, subject_line, audience_segment, audience_size, open_rate, ctr, ctor, send_day, send_time, notes, synced_at")
      .eq("tenant_id", tenantId)
      .order("date_sent", { ascending: false })
      .limit(500);

    if (error) return NextResponse.json({ error: error.message }, { status: 500 });

    const maxDate = new Date(); maxDate.setDate(maxDate.getDate() + 60); // allow up to 60 days in future
    const minDate = new Date("2020-01-01");

    const rows = (data ?? [])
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
      }));

    const lastSyncedAt = (data ?? []).reduce((best: string | null, r: { synced_at?: string | null }) => {
      if (!r.synced_at) return best;
      return !best || r.synced_at > best ? r.synced_at : best;
    }, null);
    return NextResponse.json({ rows, source: "supabase", lastSyncedAt });
  }

  // No tenant_id - fall back to full sheet fetch (used by the dropdown to list all clients)
  const res = await fetch(CSV_URL, { cache: "no-store" });
  if (!res.ok) {
    return NextResponse.json({ error: `Sheet fetch failed: HTTP ${res.status}` }, { status: 502 });
  }
  const csv = await res.text();
  const lines = csv.split("\n").map((l) => l.replace(/\r$/, ""));

  const rows: { client: string; week: string; size: number; open: number; ctr: number; seg: string; subj: string }[] = [];

  for (let i = 1; i < lines.length; i++) {
    const cols = parseCSVRow(lines[i]);
    if (cols.length < 10) continue;
    const client = cols[1]?.trim();
    const dateSent = cols[3]?.trim();
    const subj = cols[6]?.trim();
    const seg = cols[7]?.trim();
    const size = parseSize(cols[8]);
    const open = parsePct(cols[9]);
    const ctr = parsePct(cols[10]);

    if (!client || !dateSent) continue;
    if (SKIP.some((s) => client.toLowerCase().includes(s))) continue;
    if (!open && !ctr && !size) continue;

    rows.push({ client, week: dateSent, size, open, ctr, seg: seg || "Unknown", subj: subj || "" });
  }

  return NextResponse.json({ rows, source: "sheet" });
}
