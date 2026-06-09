// LIVE Meta CAPI send for Treetop Escapes — mirrors
// src/app/api/v1/clients/[id]/meta-capi/sync/route.ts exactly:
//  - only unsent (capi_sent_at IS NULL) direct-booking bookings w/ revenue, within property allowlist
//  - 7-day attribution window: stale bookings are CLEARED (marked sent) not faked
//  - no test_event_code (real attribution)
//  - marks bookings capi_sent_at after a successful send
import { readFileSync } from "fs";
import { createHash } from "crypto";

const TENANT = "6ee42308-60a7-4d66-8dd6-cb297eb33360"; // Treetop Escapes
const GRAPH_VERSION = "v19.0";

const env = {};
for (const f of [".env.local", ".env"]) {
  try { for (const line of readFileSync(f, "utf8").split("\n")) { const m = line.match(/^([A-Z0-9_]+)=(.*)$/); if (m && !(m[1] in env)) env[m[1]] = m[2].replace(/^"|"$/g, ""); } } catch {}
}
const SB = env.NEXT_PUBLIC_SUPABASE_URL, KEY = env.SUPABASE_SERVICE_ROLE_KEY;
const h = { apikey: KEY, Authorization: `Bearer ${KEY}` };
const hj = { ...h, "Content-Type": "application/json" };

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

async function markSent(ids, at) {
  for (let i = 0; i < ids.length; i += 500) {
    const slice = ids.slice(i, i + 500);
    await fetch(`${SB}/rest/v1/pms_bookings?id=in.(${slice.join(",")})`, { method: "PATCH", headers: hj, body: JSON.stringify({ capi_sent_at: at }) });
  }
}

async function main() {
  const assignment = (await (await fetch(`${SB}/rest/v1/meta_client_assignments?select=pixel_id&tenant_id=eq.${TENANT}&is_active=eq.true`, { headers: h })).json())[0];
  const accessToken = (await (await fetch(`${SB}/rest/v1/meta_agency_tokens?select=access_token&limit=1`, { headers: h })).json())[0].access_token;
  const pixelId = assignment.pixel_id;
  const tenant = (await (await fetch(`${SB}/rest/v1/tenants?select=pms_included_property_ids&id=eq.${TENANT}`, { headers: h })).json())[0];
  const propIds = tenant?.pms_included_property_ids ?? null;

  // GHL enrichment maps
  const ghl = await (await fetch(`${SB}/rest/v1/client_contacts?select=phone,email,name&tenant_id=eq.${TENANT}&ghl_contact_id=not.is.null`, { headers: h })).json();
  const phoneMap = new Map(), nameMap = new Map();
  for (const c of ghl ?? []) {
    const p = c.phone ? String(c.phone).replace(/\D/g, "") : "", n = c.name ? String(c.name).trim().toLowerCase().replace(/\s+/g, " ") : "";
    if (p) phoneMap.set(p, { email: c.email, name: c.name });
    if (n) nameMap.set(n, { email: c.email, phone: p });
  }

  // Fetch ALL unsent direct-booking bookings w/ revenue, within property allowlist (paginate)
  const orF = encodeURIComponent(`platform.is.null,platform.not.in.(${OTA.join(",")})`);
  const propF = propIds ? `&property_id=in.(${propIds.join(",")})` : "";
  const bookings = [];
  for (let off = 0; ; off += 1000) {
    const url = `${SB}/rest/v1/pms_bookings?select=id,external_id,check_in,total_revenue,guests,raw_data,property:pms_properties(name)&tenant_id=eq.${TENANT}&status=in.(confirmed,checked_in,checked_out)&capi_sent_at=is.null&total_revenue=gt.0&or=(${orF})${propF}&order=check_in.desc&limit=1000&offset=${off}`;
    const page = await (await fetch(url, { headers: h })).json();
    if (!page.length) break;
    bookings.push(...page);
    if (page.length < 1000) break;
  }

  const now = Math.floor(Date.now() / 1000), SEVEN = 7 * 24 * 3600;
  const sendable = [], stale = [];
  for (const b of bookings) {
    const { reservationTs } = extractGuestData(b.raw_data ?? {});
    const checkInTs = b.check_in ? Math.floor(new Date(b.check_in).getTime() / 1000) : null;
    if (reservationTs && reservationTs >= now - SEVEN) sendable.push(b);
    else if (!reservationTs && checkInTs && checkInTs >= now - SEVEN) sendable.push(b);
    else if (!reservationTs && (!checkInTs || checkInTs >= now)) sendable.push(b);
    else stale.push(b);
  }

  // Clear stale (outside attribution window) — mark sent without sending
  if (stale.length) await markSent(stale.map(b => b.id), new Date().toISOString());

  const events = sendable.map((b) => {
    const raw = b.raw_data ?? {};
    const { email, phone, name, reservationTs } = extractGuestData(raw);
    const phoneMatch = phone ? phoneMap.get(phone) : null;
    const nameNorm = name ? name.toLowerCase().replace(/\s+/g, " ") : "";
    const nameMatch = (!phoneMatch && nameNorm) ? nameMap.get(nameNorm) : null;
    const ghlMatch = phoneMatch ?? nameMatch ?? null;
    const enrichedEmail = email || ghlMatch?.email || null;
    const enrichedPhone = phone || nameMatch?.phone || null;
    const firstName = name ? name.split(" ")[0] : null;
    const ud = {};
    if (enrichedEmail) ud.em = [sha256(enrichedEmail)];
    if (enrichedPhone) ud.ph = [sha256(enrichedPhone)];
    if (firstName) ud.fn = [sha256(firstName)];
    const checkInTs = b.check_in ? Math.floor(new Date(b.check_in).getTime() / 1000) : null;
    const eventTime = reservationTs ?? (checkInTs && checkInTs < now ? checkInTs : now);
    return {
      event_name: "Purchase", event_time: eventTime, action_source: "website", event_id: `booking_${b.external_id}`,
      custom_data: { value: Math.round((b.total_revenue ?? 0) * 100) / 100, currency: "USD", content_name: b.property?.name ?? "", content_category: "vacation_rental", content_type: "hotel", content_ids: [b.external_id], num_items: b.guests ?? 1, order_id: b.external_id },
      user_data: Object.keys(ud).length ? ud : undefined, _booking_id: b.id,
    };
  });

  const eventsToSend = events.filter(e => e.user_data !== undefined);
  const noSignalIds = events.filter(e => e.user_data === undefined).map(e => e._booking_id);
  if (noSignalIds.length) await markSent(noSignalIds, new Date().toISOString());

  const metaEvents = eventsToSend.map(({ _booking_id, ...e }) => e);
  console.log(`Pixel ${pixelId} | scanned ${bookings.length} | stale-cleared ${stale.length} | no-signal ${noSignalIds.length} | SENDING ${metaEvents.length}`);

  let received = 0;
  const BATCH = 1000;
  for (let i = 0; i < metaEvents.length; i += BATCH) {
    const batch = metaEvents.slice(i, i + BATCH);
    const res = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${pixelId}/events`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ data: batch, access_token: accessToken }) });
    const body = await res.json();
    if (!res.ok) { console.error(`Meta error on batch ${Math.floor(i/BATCH)+1}:`, JSON.stringify(body, null, 2)); console.error("Aborting — sendable bookings NOT marked sent."); process.exit(1); }
    received += body.events_received ?? 0;
    console.log(`  batch ${Math.floor(i/BATCH)+1}: events_received ${body.events_received}`);
  }

  const sentAt = new Date().toISOString();
  await markSent(eventsToSend.map(e => e._booking_id), sentAt);
  if (metaEvents.length) await fetch(`${SB}/rest/v1/meta_client_assignments?tenant_id=eq.${TENANT}`, { method: "PATCH", headers: hj, body: JSON.stringify({ capi_last_sent_at: sentAt }) });

  console.log(`\n✅ LIVE: sent ${received} Purchase events to pixel ${pixelId}. stale-cleared ${stale.length}, no-signal-cleared ${noSignalIds.length}. Bookings marked capi_sent_at.`);
}
main().catch(e => { console.error(e); process.exit(1); });
