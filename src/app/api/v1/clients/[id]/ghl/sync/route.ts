import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase/service";
import { decryptToken } from "@/lib/crypto/credentials";

const GHL_BASE = "https://services.leadconnectorhq.com";
const GHL_VERSION = "2021-07-28";

function isDashboard(req: NextRequest) {
  return req.headers.get("X-Dashboard-Session") === "1";
}

async function ghlGet(path: string, token: string) {
  const res = await fetch(`${GHL_BASE}${path}`, {
    headers: { Authorization: `Bearer ${token}`, Version: GHL_VERSION },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`GHL API ${res.status}: ${text.slice(0, 200)}`);
  }
  return res.json();
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!isDashboard(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const db = getServiceClient();

  // Get GHL connection
  const { data: conn } = await db
    .from("ghl_connections")
    .select("access_token, location_id")
    .eq("tenant_id", id)
    .eq("is_active", true)
    .maybeSingle();

  if (!conn) return NextResponse.json({ error: "No active GHL connection for this client" }, { status: 404 });

  const token = await decryptToken(conn.access_token);
  const locationId = conn.location_id;

  // ── Sync contacts ─────────────────────────────────────────────────────────
  let contactsSynced = 0;
  let nextPageUrl: string | null = `/contacts/?locationId=${locationId}&limit=100`;

  while (nextPageUrl) {
    const data = await ghlGet(nextPageUrl, token);
    const contacts: Record<string, unknown>[] = data.contacts ?? [];

    if (contacts.length > 0) {
      const rows = contacts.map((c) => ({
        tenant_id: id,
        ghl_contact_id: String(c.id ?? ""),
        name: [c.firstName, c.lastName].filter(Boolean).join(" ") || String(c.name ?? c.email ?? "Unknown"),
        email: String(c.email ?? "") || null,
        phone: String(c.phone ?? "") || null,
        role: Array.isArray(c.tags) && c.tags.length > 0
          ? (c.tags as string[]).join(", ")
          : (String(c.type ?? c.contactType ?? "") || null),
        updated_at: new Date().toISOString(),
      }));

      // Upsert by (tenant_id, ghl_contact_id) — partial index handles uniqueness
      for (let i = 0; i < rows.length; i += 100) {
        const { error } = await db.from("client_contacts").upsert(
          rows.slice(i, i + 100),
          { onConflict: "ghl_contact_id" }
        );
        if (error) throw new Error(`DB upsert failed: ${error.message}`);
      }
      contactsSynced += contacts.length;
    }

    // GHL pagination: check meta.nextPageUrl
    const meta = data.meta ?? {};
    nextPageUrl = meta.nextPageUrl
      ? new URL(meta.nextPageUrl).pathname + new URL(meta.nextPageUrl).search
      : null;
  }

  // Update last_checked_at on the connection to reflect sync time
  await db.from("ghl_connections")
    .update({ last_checked_at: new Date().toISOString(), last_error: null })
    .eq("tenant_id", id);

  return NextResponse.json({ synced: { contacts: contactsSynced } });
}
