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
    const SEVEN_DAYS = 7 * 24 * 60 * 60;

    // Separate bookings into sendable (event within Meta's 7-day window) and stale.
    // Stale bookings (reservation made more than 7 days ago with no usable timestamp)
    // cannot be attributed — sending them with a fake timestamp poisons Meta's data.
    const sendable: typeof bookings = [];
    const stale: typeof bookings = [];

    for (const b of bookings) {
      const raw = (b.raw_data ?? {}) as Record<string, unknown>;
      const { reservationTs } = extractGuestData(raw);
      const checkInTs = b.check_in ? Math.floor(new Date(b.check_in).getTime() / 1000) : null;

      if (reservationTs && reservationTs >= now - SEVEN_DAYS) {
        sendable.push(b); // booking created within the last 7 days — attributable
      } else if (!reservationTs && checkInTs && checkInTs >= now - SEVEN_DAYS) {
        sendable.push(b); // no creation date but check-in is recent — use check-in
      } else if (!reservationTs && (!checkInTs || checkInTs >= now)) {
        sendable.push(b); // no dates at all or future check-in — use now, still valid
      } else {
        stale.push(b);    // older than 7 days, no valid attribution window
      }
    }

    // Mark stale bookings as sent (without sending) so they don't clog the queue
    if (stale.length > 0) {
      const staleAt = new Date().toISOString();
      for (let i = 0; i < stale.length; i += 500) {
        await db.from("pms_bookings").update({ capi_sent_at: staleAt }).in("id", stale.slice(i, i + 500).map(b => b.id));
      }
    }

    if (!sendable.length) {
      return NextResponse.json({ sent: 0, skipped: stale.length, message: `No attributable bookings — ${stale.length} older than 7 days were cleared from the queue` });
    }

    const events = sendable.map((b) => {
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

      // event_time: reservation creation > recent check-in > now (all capped at now)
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
        _booking_id: b.id, // internal — stripped before sending to Meta
      };
    });

    // Meta requires at least one customer info param (em/ph/fn) per event.
    // Events with no signals cannot be matched and will be rejected by Meta (error_subcode 2804050).
    // Mark them as sent now so they don't clog the queue forever.
    const eventsToSend = events.filter((e) => e.user_data !== undefined);
    const noSignalBookingIds = events.filter((e) => e.user_data === undefined).map((e) => e._booking_id as string);

    if (noSignalBookingIds.length > 0) {
      const noSigAt = new Date().toISOString();
      for (let i = 0; i < noSignalBookingIds.length; i += 500) {
        await db.from("pms_bookings").update({ capi_sent_at: noSigAt }).in("id", noSignalBookingIds.slice(i, i + 500));
      }
    }

    // Strip internal _booking_id before sending to Meta
    const metaEvents = eventsToSend.map(({ _booking_id: _drop, ...e }) => e);

    // Send to Meta in batches of 1000 (API limit per request)
    const capiUrl = `https://graph.facebook.com/${GRAPH_VERSION}/${assignment.pixel_id}/events`;
    let totalReceived = 0;
    const BATCH = 1000;

    for (let i = 0; i < metaEvents.length; i += BATCH) {
      const batch = metaEvents.slice(i, i + BATCH);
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
    // Mark only sendable bookings that had signals as sent
    const sentIds = eventsToSend.map((e) => e._booking_id as string);
    for (let i = 0; i < sentIds.length; i += 500) {
      await db.from("pms_bookings").update({ capi_sent_at: sentAt }).in("id", sentIds.slice(i, i + 500));
    }
    if (metaEvents.length > 0) {
      await db.from("meta_client_assignments").update({ capi_last_sent_at: sentAt }).eq("tenant_id", id);
    }

    const withPhone = metaEvents.filter((e) => e.user_data?.ph).length;
    const withEmail = metaEvents.filter((e) => e.user_data?.em).length;
    const withBoth  = metaEvents.filter((e) => e.user_data?.ph && e.user_data?.em).length;

    return NextResponse.json({
      sent: metaEvents.length,
      skipped_stale: stale.length,
      skipped_no_signals: noSignalBookingIds.length,
      events_received: totalReceived,
      match_quality: {
        with_phone_and_email: withBoth,
        with_phone_only: withPhone - withBoth,
        with_email_only: withEmail - withBoth,
        no_contact: noSignalBookingIds.length,
        ghl_contacts_loaded: phoneMap.size,
      },
      message: `${metaEvents.length} bookings sent to Meta Pixel ${assignment.pixel_id}${stale.length ? ` — ${stale.length} cleared (>7 days old)` : ""}${noSignalBookingIds.length ? ` — ${noSignalBookingIds.length} cleared (no contact info)` : ""} — ${withBoth} with email+phone (best match), ${withPhone - withBoth} phone only`,
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("[meta-capi/sync]", msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
