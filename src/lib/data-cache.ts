import { Redis } from "@upstash/redis";

// Read-through cache for heavy, read-only dashboard data (Upstash Redis).
//
// SAFETY MODEL - why this cannot serve wrong data:
// - Only cron-synced data is cached (pms_bookings-derived revenue intelligence,
//   leaderboard aggregates). Those tables change ONLY when a sync runs (every
//   4h), so a short TTL cannot serve anything staler than a live read would
//   between syncs - the source hasn't moved.
// - Sync completion + key admin actions DELETE the relevant keys, so data is
//   fresh immediately after a sync, not TTL later.
// - TTL is the hard staleness ceiling if an invalidation hook is ever missed.
// - NEVER cache: permissions/config (chat_access, agent_access, user_roles,
//   capi_enabled, included-property selection) - those must read live so admin
//   toggles apply instantly - and never cache errors (compute throws propagate
//   before any set()).
// - Auth runs BEFORE the cache in every route; the cache stores only the
//   response payload, never anything about the caller.
// - Keys for client data are tenant-scoped (revint:{tenantId}); the leaderboard
//   key is global because its payload is identical for every authorized viewer.
//
// FAIL-SOFT: no env vars, Redis outage, or slow call -> compute live. Every
// Redis operation is time-boxed so a hung Redis degrades to "cache off", never
// a hung route.

const PREFIX = "data:v1:";
export const DATA_CACHE_TTL_SECONDS = 180;

let _redis: Redis | null | undefined;
function redis(): Redis | null {
  if (_redis !== undefined) return _redis;
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  // The constructor throws synchronously on a malformed URL - that must
  // degrade to "cache off", never propagate into a route or sync.
  try {
    _redis = url && token ? new Redis({ url, token }) : null;
  } catch {
    _redis = null;
  }
  return _redis;
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    p,
    new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("cache timeout")), ms); }),
  ]).finally(() => clearTimeout(timer!));
}

/**
 * Central key builders - the ONLY place cache keys are defined, so the routes
 * that read and the syncs that invalidate can never drift apart.
 */
export function revintCacheKey(tenantId: string): string {
  return `revint:${tenantId}`;
}
/** Jarvis's written read of the weekly Revenue Intelligence verdict - regenerated when the
 *  Monday snapshot lands (the cron invalidates this key), cached ~24h so the
 *  LLM runs about once per tenant per week, not per page view. */
export function revAnalysisCacheKey(tenantId: string): string {
  return `revanalysis:${tenantId}`;
}
/** Coupon usage report (extracted from stored booking payloads + one Hostaway
 *  name lookup) - invalidated when a PMS sync completes. */
export function couponsCacheKey(tenantId: string): string {
  return `coupons:${tenantId}`;
}
/** Price suggestions per tenant - invalidated when a PMS sync completes. */
export function pricingCacheKey(tenantId: string): string {
  return `pricing:${tenantId}`;
}
/** Keyed by current UTC month so the last-completed-month window rolls over instantly. */
export function leaderboardCacheKey(now = new Date()): string {
  const m = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`;
  return `leaderboard:${m}`;
}

/**
 * Read-through: return the cached value for `key`, or run `compute`, store the
 * result for `ttlSeconds`, and return it. If compute throws, nothing is cached
 * and the error propagates (errors are never served from cache).
 */
export async function cachedJson<T>(
  key: string,
  ttlSeconds: number,
  compute: () => Promise<T>
): Promise<{ value: T; cache: "hit" | "miss" | "off" }> {
  const r = redis();
  if (!r) return { value: await compute(), cache: "off" };
  const full = PREFIX + key;

  try {
    const hit = await withTimeout(r.get<T>(full), 1500);
    if (hit !== null && hit !== undefined) return { value: hit, cache: "hit" };
  } catch {
    /* read failed -> fall through to live compute */
  }

  const value = await compute();

  try {
    await withTimeout(r.set(full, value, { ex: ttlSeconds }), 2000);
  } catch {
    /* best-effort - a failed write just means the next read recomputes */
  }
  return { value, cache: "miss" };
}

/**
 * Read a cached value WITHOUT computing on miss. For surfaces that aggregate
 * many tenants (the leaderboard) where a cold compute per tenant would be far
 * too slow - the weekly cron warms these keys instead.
 */
export async function peekJson<T>(key: string): Promise<T | null> {
  const r = redis();
  if (!r) return null;
  try {
    const hit = await withTimeout(r.get<T>(PREFIX + key), 1200);
    return hit ?? null;
  } catch {
    return null;
  }
}

/**
 * Delete cache keys (call after a sync writes new data, or after an admin
 * action that changes what a cached read would return). Best-effort and
 * time-boxed - a failure here can never break the calling sync; the TTL
 * remains the staleness ceiling.
 */
export async function invalidateDataCache(...keys: string[]): Promise<void> {
  const r = redis();
  if (!r || keys.length === 0) return;
  try {
    await withTimeout(r.del(...keys.map((k) => PREFIX + k)), 2000);
  } catch {
    /* best-effort */
  }
}
