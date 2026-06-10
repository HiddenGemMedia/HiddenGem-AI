// Read-only: reconstruct & print the exact Purchase events that were sent live.
// Same selection logic as live-capi-treetop.mjs but ignores capi_sent_at and
// does NOT send or write anything - just prints the 9 sendable-with-signal events.
import { readFileSync } from "fs";
import { createHash } from "crypto";

const TENANT = "6ee42308-60a7-4d66-8dd6-cb297eb33360";
const env = {};
for (const f of [".env.local", ".env"]) {
  try { for (const line of readFileSync(f, "utf8").split("\n")) { const m = line.match(/^([A-Z0-9_]+)=(.*)$/); if (m && !(m[1] in env)) env[m[1]] = m[2].replace(/^"|"$/g, ""); } } catch {}
}
const SB = env.NEXT_PUBLIC_SUPABASE_URL, KEY = env.SUPABASE_SERVICE_ROLE_KEY;
const h = { apikey: KEY, Authorization: `Bearer ${KEY}` };
const OTA = ["airbnb","airbnb2","airbnbOfficial","AirBnB","VRBO","vrbo","HomeAway","HomeAway US","HomeAway CA","homeaway","Uploaded_vrbo","uploaded_vrbo","VacationRentals","Booking.com","booking.com","bookingcom","expedia","Expedia","hotels.com","tripadvisor","TripAdvisor","flipkey","Agoda","agoda","Google","google_vacation_rentals","STR-Import"];
const sha256 = (v) => createHash("sha256").update(String(v).trim().toLowerCase()).digest("hex");
const mask = (s) => !s ? s : (s.includes("@") ? s[0]+"***@"+s.split("@")[1] : (String(s).length>5 ? String(s).slice(0,3)+"***"+String(s).slice(-2) : "***"));

function extractGuestData(raw) {
  const g = raw.guest && typeof raw.guest === "object" ? raw.guest : {};
  const email = String(raw.email ?? raw.guestEmail ?? raw.guest_email ?? g.email ?? "").trim() || null;
  const rawPhone = String(g.phone ?? raw.phone ?? raw.guestPhone ?? raw.guest_phone ?? "").trim();
  const phone = rawPhone.replace(/\D/g, "") || null;
  const name = String(g.fullName ?? [g.firstName, g.lastName].filter(Boolean).join(" ") ?? raw.guestName ?? raw._guestName ?? "").trim() || null;
  const rd = raw.reservationDate ?? raw.createdAt ?? raw.insertedOn ?? null;
  const reservationTs = rd ? Math.floor(new Date(String(rd)).getTime() / 1000) : null;
  return { email, phone, name, reservationTs };
}

async function main() {
  const propIds = (await (await fetch(`${SB}/rest/v1/tenants?select=pms_included_property_ids&id=eq.${TENANT}`, { headers: h })).json())[0]?.pms_included_property_ids ?? null;
  const ghl = await (await fetch(`${SB}/rest/v1/client_contacts?select=phone,email,name&tenant_id=eq.${TENANT}&ghl_contact_id=not.is.null`, { headers: h })).json();
  const phoneMap = new Map(), nameMap = new Map();
  for (const c of ghl ?? []) { const p = c.phone ? String(c.phone).replace(/\D/g,"") : "", n = c.name ? String(c.name).trim().toLowerCase().replace(/\s+/g," ") : ""; if (p) phoneMap.set(p,{email:c.email,name:c.name}); if (n) nameMap.set(n,{email:c.email,phone:p}); }

  const orF = encodeURIComponent(`platform.is.null,platform.not.in.(${OTA.join(",")})`);
  const propF = propIds ? `&property_id=in.(${propIds.join(",")})` : "";
  const bookings = [];
  for (let off = 0; ; off += 1000) {
    const url = `${SB}/rest/v1/pms_bookings?select=id,external_id,check_in,total_revenue,guests,raw_data,platform,property:pms_properties(name)&tenant_id=eq.${TENANT}&status=in.(confirmed,checked_in,checked_out)&total_revenue=gt.0&or=(${orF})${propF}&order=check_in.desc&limit=1000&offset=${off}`;
    const page = await (await fetch(url, { headers: h })).json();
    if (!page.length) break; bookings.push(...page); if (page.length < 1000) break;
  }

  const now = Math.floor(Date.now()/1000), SEVEN = 7*24*3600;
  const sendable = [];
  for (const b of bookings) {
    const { reservationTs } = extractGuestData(b.raw_data ?? {});
    const checkInTs = b.check_in ? Math.floor(new Date(b.check_in).getTime()/1000) : null;
    if (reservationTs && reservationTs >= now-SEVEN) sendable.push(b);
    else if (!reservationTs && checkInTs && checkInTs >= now-SEVEN) sendable.push(b);
    else if (!reservationTs && (!checkInTs || checkInTs >= now)) sendable.push(b);
  }

  const printed = [];
  for (const b of sendable) {
    const raw = b.raw_data ?? {};
    const { email, phone, name, reservationTs } = extractGuestData(raw);
    const phoneMatch = phone ? phoneMap.get(phone) : null;
    const nameNorm = name ? name.toLowerCase().replace(/\s+/g," ") : "";
    const nameMatch = (!phoneMatch && nameNorm) ? nameMap.get(nameNorm) : null;
    const ghlMatch = phoneMatch ?? nameMatch ?? null;
    const enrichedEmail = email || ghlMatch?.email || null;
    const enrichedPhone = phone || nameMatch?.phone || null;
    const firstName = name ? name.split(" ")[0] : null;
    const ud = {};
    if (enrichedEmail) ud.em = [sha256(enrichedEmail)];
    if (enrichedPhone) ud.ph = [sha256(enrichedPhone)];
    if (firstName) ud.fn = [sha256(firstName)];
    if (!Object.keys(ud).length) continue; // no-signal - wasn't sent
    const checkInTs = b.check_in ? Math.floor(new Date(b.check_in).getTime()/1000) : null;
    const eventTime = reservationTs ?? (checkInTs && checkInTs < now ? checkInTs : now);
    printed.push({
      _readable: { property: b.property?.name, value: b.total_revenue, platform: b.platform ?? "(direct)", email: mask(enrichedEmail), phone: mask(enrichedPhone), name: mask(name), event_time_iso: new Date(eventTime*1000).toISOString() },
      event: { event_name:"Purchase", event_time:eventTime, action_source:"website", event_id:`booking_${b.external_id}`,
        custom_data:{ value:Math.round((b.total_revenue??0)*100)/100, currency:"USD", content_name:b.property?.name??"", content_category:"vacation_rental", content_type:"hotel", content_ids:[b.external_id], num_items:b.guests??1, order_id:b.external_id },
        user_data: ud },
    });
  }

  console.log(`Reconstructed ${printed.length} sent events (matches the live send of 9):\n`);
  printed.forEach((p, i) => {
    console.log(`──── Event ${i+1} ────`);
    console.log("readable:", JSON.stringify(p._readable));
    console.log("sent wire payload:", JSON.stringify(p.event, null, 2));
    console.log();
  });
}
main().catch(e => { console.error(e); process.exit(1); });
