// Read-only Meta CAPI test sender for Treetop Escapes.
// Mirrors src/app/api/v1/clients/[id]/meta-capi/sync/route.ts but:
//  - sends with test_event_code (Test Events only, no production impact)
//  - does NOT mutate the database (capi_sent_at untouched)
// Usage: node scripts/test-capi-treetop.mjs
import { readFileSync } from "fs";
import { createHash } from "crypto";

const TENANT = "6ee42308-60a7-4d66-8dd6-cb297eb33360"; // Treetop Escapes
const TEST_EVENT_CODE = "TEST69972";
const GRAPH_VERSION = "v19.0";
const MAX_EVENTS = 20; // cap for a test

// --- env ---
const env = {};
for (const f of [".env.local", ".env"]) {
  try {
    for (const line of readFileSync(f, "utf8").split("\n")) {
      const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
      if (m && !(m[1] in env)) env[m[1]] = m[2].replace(/^"|"$/g, "");
    }
  } catch {}
}
const SB = env.NEXT_PUBLIC_SUPABASE_URL;
const KEY = env.SUPABASE_SERVICE_ROLE_KEY;
const sbHeaders = { apikey: KEY, Authorization: `Bearer ${KEY}` };

const OTA = ["airbnb","airbnb2","airbnbOfficial","AirBnB","VRBO","vrbo","HomeAway","HomeAway US","HomeAway CA","homeaway","Uploaded_vrbo","uploaded_vrbo","VacationRentals","Booking.com","booking.com","bookingcom","expedia","Expedia","hotels.com","tripadvisor","TripAdvisor","flipkey","Agoda","agoda","Google","google_vacation_rentals","STR-Import"];
const sha256 = (v) => createHash("sha256").update(String(v).trim().toLowerCase()).digest("hex");

function extractGuestData(raw) {
  const guest = raw.guest && typeof raw.guest === "object" ? raw.guest : {};
  const email = String(raw.email ?? raw.guestEmail ?? raw.guest_email ?? guest.email ?? "").trim() || null;
  const rawPhone = String(guest.phone ?? raw.phone ?? raw.guestPhone ?? raw.guest_phone ?? "").trim();
  const phone = rawPhone.replace(/\D/g, "") || null;
  const name = String(guest.fullName ?? [guest.firstName, guest.lastName].filter(Boolean).join(" ") ?? raw.guestName ?? raw._guestName ?? "").trim() || null;
  const rd = raw.reservationDate ?? raw.createdAt ?? raw.insertedOn ?? null;
  const reservationTs = rd ? Math.floor(new Date(String(rd)).getTime() / 1000) : null;
  return { email, phone, name, reservationTs };
}

async function main() {
  // 1) Pixel + token
  const assignment = (await (await fetch(`${SB}/rest/v1/meta_client_assignments?select=pixel_id&tenant_id=eq.${TENANT}&is_active=eq.true`, { headers: sbHeaders })).json())[0];
  const tokenRow = (await (await fetch(`${SB}/rest/v1/meta_agency_tokens?select=access_token&limit=1`, { headers: sbHeaders })).json())[0];
  const pixelId = assignment.pixel_id;
  const accessToken = tokenRow.access_token; // plaintext

  // 2) GHL contacts for enrichment
  const ghl = await (await fetch(`${SB}/rest/v1/client_contacts?select=phone,email,name&tenant_id=eq.${TENANT}&ghl_contact_id=not.is.null`, { headers: sbHeaders })).json();
  const phoneMap = new Map(), nameMap = new Map();
  for (const c of ghl ?? []) {
    const p = c.phone ? String(c.phone).replace(/\D/g, "") : "";
    const n = c.name ? String(c.name).trim().toLowerCase().replace(/\s+/g, " ") : "";
    if (p) phoneMap.set(p, { email: c.email, name: c.name });
    if (n) nameMap.set(n, { email: c.email, phone: p });
  }

  // 3) Direct-booking bookings with revenue (read-only)
  const orFilter = encodeURIComponent(`platform.is.null,platform.not.in.(${OTA.join(",")})`);
  const url = `${SB}/rest/v1/pms_bookings?select=id,external_id,check_in,total_revenue,guests,raw_data,property:pms_properties(name)&tenant_id=eq.${TENANT}&status=in.(confirmed,checked_in,checked_out)&total_revenue=gt.0&or=(${orFilter})&order=check_in.desc&limit=300`;
  const bookings = await (await fetch(url, { headers: sbHeaders })).json();

  const now = Math.floor(Date.now() / 1000);
  const events = [];
  let noSignal = 0;
  for (const b of bookings) {
    if (events.length >= MAX_EVENTS) break;
    const raw = b.raw_data ?? {};
    const { email, phone, name, reservationTs } = extractGuestData(raw);
    const guestNameNorm = name ? name.toLowerCase().replace(/\s+/g, " ") : "";
    const phoneMatch = phone ? phoneMap.get(phone) : null;
    const nameMatch = (!phoneMatch && guestNameNorm) ? nameMap.get(guestNameNorm) : null;
    const enrichedEmail = email || phoneMatch?.email || nameMatch?.email || null;
    const enrichedPhone = phone || nameMatch?.phone || null;
    const firstName = name ? name.split(" ")[0] : null;

    const userData = { client_ip_address: "254.254.254.254", client_user_agent: "Mozilla/5.0 (CAPI test)" };
    if (enrichedEmail) userData.em = [sha256(enrichedEmail)];
    if (enrichedPhone) userData.ph = [sha256(enrichedPhone)];
    if (firstName) userData.fn = [sha256(firstName)];
    if (!userData.em && !userData.ph && !userData.fn) { noSignal++; continue; }

    // Test events must be within window/not future - clamp to now if stale
    const checkInTs = b.check_in ? Math.floor(new Date(b.check_in).getTime() / 1000) : null;
    let eventTime = reservationTs ?? (checkInTs && checkInTs < now ? checkInTs : now);
    if (eventTime < now - 7 * 24 * 3600 || eventTime > now) eventTime = now;

    events.push({
      event_name: "Purchase",
      event_time: eventTime,
      action_source: "website",
      event_id: `booking_${b.external_id}`,
      custom_data: {
        value: Math.round((b.total_revenue ?? 0) * 100) / 100,
        currency: "USD",
        content_name: b.property?.name ?? "",
        content_category: "vacation_rental",
        content_type: "hotel",
        content_ids: [b.external_id],
        num_items: b.guests ?? 1,
        order_id: b.external_id,
      },
      user_data: userData,
    });
  }

  console.log(`Treetop pixel: ${pixelId} | bookings scanned: ${bookings.length} | no-signal skipped: ${noSignal} | events to send: ${events.length}`);
  if (!events.length) { console.log("Nothing to send."); return; }

  // 4) POST to Meta with test_event_code
  const res = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${pixelId}/events`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ data: events, access_token: accessToken, test_event_code: TEST_EVENT_CODE }),
  });
  const json = await res.json();
  console.log("\nMeta response:");
  console.log(JSON.stringify(json, null, 2));
  console.log(`\nNo database rows were modified. Check Events Manager → pixel ${pixelId} → Test Events (code ${TEST_EVENT_CODE}).`);
}

main().catch((e) => { console.error(e); process.exit(1); });
