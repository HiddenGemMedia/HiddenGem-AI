import { DIRECT_BOOKING_OR_FILTER } from "@/lib/meta/direct-booking-platforms";
import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase/service";
import { decryptToken } from "@/lib/crypto/credentials";
import { createHash } from "crypto";
import { resolvePropertyIds } from "@/lib/pms/property-filter";

const GRAPH_VERSION = "v19.0";

function isDashboard(req: NextRequest) {
  return req.headers.get("X-Dashboard-Session") === "1";
}

function sha256(value: string): string {
  return createHash("sha256").update(value.trim().toLowerCase()).digest("hex");
}

// Extract guest contact info from different PMS raw_data structures
function extractGuestData(raw: Record<string, unknown>) {
  const guest = (raw.guest ?? {}) as Record<string, unknown>;

  // Email: try all known locations (often redacted by PMS APIs)
  const email =
    String(raw.email ?? raw.guestEmail ?? raw.guest_email ?? guest.email ?? "").trim() || null;

  // Phone: Guesty stores it in raw.guest.phone, Hostaway in raw.phone
  const rawPhone = String(
    guest.phone ?? raw.phone ?? raw.guestPhone ?? raw.guest_phone ?? ""
  ).trim();
  // Normalize: strip non-digits for hashing
  const phone = rawPhone.replace(/\D/g, "") || null;

  // Guest name (for possible future matching)
  const name = String(
    guest.fullName ?? [guest.firstName, guest.lastName].filter(Boolean).join(" ") ??
    raw.guestName ?? raw._guestName ?? ""
  ).trim() || null;

  // Booking creation time (when the guest booked, not when they check in)
  // This is critical for correct attribution window matching in Meta
  const reservationDateRaw =
    raw.reservationDate ?? raw.createdAt ?? raw.insertedOn ?? raw.reservationDate ?? null;
  const reservationTs = reservationDateRaw
    ? Math.floor(new Date(String(reservationDateRaw)).getTime() / 1000)
    : null;

  return { email, phone, name, reservationTs };
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!isDashboard(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const { id } = await params;
    const db = getServiceClient();

    const { data: assignment } = await db
      .from("meta_client_assignments")
      .select("pixel_id, capi_last_sent_at, ad_account_id")
      .eq("tenant_id", id)
      .eq("is_active", true)
      .maybeSingle();

    if (!assignment) return NextResponse.json({ error: "No active Meta Ads connection" }, { status: 404 });
    if (!assignment.pixel_id) return NextResponse.json({ error: "No Pixel ID — add it in Settings → Meta Ads" }, { status: 400 });

    const { data: metaConn } = await db
      .from("meta_agency_tokens")
      .select("access_token")
      .limit(1)
      .maybeSingle();

    if (!metaConn) return NextResponse.json({ error: "No Meta agency token found — connect Meta Ads in Settings" }, { status: 404 });
    const accessToken = await decryptToken(metaConn.access_token);

    const includedPropertyIds = await resolvePropertyIds(db, id);

    // Fetch ALL unsent bookings (paginate to bypass Supabase 1000-row cap)
    type BookingRow = { id: string; external_id: string; check_in: string | null; total_revenue: number | null; guests: number | null; raw_data: Record<string, unknown> | null; property: { name?: string } | null };
    const allBookings: BookingRow[] = [];
    let offset = 0;
    while (true) {
      let pageQuery = db
        .from("pms_bookings")
        .select("id, external_id, check_in, total_revenue, guests, raw_data, property:pms_properties(name)")
        .eq("tenant_id", id)
        .in("status", ["confirmed", "checked_in", "checked_out"])
        .is("capi_sent_at", null)
        .not("total_revenue", "is", null)
        .gt("total_revenue", 0)
        .or(DIRECT_BOOKING_OR_FILTER)
        .order("check_in", { ascending: false })
        .range(offset, offset + 999);
      if (includedPropertyIds) pageQuery = pageQuery.in("property_id", includedPropertyIds);
      const { data: page } = await pageQuery;
      if (!page?.length) break;
      allBookings.push(...(page as unknown as BookingRow[]));
      if (page.length < 1000) break;
      offset += 1000;
    }
    const bookings = allBookings;

    // Load ALL GHL contacts for cross-signal matching
    // Guests often use different phones when booking vs. inquiry form.
    // We match by phone first, then fall back to name matching.
    const { data: ghlContacts } = await db
      .from("client_contacts")
      .select("phone, email, name")
      .eq("tenant_id", id)
      .not("ghl_contact_id", "is", null);

    // phone (normalized) → { email, name }
    const phoneMap = new Map<string, { email: string | null; name: string | null }>();
    // normalized name → { email, phone }
    const nameMap  = new Map<string, { email: string | null; phone: string | null }>();

    for (const c of ghlContacts ?? []) {
      const phone = c.phone ? String(c.phone).replace(/\D/g, "") : "";
      const name  = c.name  ? String(c.name).trim().toLowerCase().replace(/\s+/g, " ") : "";
      if (phone) phoneMap.set(phone, { email: c.email, name: c.name });
      if (name)  nameMap.set(name,   { email: c.email, phone });
    }

    if (!bookings?.length) {
      return NextResponse.json({ sent: 0, message: "No new bookings to attribute" });
    }

    const now = Math.floor(Date.now() / 1000);

    const events = bookings.map((b) => {
      const raw = (b.raw_data ?? {}) as Record<string, unknown>;
      const { email, phone, name, reservationTs } = extractGuestData(raw);
      const propertyName = (b.property as { name?: string } | null)?.name ?? "";

      // 1. Try phone match (most reliable)
      const phoneMatch = phone ? phoneMap.get(phone) : null;
      // 2. Fallback: name match (covers guests who used a different phone number)
      const guestNameNorm = name ? name.toLowerCase().replace(/\s+/g, " ") : "";
      const nameMatch = (!phoneMatch && guestNameNorm) ? nameMap.get(guestNameNorm) : null;
      const ghlMatch = phoneMatch ?? nameMatch ?? null;

      const enrichedEmail = email || ghlMatch?.email || null;
      const enrichedPhone = phone || nameMatch?.phone || null;
      const firstName = name ? name.split(" ")[0] : null;

      // Build user_data — send every signal we have; Meta tries each independently
      const userData: Record<string, unknown> = {};
      if (enrichedEmail) userData.em = [sha256(enrichedEmail)];
      if (enrichedPhone) userData.ph = [sha256(enrichedPhone)];
      if (firstName)     userData.fn = [sha256(firstName)]; // first name as tiebreaker

      // event_time: reservation creation > check-in (capped at now) > now
      // Meta requires a timestamp within the last 7 days — never send a future date.
      const checkInTs = b.check_in ? Math.floor(new Date(b.check_in).getTime() / 1000) : null;
      const eventTime = reservationTs ?? (checkInTs && checkInTs < now ? checkInTs : now);

      return {
        event_name: "Purchase",
        event_time: eventTime,
        action_source: "website",
        event_id: `booking_${b.external_id}`, // deduplication key (matches pixel event_id if set)
        custom_data: {
          value: Math.round((b.total_revenue ?? 0) * 100) / 100,
          currency: "USD",
          content_name: propertyName,
          content_category: "vacation_rental",
          content_type: "hotel",
          content_ids: [b.external_id], // booking ID for catalog matching
          num_items: b.guests ?? 1,
          order_id: b.external_id, // links to any existing pixel purchase event
        },
        user_data: Object.keys(userData).length > 0 ? userData : undefined,
      };
    });

    // Send to Meta in batches of 1000 (API limit per request)
    const capiUrl = `https://graph.facebook.com/${GRAPH_VERSION}/${assignment.pixel_id}/events`;
    let totalReceived = 0;
    const BATCH = 1000;

    for (let i = 0; i < events.length; i += BATCH) {
      const batch = events.slice(i, i + BATCH);
      const capiRes = await fetch(capiUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ data: batch, access_token: accessToken }),
        signal: AbortSignal.timeout(20000),
      });
      const capiBody = await capiRes.json();
      if (!capiRes.ok) {
        return NextResponse.json({ error: `Meta CAPI error on batch ${Math.floor(i/BATCH)+1}: ${JSON.stringify(capiBody)}` }, { status: 502 });
      }
      totalReceived += capiBody.events_received ?? 0;
    }

    const sentAt = new Date().toISOString();
    // Mark in batches of 500 (Supabase IN clause limit)
    for (let i = 0; i < bookings.length; i += 500) {
      await db.from("pms_bookings").update({ capi_sent_at: sentAt }).in("id", bookings.slice(i, i + 500).map((b) => b.id));
    }
    await db.from("meta_client_assignments").update({ capi_last_sent_at: sentAt }).eq("tenant_id", id);

    const withPhone = events.filter((e) => e.user_data?.ph).length;
    const withEmail = events.filter((e) => e.user_data?.em).length;
    const withBoth  = events.filter((e) => e.user_data?.ph && e.user_data?.em).length;

    return NextResponse.json({
      sent: events.length,
      events_received: totalReceived,
      match_quality: {
        with_phone_and_email: withBoth,
        with_phone_only: withPhone - withBoth,
        with_email_only: withEmail - withBoth,
        no_contact: events.length - Math.max(withPhone, withEmail),
        ghl_contacts_loaded: phoneMap.size,
      },
      message: `${events.length} bookings sent to Meta Pixel ${assignment.pixel_id} — ${withBoth} with email+phone (best match), ${withPhone - withBoth} phone only`,
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("[meta-capi/sync]", msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
