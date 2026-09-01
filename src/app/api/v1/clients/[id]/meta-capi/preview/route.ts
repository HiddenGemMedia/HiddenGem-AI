import { DIRECT_BOOKING_OR_FILTER, isDirectPlatform } from "@/lib/meta/direct-booking-platforms";
import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase/service";
import { resolvePropertyIds } from "@/lib/pms/property-filter";
// Same extraction as the sync route - the preview must always match what
// actually gets sent (a diverging local copy previously hid Hostfully data).
import { extractGuestData } from "@/lib/meta/guest-data";

export const runtime = "nodejs";
export const maxDuration = 30;

function isDashboard(req: NextRequest) {
  return req.headers.get("X-Dashboard-Session") === "1";
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!isDashboard(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const { id } = await params;
    const db = getServiceClient();

    const { data: assignment } = await db
      .from("meta_client_assignments")
      .select("pixel_id, capi_last_sent_at")
      .eq("tenant_id", id)
      .eq("is_active", true)
      .maybeSingle();

    if (!assignment?.pixel_id) {
      return NextResponse.json({ error: "No Pixel ID configured" }, { status: 400 });
    }

    const includedPropertyIds = await resolvePropertyIds(db, id);
    type BookingPreviewRow = { id: string; external_id: string; check_in: string | null; check_out: string | null; total_revenue: number | null; guests: number | null; status: string | null; platform: string | null; raw_data: Record<string, unknown> | null; property: { name?: string } | null };

    // Fetch first page of bookings + GHL contacts in parallel for speed
    const baseQuery = () => {
      let q = db
        .from("pms_bookings")
        .select("id, external_id, check_in, check_out, total_revenue, guests, status, platform, raw_data, property:pms_properties(name)")
        .eq("tenant_id", id)
        .in("status", ["confirmed", "checked_in", "checked_out"])
        .is("capi_sent_at", null)
        .not("total_revenue", "is", null)
        .gt("total_revenue", 0)
        .or(DIRECT_BOOKING_OR_FILTER)
        .order("check_in", { ascending: false });
      if (includedPropertyIds) q = q.in("property_id", includedPropertyIds);
      return q;
    };

    const [firstPageResult, ghlResult, totalCountResult] = await Promise.all([
      baseQuery().range(0, 999),
      db.from("client_contacts").select("phone, email, name").eq("tenant_id", id).not("ghl_contact_id", "is", null),
      (() => {
        let q = db.from("pms_bookings").select("id", { count: "exact", head: true })
          .eq("tenant_id", id)
          .in("status", ["confirmed", "checked_in", "checked_out"])
          .is("capi_sent_at", null)
          .not("total_revenue", "is", null)
          .gt("total_revenue", 0)
          .or(DIRECT_BOOKING_OR_FILTER);
        if (includedPropertyIds) q = q.in("property_id", includedPropertyIds);
        return q;
      })(),
    ]);

    // Fetch remaining pages (if total > 1000) - now with GHL contacts already loaded
    const totalPending = totalCountResult.count ?? 0;
    const allBookings: BookingPreviewRow[] = [...(firstPageResult.data ?? []) as unknown as BookingPreviewRow[]];
    if (totalPending > 1000) {
      const remainingPages = Math.ceil((totalPending - 1000) / 1000);
      await Promise.all(
        Array.from({ length: remainingPages }, (_, i) =>
          baseQuery().range(1000 + i * 1000, 1999 + i * 1000).then(({ data }) => {
            if (data) allBookings.push(...(data as unknown as BookingPreviewRow[]));
          })
        )
      );
    }
    // Authoritative direct-booking check on top of the DB pre-filter - keeps
    // the preview consistent with what the send route will actually send.
    const bookings = allBookings.filter((b) => isDirectPlatform(b.platform));
    const { data: ghlContacts } = ghlResult;

    const phoneMap = new Map<string, { email: string | null; name: string | null }>();
    const nameMap  = new Map<string, { email: string | null; phone: string | null }>();
    for (const c of ghlContacts ?? []) {
      const p = c.phone ? String(c.phone).replace(/\D/g, "") : "";
      const n = c.name  ? String(c.name).trim().toLowerCase().replace(/\s+/g, " ") : "";
      if (p) phoneMap.set(p, { email: c.email, name: c.name });
      if (n) nameMap.set(n, { email: c.email, phone: p });
    }

    const now = Math.floor(Date.now() / 1000);
    const SEVEN_DAYS = 7 * 24 * 60 * 60;

    const preview = (bookings ?? []).map((b) => {
      const raw = (b.raw_data ?? {}) as Record<string, unknown>;
      const { email, phone, name, firstName, lastName, guestId, reservationTs } = extractGuestData(raw);
      const propertyName = (b.property as { name?: string } | null)?.name ?? "";

      const phoneMatch = phone ? phoneMap.get(phone) : null;
      const guestNameNorm = name ? name.toLowerCase().replace(/\s+/g, " ") : "";
      const nameMatch = (!phoneMatch && guestNameNorm) ? nameMap.get(guestNameNorm) : null;
      const ghlMatch = phoneMatch ?? nameMatch ?? null;

      const enrichedEmail = email || ghlMatch?.email || null;
      const enrichedPhone = phone || nameMatch?.phone || null;
      const matchedVia = phoneMatch ? "phone" : nameMatch ? "name" : null;

      const checkInTs = b.check_in ? Math.floor(new Date(b.check_in).getTime() / 1000) : null;
      const eventTime = reservationTs ?? (checkInTs && checkInTs < now ? checkInTs : now);

      // Stale = outside Meta's 7-day attribution window; will be cleared without sending
      const isStale =
        (reservationTs !== null && reservationTs < now - SEVEN_DAYS) ||
        (reservationTs === null && checkInTs !== null && checkInTs < now - SEVEN_DAYS && checkInTs < now);

      // Mirrors the sync's user_data exactly - this route exists so the
      // preview cannot drift from what is actually sent.
      const signals: string[] = [];
      if (enrichedEmail) signals.push("email");
      if (enrichedPhone) signals.push("phone");
      if (firstName)     signals.push("first_name");
      if (lastName)      signals.push("last_name");
      if (guestId)       signals.push("customer_id");

      // Mirrors the sync route: Meta rejects events without a strong
      // identifier (email or phone) - a lone first name is "too broad".
      const hasStrongSignal = !!enrichedEmail || !!enrichedPhone;

      return {
        booking_id:    b.external_id,
        property:      propertyName,
        check_in:      b.check_in,
        check_out:     b.check_out,
        revenue:       b.total_revenue,
        status:        b.status,
        event_time:    new Date(eventTime * 1000).toISOString(),
        will_send:     !isStale && hasStrongSignal,
        skip_reason:   isStale ? "outside_7_day_window" : !hasStrongSignal ? "no_email_or_phone" : null,
        guest: {
          name:          name ?? "Unknown",
          email_found:   !!enrichedEmail,
          phone_found:   !!enrichedPhone,
          ghl_match:     matchedVia,
          email_preview: enrichedEmail ? `${enrichedEmail.slice(0, 3)}***@${enrichedEmail.split("@")[1]}` : null,
          phone_preview: enrichedPhone ? `***${enrichedPhone.slice(-4)}` : null,
        },
        signals_to_send: signals,
        match_quality: signals.includes("email") && signals.includes("phone")
          ? "high" : signals.length > 0 ? "medium" : "none",
      };
    });

    const sendable = preview.filter(p => p.will_send);
    const stale    = preview.filter(p => !p.will_send);

    return NextResponse.json({
      pixel_id: assignment.pixel_id,
      last_sent: assignment.capi_last_sent_at,
      pending_count: preview.length,
      sendable_count: sendable.length,
      stale_count: stale.length,
      match_summary: {
        high:   sendable.filter(p => p.match_quality === "high").length,
        medium: sendable.filter(p => p.match_quality === "medium").length,
        none:   sendable.filter(p => p.match_quality === "none").length,
      },
      events: preview,
    });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
