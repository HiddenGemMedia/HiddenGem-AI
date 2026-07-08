import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase/service";
import { isSuperPlus } from "@/lib/roles";

// Admin surface for the "GHL Reservations" tab: lists clients with a GoHighLevel
// connection + their reservation-push status, and toggles the per-client opt-in.
// The actual push runs in /api/v1/clients/[id]/ghl/push-reservations.

export const runtime = "nodejs";

type ConnRow = {
  tenant_id: string;
  location_id: string;
  is_active: boolean;
  push_reservations_enabled: boolean;
  last_push_at: string | null;
  last_push_error: string | null;
  tenant: { name?: string } | null;
};

export async function GET(req: NextRequest) {
  if (!(await isSuperPlus(req))) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const db = getServiceClient();

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (db as any)
    .from("ghl_connections")
    .select("tenant_id, location_id, is_active, push_reservations_enabled, last_push_at, last_push_error, tenant:tenants(name)");
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  // Only clients that ALSO have an active PMS connection can be listed — with no
  // PMS there are no reservations to push, so a GHL-only client is just noise.
  const { data: pmsRows } = await db
    .from("pms_connections")
    .select("tenant_id")
    .eq("is_active", true);
  const pmsConnected = new Set((pmsRows ?? []).map((r) => r.tenant_id));

  const conns = ((data ?? []) as ConnRow[]).filter((c) => pmsConnected.has(c.tenant_id));
  // Per-tenant count of bookings already pushed (small set of GHL+PMS tenants).
  const clients = await Promise.all(
    conns.map(async (c) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { count } = await (db as any)
        .from("pms_bookings")
        .select("id", { count: "exact", head: true })
        .eq("tenant_id", c.tenant_id)
        .eq("ghl_push_status", "sent");
      return {
        tenant_id: c.tenant_id,
        name: c.tenant?.name ?? "(unknown)",
        location_id: c.location_id,
        is_active: c.is_active,
        enabled: c.push_reservations_enabled,
        last_push_at: c.last_push_at,
        last_push_error: c.last_push_error,
        pushed_count: count ?? 0,
      };
    })
  );
  clients.sort((a, b) => a.name.localeCompare(b.name));
  return NextResponse.json({ clients });
}

export async function PATCH(req: NextRequest) {
  if (!(await isSuperPlus(req))) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  let body: { tenant_id?: string; enabled?: boolean };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  if (!body.tenant_id || typeof body.enabled !== "boolean") {
    return NextResponse.json({ error: "'tenant_id' and boolean 'enabled' are required" }, { status: 400 });
  }

  const db = getServiceClient();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error } = await (db as any)
    .from("ghl_connections")
    .update({ push_reservations_enabled: body.enabled })
    .eq("tenant_id", body.tenant_id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ tenant_id: body.tenant_id, enabled: body.enabled });
}
