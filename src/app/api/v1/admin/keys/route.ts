import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase/service";

function isAdmin(req: NextRequest) {
  const secret = process.env.ADMIN_SECRET ?? process.env.CRON_SECRET;
  return secret && req.headers.get("X-Admin-Secret") === secret;
}

async function sha256hex(text: string): Promise<string> {
  const buffer = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buffer)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function generateRawKey(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
  return `hgm_${hex}`;
}

export async function GET(req: NextRequest) {
  if (!isAdmin(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const db = getServiceClient();
  const since30d = new Date(Date.now() - 30 * 86400000).toISOString();

  // Fetch all keys + tenant names
  const { data: keys } = await db
    .from("api_keys")
    .select("id, name, key_prefix, tenant_id, scopes, rate_limit, is_active, last_used_at, created_at, requests_count, tenants(name)")
    .order("created_at", { ascending: false });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const enriched = ((keys ?? []) as any[]).map((k: any) => ({
    ...k,
    tenant_name: (k.tenants as { name: string } | null)?.name ?? "Unknown",
    requests_count: k.requests_count ?? 0,
  }));

  return NextResponse.json({ keys: enriched });
}

export async function POST(req: NextRequest) {
  if (!isAdmin(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { name, tenant_id, scopes, rate_limit } = await req.json();
  if (!name?.trim() || !tenant_id) return NextResponse.json({ error: "name and tenant_id required" }, { status: 400 });

  const rawKey = generateRawKey();
  const keyHash = await sha256hex(rawKey);
  const keyPrefix = rawKey.slice(0, 16);

  const db = getServiceClient();
  const { data, error } = await db
    .from("api_keys")
    .insert({ tenant_id, name: name.trim(), key_hash: keyHash, key_prefix: keyPrefix, scopes: scopes ?? ["chat", "read"], rate_limit: rate_limit ?? 60, is_active: true, expires_at: null })
    .select("id, name, key_prefix, tenant_id, scopes, rate_limit, is_active, created_at")
    .single();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ key: { ...data, raw_key: rawKey } }, { status: 201 });
}
