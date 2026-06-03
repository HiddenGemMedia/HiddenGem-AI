import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase/service";

function isAdmin(req: NextRequest) {
  const secret = process.env.ADMIN_SECRET ?? process.env.CRON_SECRET;
  return secret && req.headers.get("X-Admin-Secret") === secret;
}

async function sha256hex(text: string): Promise<string> {
  const buffer = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buffer)).map(b => b.toString(16).padStart(2, "0")).join("");
}

function generateRawKey(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return `hgm_${Array.from(bytes).map(b => b.toString(16).padStart(2, "0")).join("")}`;
}

// POST /api/v1/admin/keys/[keyId]/rotate
// Creates a new key with the same settings, deletes the old one, returns the new raw key.
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ keyId: string }> }
) {
  if (!isAdmin(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { keyId } = await params;
  const db = getServiceClient();

  // Fetch the existing key settings
  const { data: existing, error } = await db
    .from("api_keys")
    .select("name, tenant_id, scopes, rate_limit")
    .eq("id", keyId)
    .single();

  if (error || !existing) return NextResponse.json({ error: "Key not found" }, { status: 404 });

  // Generate new key
  const rawKey = generateRawKey();
  const keyHash = await sha256hex(rawKey);
  const keyPrefix = rawKey.slice(0, 16);

  const { data: newKey, error: createErr } = await db
    .from("api_keys")
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    .insert({
      tenant_id: existing.tenant_id,
      name: existing.name,
      key_hash: keyHash,
      key_prefix: keyPrefix,
      scopes: existing.scopes,
      rate_limit: existing.rate_limit,
      is_active: true,
      expires_at: null, // keys never expire — only invalidated by rotation or deletion
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any)
    .select("id, name, key_prefix, tenant_id, scopes, rate_limit, is_active, created_at")
    .single();

  if (createErr) return NextResponse.json({ error: createErr.message }, { status: 500 });

  // Delete the old key
  await db.from("api_keys").delete().eq("id", keyId);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return NextResponse.json({ key: { ...(newKey as any), requests_count: 0, raw_key: rawKey } }, { status: 201 });
}
