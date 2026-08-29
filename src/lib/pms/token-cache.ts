// Cross-process OAuth token cache (pms_token_cache table).
//
// Serverless sync runs are fresh processes, so in-memory token caches die
// between runs. Providers with strict auth quotas (Guesty: 5 token requests
// per DAY, tokens valid 24h) need the token persisted and shared across all
// tenants using the same credentials.
//
// Every operation here is best-effort: a cache failure must never break a
// sync - the caller just falls back to a normal auth request.
// NOTE: no "@/" alias imports here - this module is bundled into Netlify
// functions (pms-sync-bg) whose esbuild step only resolves relative paths.
import { createHash } from "crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
// Relative import only - this module is bundled into Netlify functions.
import { encryptToken, decryptToken } from "../crypto/credentials";
import { NET_TIMEOUT, deadlineFetch } from "@/lib/net/timeout";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let _db: SupabaseClient<any, any, any> | null = null;
function getDb() {
  if (!_db) {
    _db = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!,
      { auth: { persistSession: false }, global: { fetch: deadlineFetch(NET_TIMEOUT.bulk) } }
    );
  }
  return _db;
}

export type CachedToken = { accessToken: string; hostIdx: number; expiresAt: number };

/** Stable cache key from provider + credentials. No secrets are stored - only this hash. */
export function tokenCacheKey(provider: string, ...credentialParts: Array<string | undefined>): string {
  return createHash("sha256")
    .update([provider, ...credentialParts.map((p) => p ?? "")].join("|"))
    .digest("hex");
}

/** Returns a cached token with >60s of life left, or null. */
export async function getCachedToken(cacheKey: string): Promise<CachedToken | null> {
  try {
    const { data } = await getDb()
      .from("pms_token_cache")
      .select("access_token, host_idx, expires_at")
      .eq("cache_key", cacheKey)
      .maybeSingle();
    if (!data) return null;
    const expiresAt = new Date(data.expires_at).getTime();
    if (isNaN(expiresAt) || expiresAt < Date.now() + 60_000) return null;
    return { accessToken: await decryptToken(data.access_token), hostIdx: data.host_idx ?? 0, expiresAt };
  } catch {
    return null;
  }
}

export async function setCachedToken(
  cacheKey: string,
  provider: string,
  accessToken: string,
  hostIdx: number,
  expiresAtMs: number
): Promise<void> {
  try {
    await getDb().from("pms_token_cache").upsert(
      {
        cache_key: cacheKey,
        provider,
        access_token: await encryptToken(accessToken),
        host_idx: hostIdx,
        expires_at: new Date(expiresAtMs).toISOString(),
        updated_at: new Date().toISOString(),
      },
      { onConflict: "cache_key" }
    );
  } catch {
    /* best-effort */
  }
}

/** Drop a cached token (e.g. after the provider rejects it with a 401). */
export async function clearCachedToken(cacheKey: string): Promise<void> {
  try {
    await getDb().from("pms_token_cache").delete().eq("cache_key", cacheKey);
  } catch {
    /* best-effort */
  }
}
