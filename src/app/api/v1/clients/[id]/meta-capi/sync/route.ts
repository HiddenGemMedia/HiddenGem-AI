import { DIRECT_BOOKING_OR_FILTER, isDirectPlatform } from "@/lib/meta/direct-booking-platforms";
import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase/service";
import { decryptToken } from "@/lib/crypto/credentials";
import { sha256, normalizeName, normalizePhoneForMeta } from "@/lib/meta/hash";
import { resolvePropertyIds } from "@/lib/pms/property-filter";
import { extractGuestData } from "@/lib/meta/guest-data";
import { getChatWebhook, postToChatWebhook } from "@/lib/ops-agent/chat-webhooks";
import { isSuperPlus } from "@/lib/roles";
import { CLICK_WINDOW_DAYS, isClickStillAttributable } from "@/lib/meta/click-ids";

const GRAPH_VERSION = "v19.0";

// First runs paginate a client's whole unsent backlog + chunked DB updates +
// Meta batches - needs more than the 10s default function budget.
export const runtime = "nodejs";
export const maxDuration = 60;

// Netlify scheduler (meta-capi-sync.mts) authenticates with the CRON_SECRET
// Bearer header but carries no X-User-Email, so isSuperPlus alone would 401 it.
function isCronCaller(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  return !!secret && req.headers.get("authorization") === `Bearer ${secret}`;
}


/**
 * Page a CAPI send failure to Google Chat. Never throws - alerting must not
 * break or block a send.
 *
 * This used to read GOOGLE_CHAT_WEBHOOK_URL and return immediately when it was
 * unset, which it is (checked against the live Netlify environment, 1 Sep
 * 2026). So every branch that called this believed it was raising an alarm and
 * was in fact writing to a function log nobody reads.
 *
 * That is a bad failure to have on this path in particular: a rejected batch
 * means conversions silently stop reaching Meta, the ads keep spending against
 * a model that is no longer being fed, and the only visible symptom is
 * attribution quietly getting worse. It now falls back to the same configured
 * Chat webhook the site-health alerts already use, so a rejection is seen.
 */
async function alertCapiFailure(text: string): Promise<void> {
  try {
    const webhook =
      process.env.GOOGLE_CHAT_WEBHOOK_URL ||
      (await getChatWebhook(process.env.ASANA_ALERTS_SPACE || "Client Websites"));
    if (!webhook) {
      console.error(`[meta-capi] NO ALERT CHANNEL CONFIGURED - this went unseen: ${text}`);
      return;
    }
    await postToChatWebhook(webhook, `⚠️ ${text}`);
  } catch {
    /* best-effort */
  }
}

// Every outcome stamps capi_sent_at (the dequeue marker); capi_status records
// whether Meta really received the event or the booking was only cleared.
// capi_status is not yet in the generated DB types (added in migration 00054).
async function stampBookings(
  db: ReturnType<typeof getServiceClient>,
  ids: string[],
  stamp: { capi_sent_at: string; capi_status: "sent" | "skipped_stale" | "skipped_no_signal" }
) {
  for (let i = 0; i < ids.length; i += 500) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await db.from("pms_bookings").update(stamp as any).in("id", ids.slice(i, i + 500));
  }
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  // Sends are irreversible - require admin+ (or the internal scheduler)
  if (!isCronCaller(req) && !(await isSuperPlus(req))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const { id } = await params;
    const db = getServiceClient();

    // capi_enabled (migration 00065) may not exist yet in prod - migrations
    // are applied by hand. Fall back to the legacy select so a not-yet-run
    // migration can never break sends (missing column = enabled, i.e. exactly
    // today's behavior).
    type Assignment = { pixel_id: string | null; capi_last_sent_at: string | null; ad_account_id: string | null; capi_enabled?: boolean };
    const assignmentQuery = (cols: string) =>
      db.from("meta_client_assignments").select(cols).eq("tenant_id", id).eq("is_active", true).maybeSingle();
    let { data: assignment } = (await assignmentQuery("pixel_id, capi_last_sent_at, ad_account_id, capi_enabled")) as unknown as { data: Assignment | null };
    const legacy = await (assignment ? null : assignmentQuery("pixel_id, capi_last_sent_at, ad_account_id"));
    if (!assignment && legacy?.data) assignment = legacy.data as unknown as Assignment;

    if (!assignment) return NextResponse.json({ error: "No active Meta Ads connection" }, { status: 404 });
    if (!assignment.pixel_id) return NextResponse.json({ error: "No Pixel ID - add it in Settings → Meta Ads" }, { status: 400 });
    // Per-client CAPI kill switch. THE authoritative gate: both the cron
    // scheduler and the admin "Send to Meta" button POST this route, so a
    // paused client is skipped on every path before any event is built.
    // sent: 0 keeps the admin UI's "Last sent" untouched.
    if (assignment.capi_enabled === false) {
      return NextResponse.json({ sent: 0, capi_disabled: true, message: "CAPI is turned off for this client - no events sent" });
    }

    const { data: metaConn } = await db
      .from("meta_agency_tokens")
      .select("access_token")
      .limit(1)
      .maybeSingle();

    if (!metaConn) return NextResponse.json({ error: "No Meta agency token found - connect Meta Ads in Settings" }, { status: 404 });
    const accessToken = await decryptToken(metaConn.access_token);

    const includedPropertyIds = await resolvePropertyIds(db, id);

    // Fetch ALL unsent bookings (paginate to bypass Supabase 1000-row cap)
    type BookingRow = { id: string; external_id: string; check_in: string | null; total_revenue: number | null; guests: number | null; platform: string | null; raw_data: Record<string, unknown> | null; property: { name?: string } | null };
    const allBookings: BookingRow[] = [];
    let offset = 0;
    while (true) {
      let pageQuery = db
        .from("pms_bookings")
        .select("id, external_id, check_in, total_revenue, guests, platform, raw_data, property:pms_properties(name)")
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
    // Authoritative direct-booking check on top of the DB pre-filter - the
    // exact-match filter misses per-PMS case/spelling variants of OTA labels,
    // and OTA bookings must never be sent to Meta as purchase events.
    const bookings = allBookings.filter((b) => isDirectPlatform(b.platform));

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

    // ── CLICK IDENTIFIERS ────────────────────────────────────────────────
    // The only DETERMINISTIC link between an ad click and a booking. Everything
    // above matches on hashed identity, which is Meta deciding two people are
    // probably the same; fbc says so outright. Captured browser-side on the
    // client's website and posted to /api/v1/public/attribution, held in
    // meta_click_ids until a booking with the same email or phone arrives.
    //
    // Absent by design until a site is instrumented: this loads nothing, finds
    // nothing, and every event is exactly as good as it was before.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data: clickRows } = await (db.from("meta_click_ids" as any) as any)
      .select("email, phone, fbc, fbp, captured_at")
      .eq("tenant_id", id)
      .gte("captured_at", new Date(Date.now() - CLICK_WINDOW_DAYS * 86_400_000).toISOString());

    type ClickRow = { email: string | null; phone: string | null; fbc: string | null; fbp: string | null; captured_at: string };
    const clickByEmail = new Map<string, ClickRow>();
    const clickByPhone = new Map<string, ClickRow>();
    for (const c of (clickRows ?? []) as ClickRow[]) {
      // Guard again on read: a row that has aged out between the query and now,
      // or that carries a broken timestamp, must not be attached.
      if (!isClickStillAttributable(c.captured_at)) continue;
      if (c.email) clickByEmail.set(c.email.trim().toLowerCase(), c);
      if (c.phone) clickByPhone.set(String(c.phone).replace(/\D/g, ""), c);
    }

    if (!bookings?.length) {
      return NextResponse.json({ sent: 0, message: "No new bookings to attribute" });
    }

    const now = Math.floor(Date.now() / 1000);
    const SEVEN_DAYS = 7 * 24 * 60 * 60;

    // Separate bookings into sendable (event within Meta's 7-day window) and stale.
    // Stale bookings (reservation made more than 7 days ago with no usable timestamp)
    // cannot be attributed - sending them with a fake timestamp poisons Meta's data.
    const sendable: typeof bookings = [];
    const stale: typeof bookings = [];

    for (const b of bookings) {
      const raw = (b.raw_data ?? {}) as Record<string, unknown>;
      const { reservationTs } = extractGuestData(raw);
      const checkInTs = b.check_in ? Math.floor(new Date(b.check_in).getTime() / 1000) : null;

      if (reservationTs && reservationTs >= now - SEVEN_DAYS) {
        sendable.push(b); // booking created within the last 7 days - attributable
      } else if (!reservationTs && checkInTs && checkInTs >= now - SEVEN_DAYS) {
        sendable.push(b); // no creation date but check-in is recent - use check-in
      } else if (!reservationTs && (!checkInTs || checkInTs >= now)) {
        sendable.push(b); // no dates at all or future check-in - use now, still valid
      } else {
        stale.push(b);    // older than 7 days, no valid attribution window
      }
    }

    // Clear stale bookings (without sending) so they don't clog the queue
    if (stale.length > 0) {
      await stampBookings(db, stale.map(b => b.id), { capi_sent_at: new Date().toISOString(), capi_status: "skipped_stale" });
    }

    if (!sendable.length) {
      return NextResponse.json({ sent: 0, skipped: stale.length, message: `No attributable bookings - ${stale.length} older than 7 days were cleared from the queue` });
    }

    const events = sendable.map((b) => {
      const raw = (b.raw_data ?? {}) as Record<string, unknown>;
      const { email, phone, name, firstName, lastName, guestId, reservationTs } = extractGuestData(raw);
      const propertyName = (b.property as { name?: string } | null)?.name ?? "";

      // 1. Try phone match (most reliable)
      const phoneMatch = phone ? phoneMap.get(phone) : null;
      // 2. Fallback: name match (covers guests who used a different phone number)
      const guestNameNorm = name ? name.toLowerCase().replace(/\s+/g, " ") : "";
      const nameMatch = (!phoneMatch && guestNameNorm) ? nameMap.get(guestNameNorm) : null;
      const ghlMatch = phoneMatch ?? nameMatch ?? null;

      const enrichedEmail = email || ghlMatch?.email || null;
      const enrichedPhone = phone || nameMatch?.phone || null;

      // Build user_data - send every signal we have; Meta tries each
      // independently and scores the event on how many of them it can match.
      //
      // fn/ln go through normalizeName, NOT the plain sha256 used for email:
      // Meta strips punctuation from names before hashing on its side, so an
      // apostrophe or hyphen left in here is a match that silently never lands.
      //
      // external_id is the guest's stable PMS id. It is a match key in its own
      // right AND the thing that lets Meta see two stays by one guest as one
      // customer, which a per-booking id could never do.
      const userData: Record<string, unknown> = {};
      if (enrichedEmail) userData.em = [sha256(enrichedEmail)];
      if (enrichedPhone) userData.ph = [sha256(normalizePhoneForMeta(enrichedPhone))];
      const fnNorm = firstName ? normalizeName(firstName) : "";
      const lnNorm = lastName ? normalizeName(lastName) : "";
      if (fnNorm) userData.fn = [sha256(fnNorm)];
      if (lnNorm) userData.ln = [sha256(lnNorm)];
      if (guestId) userData.external_id = [sha256(guestId)];

      // fbc/fbp are the one part of user_data Meta does NOT want hashed - they
      // are its own identifiers, and hashing them makes them unmatchable.
      // Looked up by email first, the identifier a web form is likeliest to
      // have captured accurately.
      const click =
        (enrichedEmail ? clickByEmail.get(enrichedEmail.trim().toLowerCase()) : undefined) ??
        (enrichedPhone ? clickByPhone.get(enrichedPhone.replace(/\D/g, "")) : undefined);
      if (click?.fbc) userData.fbc = click.fbc;
      if (click?.fbp) userData.fbp = click.fbp;

      // event_time: reservation creation > recent check-in > now. Meta rejects
      // future timestamps, so always cap at now (covers PMS clock skew).
      const checkInTs = b.check_in ? Math.floor(new Date(b.check_in).getTime() / 1000) : null;
      const eventTime = Math.min(reservationTs ?? (checkInTs && checkInTs < now ? checkInTs : now), now);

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
        _booking_id: b.id, // internal - stripped before sending to Meta
      };
    });

    // Meta requires a strong customer identifier (email or phone) per event.
    // A lone hashed first name counts as "no customer information parameters,
    // or ... too broad" (error_subcode 2804050) and rejects the WHOLE batch -
    // fn is only useful as a tiebreaker alongside em/ph. Send only events with
    // em or ph; stamp the rest as skipped so they don't clog the queue forever.
    const hasStrongSignal = (e: (typeof events)[number]) =>
      e.user_data !== undefined && ("em" in e.user_data || "ph" in e.user_data);
    const eventsToSend = events.filter(hasStrongSignal);
    const noSignalBookingIds = events.filter((e) => !hasStrongSignal(e)).map((e) => e._booking_id as string);

    if (noSignalBookingIds.length > 0) {
      await stampBookings(db, noSignalBookingIds, { capi_sent_at: new Date().toISOString(), capi_status: "skipped_no_signal" });
    }

    // Strip internal _booking_id before sending to Meta
    const metaEvents = eventsToSend.map(({ _booking_id: _drop, ...e }) => e);

    // Send to Meta in batches of 1000 (API limit per request)
    const capiUrl = `https://graph.facebook.com/${GRAPH_VERSION}/${assignment.pixel_id}/events`;
    let totalReceived = 0;
    let totalDropped = 0; // accepted with HTTP 200 but NOT counted by Meta (silent drops)
    const BATCH = 1000;
    // One timestamp for the whole run: capi-pixels recovers the per-run sent
    // count by exact-matching booking stamps against capi_last_sent_at.
    const sentAt = new Date().toISOString();

    for (let i = 0; i < metaEvents.length; i += BATCH) {
      const batch = metaEvents.slice(i, i + BATCH);
      const batchNo = Math.floor(i / BATCH) + 1;
      const capiRes = await fetch(capiUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ data: batch, access_token: accessToken }),
        signal: AbortSignal.timeout(20000),
      });
      const capiBody = await capiRes.json();
      if (!capiRes.ok) {
        // Hard failure: leave this batch unsent (capi_sent_at stays null -> retried
        // next run). Log + page so it is never a silent failure.
        const detail = JSON.stringify(capiBody).slice(0, 500);
        console.error(`[meta-capi/sync] tenant=${id} batch ${batchNo} HTTP ${capiRes.status}: ${detail}`);
        await alertCapiFailure(`Meta CAPI send FAILED - pixel ${assignment.pixel_id}, tenant ${id}, batch ${batchNo}, HTTP ${capiRes.status}: ${detail}`);
        return NextResponse.json({ error: `Meta CAPI error on batch ${batchNo}: ${detail} - earlier batches were delivered and stamped; retrying sends only the remainder`, sent: i, events_received: totalReceived }, { status: 502 });
      }
      // Meta returns HTTP 200 even when it silently drops events (bad data / low
      // match quality). events_received is what it actually accepted - compare it.
      const received = capiBody.events_received ?? 0;
      totalReceived += received;
      if (received < batch.length) {
        totalDropped += batch.length - received;
        console.warn(`[meta-capi/sync] tenant=${id} batch ${batchNo}: Meta accepted ${received}/${batch.length}, dropped ${batch.length - received}`, JSON.stringify(capiBody.messages ?? capiBody).slice(0, 400));
      }
      // Stamp each batch as soon as Meta accepts it so a failure on a later
      // batch can't cause delivered bookings to be re-sent on retry
      // (metaEvents[i] maps 1:1 to eventsToSend[i])
      await stampBookings(db, eventsToSend.slice(i, i + BATCH).map((e) => e._booking_id as string), { capi_sent_at: sentAt, capi_status: "sent" });
      await db.from("meta_client_assignments").update({ capi_last_sent_at: sentAt }).eq("tenant_id", id);
    }

    if (totalDropped > 0) {
      await alertCapiFailure(`Meta CAPI dropped ${totalDropped}/${metaEvents.length} events for pixel ${assignment.pixel_id} (tenant ${id}) - HTTP 200 but events_received was short. Check Events Manager / payload.`);
    }

    const withPhone = metaEvents.filter((e) => e.user_data?.ph).length;
    const withEmail = metaEvents.filter((e) => e.user_data?.em).length;
    const withBoth  = metaEvents.filter((e) => e.user_data?.ph && e.user_data?.em).length;

    return NextResponse.json({
      sent: metaEvents.length,
      sent_at: metaEvents.length > 0 ? sentAt : null,
      skipped_stale: stale.length,
      skipped_no_signals: noSignalBookingIds.length,
      events_received: totalReceived,
      events_dropped: totalDropped,
      match_quality: {
        with_phone_and_email: withBoth,
        with_phone_only: withPhone - withBoth,
        with_email_only: withEmail - withBoth,
        no_contact: noSignalBookingIds.length,
        ghl_contacts_loaded: phoneMap.size,
      },
      message: `${metaEvents.length} bookings sent to Meta Pixel ${assignment.pixel_id}${stale.length ? ` - ${stale.length} cleared (>7 days old)` : ""}${noSignalBookingIds.length ? ` - ${noSignalBookingIds.length} cleared (no contact info)` : ""} - ${withBoth} with email+phone (best match), ${withPhone - withBoth} phone only`,
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("[meta-capi/sync]", msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
