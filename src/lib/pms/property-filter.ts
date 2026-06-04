import { SupabaseClient } from "@supabase/supabase-js";

/**
 * Resolve the list of pms_property IDs to include for a tenant.
 *
 * Priority:
 *  1. pms_included_property_ids (explicit selection) — most precise
 *  2. pms_property_filter text keyword (legacy fuzzy match)
 *  3. null → no filter, show all properties
 *
 * Returns null when all properties should be included (no filter active).
 */
export async function resolvePropertyIds(
  db: SupabaseClient,
  tenantId: string
): Promise<string[] | null> {
  const { data: tenant } = await db
    .from("tenants")
    .select("pms_included_property_ids, pms_property_filter")
    .eq("id", tenantId)
    .maybeSingle();

  if (!tenant) return null;

  // Explicit property selection takes priority
  const ids = tenant.pms_included_property_ids as string[] | null;
  if (ids && ids.length > 0) return ids;

  // Legacy keyword filter
  const nameFilter = tenant.pms_property_filter as string | null;
  if (nameFilter) {
    const { data: props } = await db
      .from("pms_properties")
      .select("id")
      .eq("tenant_id", tenantId)
      .ilike("name", `%${nameFilter}%`);
    const filtered = (props ?? []).map((p: { id: string }) => p.id);
    return filtered.length > 0 ? filtered : null;
  }

  return null; // no filter — show everything
}
