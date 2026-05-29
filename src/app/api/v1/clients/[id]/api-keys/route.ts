import { NextRequest } from "next/server";
import { getServiceClient } from "@/lib/supabase/service";
import { ok, error } from "@/lib/api/response";

function isDashboard(req: NextRequest) {
  return req.headers.get("X-Dashboard-Session") === "1";
}

async function sha256hex(text: string): Promise<string> {
  const buffer = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buffer)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Generate a cryptographically random API key: hgm_ + 32 hex chars
function generateRawKey(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
  return `hgm_${hex}`;
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!isDashboard(req)) return error("UNAUTHORIZED", "Dashboard session required");
  const { id } = await params;
  const db = getServiceClient();
  const { data, error: dbErr } = await db
    .from("api_keys")
    .select("id, name, key_prefix, scopes, rate_limit, is_active, last_used_at, created_at, expires_at")
    .eq("tenant_id", id)
    .order("created_at", { ascending: false });
  if (dbErr) return error("INTERNAL_ERROR", dbErr.message);
  return ok({ keys: data ?? [] });
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!isDashboard(req)) return error("UNAUTHORIZED", "Dashboard session required");
  const { id } = await params;

  let body: { name: string; scopes?: string[]; rate_limit?: number };
  try { body = await req.json(); } catch { return error("BAD_REQUEST", "Invalid JSON"); }
  if (!body.name?.trim()) return error("BAD_REQUEST", "Key name is required");

  const rawKey = generateRawKey();
  const keyHash = await sha256hex(rawKey);
  const keyPrefix = rawKey.slice(0, 16); // e.g. hgm_a1b2c3d4e5f6

  const db = getServiceClient();
  const { data, error: dbErr } = await db
    .from("api_keys")
    .insert({
      tenant_id: id,
      name: body.name.trim(),
      key_hash: keyHash,
      key_prefix: keyPrefix,
      scopes: body.scopes ?? ["chat", "read"],
      rate_limit: body.rate_limit ?? 60,
      is_active: true,
    })
    .select("id, name, key_prefix, scopes, rate_limit, is_active, created_at")
    .single();

  if (dbErr) return error("INTERNAL_ERROR", dbErr.message);

  // Return the raw key ONCE — it is never stored and cannot be retrieved again
  return new Response(JSON.stringify({ key: { ...data, raw_key: rawKey } }), { status: 201, headers: { "Content-Type": "application/json" } });
}
