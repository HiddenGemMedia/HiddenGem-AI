import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase/service";

function isAdmin(req: NextRequest) {
  const secret = process.env.ADMIN_SECRET ?? process.env.CRON_SECRET;
  return secret && req.headers.get("X-Admin-Secret") === secret;
}

// GET /api/v1/admin/test-hostfully
// Fetches Hostfully credentials, grabs one confirmed lead, calls POST /quotes on it
// and returns the raw API response — to verify pricing works before a full sync
export async function GET(req: NextRequest) {
  if (!isAdmin(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const db = getServiceClient();

  // Find any active Hostfully connection
  const { data: conn } = await db
    .from("pms_connections")
    .select("id, tenant_id, credentials")
    .eq("provider", "hostfully")
    .eq("is_active", true)
    .limit(1)
    .single();

  if (!conn) return NextResponse.json({ error: "No active Hostfully connection found" });

  const creds = conn.credentials as { api_key: string; agency_uid: string };
  const BASE = "https://platform.hostfully.com/api/v3.3";
  const headers = { "X-HOSTFULLY-APIKEY": creds.api_key, Accept: "application/json" };

  // Fetch one confirmed lead to use as test data
  const leadsUrl = new URL(`${BASE}/leads`);
  leadsUrl.searchParams.set("agencyUid", creds.agency_uid);
  leadsUrl.searchParams.set("_limit", "20");
  const leadsRes = await fetch(leadsUrl.toString(), { headers });
  const leadsData = await leadsRes.json() as Record<string, unknown>;
  const leads = (leadsData.leads ?? []) as Record<string, unknown>[];

  if (!leads.length) {
    return NextResponse.json({ error: "No leads found", leadsResponse: leadsData });
  }

  // Pick first confirmed booking (has actual dates worth quoting)
  const CONFIRMED = new Set(["BOOKED", "CHECKED_IN", "CHECKED_OUT"]);
  const lead = leads.find((l) => CONFIRMED.has(String(l.status ?? ""))) ?? leads[0];
  const propertyUid = String(lead.propertyUid ?? lead.propertyId ?? "");
  const checkIn  = String(lead.checkInLocalDateTime  ?? lead.checkInDate  ?? "").slice(0, 10);
  const checkOut = String(lead.checkOutLocalDateTime ?? lead.checkOutDate ?? "").slice(0, 10);
  const guests   = Math.max(1, Number(lead.numberOfGuests ?? 2));

  // Test POST /quotes
  const quotesUrl = new URL(`${BASE}/quotes`);
  quotesUrl.searchParams.set("agencyUid", creds.agency_uid);
  const quotesRes = await fetch(quotesUrl.toString(), {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({
      agencyUid: creds.agency_uid,
      propertyUid,
      checkInLocalDateTime: checkIn,
      checkOutLocalDateTime: checkOut,
      guests,
    }),
  });

  const quotesStatus = quotesRes.status;
  let quotesData: unknown;
  try { quotesData = await quotesRes.json(); } catch { quotesData = await quotesRes.text().catch(() => ""); }

  // Also test GET /quotes list endpoint
  const quotesListUrl = new URL(`${BASE}/quotes`);
  quotesListUrl.searchParams.set("agencyUid", creds.agency_uid);
  quotesListUrl.searchParams.set("_limit", "5");
  const quotesListRes = await fetch(quotesListUrl.toString(), { headers });
  const quotesListStatus = quotesListRes.status;
  let quotesListData: unknown;
  try { quotesListData = await quotesListRes.json(); } catch { quotesListData = await quotesListRes.text().catch(() => ""); }

  return NextResponse.json({
    tenant_id: conn.tenant_id,
    lead_sample: {
      uid: lead.uid,
      status: lead.status,
      propertyUid,
      checkIn,
      checkOut,
      guests,
    },
    lead_keys: Object.keys(lead),
    post_quotes: {
      status: quotesStatus,
      response: quotesData,
    },
    get_quotes_list: {
      status: quotesListStatus,
      response: quotesListData,
    },
  });
}
