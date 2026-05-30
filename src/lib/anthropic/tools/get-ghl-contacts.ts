import { getServiceClient } from "@/lib/supabase/service";

export const getGhlContactsTool = {
  name: "query_ghl_contacts",
  description:
    "Query GoHighLevel contacts synced to the local database. Use this for questions about CRM contacts, leads, tags, sources, and counts. Supports filtering by name, email, tag (role field), and limiting results. Always use this tool when asked about GHL contacts, leads, or CRM data — do not guess or use memory.",
  input_schema: {
    type: "object" as const,
    properties: {
      search: {
        type: "string",
        description: "Search contacts by name or email (optional)",
      },
      tag: {
        type: "string",
        description: "Filter by tag or type stored in the role field (e.g. 'instagram lead', 'past guest')",
      },
      limit: {
        type: "number",
        description: "Max contacts to return (default 50, max 200)",
      },
    },
  },
};

export async function executeGetGhlContacts(
  tenantId: string,
  input: { search?: string; tag?: string; limit?: number }
) {
  const db = getServiceClient();
  const limit = Math.min(input.limit ?? 50, 200);

  let query = db
    .from("client_contacts")
    .select("name, email, phone, role, updated_at, ghl_contact_id")
    .eq("tenant_id", tenantId)
    .not("ghl_contact_id", "is", null)
    .order("updated_at", { ascending: false })
    .limit(limit);

  if (input.search) {
    query = query.or(`name.ilike.%${input.search}%,email.ilike.%${input.search}%`);
  }

  if (input.tag) {
    query = query.ilike("role", `%${input.tag}%`);
  }

  const { data, error, count } = await query;
  if (error) throw new Error(error.message);

  // Also get total count
  const { count: totalCount } = await db
    .from("client_contacts")
    .select("id", { count: "exact", head: true })
    .eq("tenant_id", tenantId)
    .not("ghl_contact_id", "is", null);

  return {
    total_contacts: totalCount ?? 0,
    returned: (data ?? []).length,
    contacts: (data ?? []).map((c) => ({
      name: c.name,
      email: c.email,
      phone: c.phone,
      tags: c.role,
      last_updated: c.updated_at,
      ghl_id: c.ghl_contact_id,
    })),
    note: "Data is from the last GHL sync. Use the GoHighLevel MCP tools for real-time queries if available.",
  };
}
