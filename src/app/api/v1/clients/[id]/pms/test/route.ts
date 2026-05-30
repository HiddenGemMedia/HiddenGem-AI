import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase/service";
import { createPMSAdapter } from "@/lib/pms/factory";
import { decryptCredentials } from "@/lib/crypto/credentials";
import type { PMSProvider } from "@/lib/pms/adapter";

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (req.headers.get("X-Dashboard-Session") !== "1") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { id } = await params;
  const db = getServiceClient();

  const { data: conn } = await db
    .from("pms_connections")
    .select("id, provider, credentials, last_sync_at")
    .eq("tenant_id", id)
    .eq("is_active", true)
    .maybeSingle();

  if (!conn) return NextResponse.json({ error: "No PMS connection" });

  try {
    const credentials = await decryptCredentials(conn.credentials);
    const adapter = createPMSAdapter(conn.provider as PMSProvider, credentials);

    // Test auth
    const authResult = await adapter.testConnection();

    // Try fetching first page of bookings directly to see raw response
    let bookingsRaw: unknown = null;
    let bookingsError: string | null = null;
    let bookingCount = 0;
    try {
      const bookings = await adapter.fetchBookings();
      bookingCount = bookings.length;
      bookingsRaw = bookings.slice(0, 2); // sample
    } catch (e) {
      bookingsError = e instanceof Error ? e.message : String(e);
    }

    // Count properties in DB
    const { count: propCount } = await db
      .from("pms_properties")
      .select("id", { count: "exact", head: true })
      .eq("tenant_id", id);

    const { count: bkCount } = await db
      .from("pms_bookings")
      .select("id", { count: "exact", head: true })
      .eq("tenant_id", id);

    return NextResponse.json({
      provider: conn.provider,
      last_sync_at: conn.last_sync_at,
      auth: authResult,
      bookings_from_api: bookingCount,
      bookings_in_db: bkCount,
      properties_in_db: propCount,
      bookings_sample: bookingsRaw,
      bookings_error: bookingsError,
    });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) });
  }
}
