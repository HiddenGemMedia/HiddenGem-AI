import { SupabaseClient } from "@supabase/supabase-js";

/**
 * Resolve which pms_property IDs to include for a tenant.
 *
 * Priority:
 *  1. pms_included_property_ids (explicit selection) - most precise
 *  2. pms_property_filter text keyword (legacy fuzzy match)
 *  3. null → no filter, show all properties
 *
 * Module-level cache keyed by tenantId with a 5-minute TTL so that
 * the same Netlify function instance doesn't repeat this lookup on
 * every request - eliminating the extra round-trip that was slowing
 * down every dashboard API call.
 */

type CacheEntry = { ids: string[] | null; expires: number };
const _cache = new Map<string, CacheEntry>();
const TTL_MS = 60 * 1000; // 60 seconds - short enough to stay accurate, long enough to cover a page-load burst

export function invalidatePropertyCache(tenantId: string) {
  _cache.delete(tenantId);
}

export async function resolvePropertyIds(
  db: SupabaseClient,
  tenantId: string
): Promise<string[] | null> {
  // Return cached result if still fresh
  const cached = _cache.get(tenantId);
  if (cached && cached.expires > Date.now()) return cached.ids;

  const { data: tenant } = await db
    .from("tenants")
    .select("pms_included_property_ids, pms_property_filter")
    .eq("id", tenantId)
    .maybeSingle();

  let result: string[] | null = null;

  if (tenant) {
    const ids = tenant.pms_included_property_ids as string[] | null;
    if (ids && ids.length > 0) {
      result = ids;
    } else {
      const nameFilter = tenant.pms_property_filter as string | null;
      if (nameFilter) {
        const { data: props } = await db
          .from("pms_properties")
          .select("id")
          .eq("tenant_id", tenantId)
          .eq("is_active", true)
          .ilike("name", `%${nameFilter}%`);
        const filtered = (props ?? []).map((p: { id: string }) => p.id);
        result = filtered.length > 0 ? filtered : null;
      }
    }
  }

  _cache.set(tenantId, { ids: result, expires: Date.now() + TTL_MS });
  return result;
}
