import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase/service";
import { decryptToken } from "@/lib/crypto/credentials";
import { createHash } from "crypto";

const GRAPH_VERSION = "v19.0";

function isDashboard(req: NextRequest) {
  return req.headers.get("X-Dashboard-Session") === "1";
}

function sha256(value: string): string {
  return createHash("sha256").update(value.trim().toLowerCase()).digest("hex");
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!isDashboard(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const { id } = await params;
    const db = getServiceClient();

    // Get pixel ID + ad account assignment
    const { data: assignment } = await db
      .from("meta_client_assignments")
      .select("pixel_id, capi_last_sent_at, ad_account_id")
      .eq("tenant_id", id)
      .eq("is_active", true)
      .maybeSingle();

    if (!assignment) return NextResponse.json({ error: "No active Meta Ads connection" }, { status: 404 });
    if (!assignment.pixel_id) return NextResponse.json({ error: "No Pixel ID configured — add it in Settings → Meta Ads" }, { status: 400 });

    // Get Meta access token from meta_connections (agency-level)
    const { data: metaConn } = await db
      .from("meta_connections")
      .select("access_token")
      .eq("is_active", true)
      .limit(1)
      .maybeSingle();

    if (!metaConn) return NextResponse.json({ error: "No Meta connection found" }, { status: 404 });
    const accessToken = await decryptToken(metaConn.access_token);

    // Get confirmed bookings not yet sent to CAPI
    const { data: bookings } = await db
      .from("pms_bookings")
      .select("id, external_id, check_in, check_out, total_revenue, guests, raw_data, property:pms_properties(name)")
      .eq("tenant_id", id)
      .in("status", ["confirmed", "checked_in", "checked_out"])
      .is("capi_sent_at", null)
      .not("total_revenue", "is", null)
      .gt("total_revenue", 0)
      .order("check_in", { ascending: false })
      .limit(100); // send in batches of 100 (Meta CAPI max per request)

    if (!bookings?.length) {
      return NextResponse.json({ sent: 0, message: "No new bookings to send" });
    }

    const now = Math.floor(Date.now() / 1000);

    // Build CAPI events
    const events = bookings.map((b) => {
      const raw = (b.raw_data ?? {}) as Record<string, unknown>;
      const guestEmail = String(raw.guestEmail ?? raw.guest_email ?? raw.email ?? "");
      const guestPhone = String(raw.guestPhone ?? raw.guest_phone ?? raw.phone ?? "");
      const checkInTs = b.check_in ? Math.floor(new Date(b.check_in).getTime() / 1000) : now;
      const propertyName = (b.property as { name?: string } | null)?.name ?? "";

      const userData: Record<string, unknown> = {};
      if (guestEmail) userData.em = [sha256(guestEmail)];
      if (guestPhone) userData.ph = [sha256(guestPhone.replace(/\D/g, ""))];

      return {
        event_name: "Purchase",
        event_time: checkInTs,
        action_source: "website",
        event_id: `booking_${b.external_id}`, // deduplication key
        custom_data: {
          value: Math.round((b.total_revenue ?? 0) * 100) / 100,
          currency: "USD",
          content_name: propertyName,
          content_type: "hotel",
          num_items: b.guests ?? 1,
        },
        ...(Object.keys(userData).length > 0 ? { user_data: userData } : {}),
      };
    });

    // Send to Meta CAPI
    const capiUrl = `https://graph.facebook.com/${GRAPH_VERSION}/${assignment.pixel_id}/events`;
    const capiRes = await fetch(capiUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        data: events,
        access_token: accessToken,
      }),
      signal: AbortSignal.timeout(15000),
    });

    const capiBody = await capiRes.json();
    if (!capiRes.ok) {
      return NextResponse.json({ error: `Meta CAPI error: ${JSON.stringify(capiBody)}` }, { status: 502 });
    }

    // Mark bookings as sent
    const sentAt = new Date().toISOString();
    await db.from("pms_bookings")
      .update({ capi_sent_at: sentAt })
      .in("id", bookings.map((b) => b.id));

    // Update last sent timestamp on assignment
    await db.from("meta_client_assignments")
      .update({ capi_last_sent_at: sentAt })
      .eq("tenant_id", id);

    return NextResponse.json({
      sent: events.length,
      events_received: capiBody.events_received,
      fbtrace_id: capiBody.fbtrace_id,
      message: `${events.length} booking events sent to Meta Pixel ${assignment.pixel_id}`,
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("[meta-capi/sync]", msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
