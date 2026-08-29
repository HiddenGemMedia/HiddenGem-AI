import { NextRequest, NextResponse } from "next/server";
import { NET_TIMEOUT, withDeadline } from "@/lib/net/timeout";

const SHEET_ID = "1VnojM0GKQV7RpAvqmrU3WsEFCkA9bMqU5uOtNu4NZaY";
// Overview tab lists all clients by name - we use these as sheet tab names
const OVERVIEW_URL = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/gviz/tq?tqx=out:json&sheet=Overview`;

function isDashboard(req: NextRequest) {
  const adminSecret = process.env.ADMIN_SECRET;
  return req.headers.get("X-Dashboard-Session") === "1" ||
    (!!adminSecret && req.headers.get("X-Admin-Secret") === adminSecret);
}

export async function GET(req: NextRequest) {
  if (!isDashboard(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const res = await fetch(OVERVIEW_URL, withDeadline({ cache: "no-store" }, NET_TIMEOUT.standard));
    const text = await res.text();
    // Strip Google's JSONP wrapper: /*O_o*/\ngoogle.visualization.Query.setResponse({...});
    const json = JSON.parse(text.replace(/^[^(]+\(/, "").replace(/\);?\s*$/, ""));
    const rows: { c: ({ v: string | null } | null)[] }[] = json?.table?.rows ?? [];

    // Column 1 (index 1) = Client name, skip header row if present
    const clients: { name: string; am: string }[] = [];
    for (const row of rows) {
      const am = row.c?.[0]?.v?.trim() ?? "";
      const name = row.c?.[1]?.v?.trim() ?? "";
      if (name && name !== "Client" && am !== "Account Manager") {
        clients.push({ name, am });
      }
    }

    return NextResponse.json({ clients });
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 502 });
  }
}
