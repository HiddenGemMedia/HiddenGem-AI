import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase/service";
import { decryptToken } from "@/lib/crypto/credentials";
import { ghlFetch } from "@/lib/ghl/read-only";

const GHL_BASE = "https://services.leadconnectorhq.com";
const GHL_VERSION = "2021-07-28";
// Netlify regular functions time out at 10s - leave 3s buffer for DB writes
const PAGE_TIMEOUT_MS = 5000;
const DEADLINE_MS = 7000;

function isDashboard(req: NextRequest) {
  return req.headers.get("X-Dashboard-Session") === "1";
}

async function ghlGet(path: string, token: string): Promise<Record<string, unknown>> {
  const url = path.startsWith("http") ? path : `${GHL_BASE}${path}`;
  const res = await ghlFetch(url, {
    headers: { Authorization: `Bearer ${token}`, Version: GHL_VERSION },
    signal: AbortSignal.timeout(PAGE_TIMEOUT_MS),
  });

  const text = await res.text().catch(() => "");
  if (!res.ok) {
    throw new Error(`GHL API ${res.status}: ${text.slice(0, 200)}`);
  }
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`GHL returned non-JSON (${res.status}): ${text.slice(0, 100)}`);
  }
}

function safeNextUrl(meta: Record<string, unknown>): string | null {
  const raw = meta.nextPageUrl ?? meta.nextPage ?? null;
  if (!raw || typeof raw !== "string") return null;
  try {
    return raw.startsWith("http") ? raw : null;
  } catch {
    return null;
  }
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!isDashboard(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const { id } = await params;
    const db = getServiceClient();
    const start = Date.now();

    const { data: conn } = await db
      .from("ghl_connections")
      .select("access_token, location_id")
      .eq("tenant_id", id)
      .eq("is_active", true)
      .maybeSingle();

    if (!conn) {
      return NextResponse.json({ error: "No active GHL connection for this client" }, { status: 404 });
    }

    const token = await decryptToken(conn.access_token);
    const locationId = conn.location_id;

    let contactsSynced = 0;
    let nextPath: string | null = `${GHL_BASE}/contacts/?locationId=${locationId}&limit=100`;
    let partial = false;

    while (nextPath) {
      // Stop paging if we're approaching the function deadline
      if (Date.now() - start > DEADLINE_MS) {
        partial = true;
        break;
      }

      const data = await ghlGet(nextPath, token);
      const contacts = Array.isArray(data.contacts)
        ? (data.contacts as Record<string, unknown>[])
        : [];

      if (contacts.length > 0) {
        const rows = contacts
          .filter((c) => c.id)
          .map((c) => ({
            tenant_id: id,
            ghl_contact_id: String(c.id),
            name: [c.firstName, c.lastName].filter(Boolean).join(" ").trim()
              || String(c.name ?? c.email ?? "Unknown"),
            email: c.email ? String(c.email) : null,
            phone: c.phone ? String(c.phone) : null,
            // Full tag list (not just the first 3) - lead-source counting
            // (e.g. "instagram lead") matches on these.
            role: Array.isArray(c.tags) && (c.tags as string[]).length > 0
              ? (c.tags as string[]).join(", ")
              : (c.type ? String(c.type) : null),
            // GHL's real lead-creation time, so time-windowed lead counts are
            // exact even for the initial bulk import (falls back to now()).
            ...(c.dateAdded ? { created_at: String(c.dateAdded) } : {}),
            updated_at: new Date().toISOString(),
          }));

        for (let i = 0; i < rows.length; i += 100) {
          const { error } = await db.from("client_contacts").upsert(
            rows.slice(i, i + 100),
            { onConflict: "ghl_contact_id" }
          );
          if (error) throw new Error(`DB upsert failed: ${error.message}`);
        }
        contactsSynced += contacts.length;
      }

      const meta = (data.meta ?? {}) as Record<string, unknown>;
      nextPath = safeNextUrl(meta);
    }

    await db.from("ghl_connections")
      .update({ last_checked_at: new Date().toISOString(), last_error: null })
      .eq("tenant_id", id);

    return NextResponse.json({
      synced: { contacts: contactsSynced },
      partial,
      message: partial
        ? `Synced ${contactsSynced} contacts. Run sync again to get remaining contacts.`
        : `Synced ${contactsSynced} contacts.`,
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("[ghl/sync]", msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
