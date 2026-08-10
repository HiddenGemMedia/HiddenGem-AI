import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase/service";
import { invalidatePropertyCache } from "@/lib/pms/property-filter";
import { invalidateDataCache, revintCacheKey, leaderboardCacheKey } from "@/lib/data-cache";

function isDashboard(req: NextRequest) {
  return req.headers.get("X-Dashboard-Session") === "1";
}

export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  if (!isDashboard(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;
  const { name, slug, system_prompt, is_active, email_sheet_client, performance_sheet_gid, pms_property_filter, pms_included_property_ids } = await req.json();

  // The delete dialog asks the user to type "Delete <client name>" to confirm.
  // That phrase was once pasted into the name field and saved, leaving a live
  // client called "Delete Apple Mountain Resort". A name is never legitimately
  // a delete confirmation, so refuse it rather than store it.
  if (typeof name === "string" && /^\s*delete\s+/i.test(name)) {
    return NextResponse.json(
      { error: 'A client name cannot start with "Delete". That phrase is what the delete dialog asks you to type to confirm - it looks like it was pasted into the name field by mistake.' },
      { status: 400 }
    );
  }
  if (typeof name === "string" && !name.trim()) {
    return NextResponse.json({ error: "Client name cannot be empty." }, { status: 400 });
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type TenantUpdate = Record<string, any>;
  const updates: TenantUpdate = {};
  if (name !== undefined) updates.name = name;
  if (slug !== undefined) updates.slug = slug;
  if (system_prompt !== undefined) updates.system_prompt = system_prompt;
  if (is_active !== undefined) updates.is_active = is_active;
  if (email_sheet_client !== undefined) updates.email_sheet_client = email_sheet_client;
  if (performance_sheet_gid !== undefined) updates.performance_sheet_gid = performance_sheet_gid;
  if (pms_property_filter !== undefined) updates.pms_property_filter = pms_property_filter;
  if (pms_included_property_ids !== undefined) updates.pms_included_property_ids = pms_included_property_ids;

  const db = getServiceClient();
  const { data, error } = await db
    .from("tenants")
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    .update(updates as any)
    .eq("id", id)
    .select("id, name, slug, system_prompt, is_active, created_at, account_manager, marketing_assistant, email_sheet_client, performance_sheet_gid")
    .single();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  // Invalidate property filter cache so the next request picks up the new selection immediately
  if (pms_included_property_ids !== undefined || pms_property_filter !== undefined) {
    invalidatePropertyCache(id);
    // Property selection changes what cached revenue intelligence would return.
    // (Another warm instance's 60s in-memory property cache can re-store a stale
    // payload briefly; the 180s TTL is the hard ceiling either way.)
    await invalidateDataCache(revintCacheKey(id));
  }
  return NextResponse.json({ client: data });
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  if (!isDashboard(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;
  const db = getServiceClient();

  // Delete child records first to respect FK constraints, then the tenant itself
  await db.from("client_memories").delete().eq("tenant_id", id);
  await db.from("performance_metrics").delete().eq("tenant_id", id);
  await db.from("meta_ad_insights").delete().eq("tenant_id", id);
  await db.from("meta_campaigns").delete().eq("tenant_id", id);
  await db.from("meta_client_assignments").delete().eq("tenant_id", id);

  // PMS: bookings reference properties, properties reference connections
  const { data: props } = await db.from("pms_properties").select("id").eq("tenant_id", id);
  if (props?.length) {
    await db.from("pms_bookings").delete().in("property_id", props.map((p) => p.id));
    await db.from("pms_reviews").delete().in("property_id", props.map((p) => p.id));
  }
  await db.from("pms_bookings").delete().eq("tenant_id", id);
  await db.from("pms_reviews").delete().eq("tenant_id", id);
  await db.from("pms_properties").delete().eq("tenant_id", id);
  await db.from("pms_connections").delete().eq("tenant_id", id);

  // Knowledge docs
  const { data: knowledgeDocs } = await db.from("knowledge_documents").select("id").eq("tenant_id", id);
  if (knowledgeDocs?.length) {
    await db.from("knowledge_chunks").delete().in("document_id", knowledgeDocs.map((d) => d.id));
  }
  await db.from("knowledge_documents").delete().eq("tenant_id", id);

  // Conversations and messages
  const { data: convs } = await db.from("conversations").select("id").eq("tenant_id", id);
  if (convs?.length) {
    await db.from("messages").delete().in("conversation_id", convs.map((c) => c.id));
  }
  await db.from("conversations").delete().eq("tenant_id", id);

  // Finally delete the tenant
  const { error } = await db.from("tenants").delete().eq("id", id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  // Deleted tenant -> drop its cached reads (and the leaderboard, whose tenant list changed)
  await invalidateDataCache(revintCacheKey(id), leaderboardCacheKey());

  return new NextResponse(null, { status: 204 });
}
