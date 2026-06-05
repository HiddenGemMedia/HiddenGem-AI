import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase/service";

function isAdmin(req: NextRequest) {
  const secret = process.env.ADMIN_SECRET ?? process.env.CRON_SECRET;
  return secret && req.headers.get("X-Admin-Secret") === secret;
}

// GET /api/v1/admin/debug-email
// Shows email_campaigns row counts per tenant and sample rows to verify data isolation
export async function GET(req: NextRequest) {
  if (!isAdmin(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const db = getServiceClient();

  // Get tenants with their email_sheet_client mapping
  const { data: tenants } = await db
    .from("tenants")
    .select("id, name, email_sheet_client")
    .eq("is_active", true);

  // Count campaigns per tenant
  const counts: { tenant: string; sheet_client: string | null; campaign_count: number; sample_subjects: string[] }[] = [];

  for (const t of tenants ?? []) {
    const { count } = await db
      .from("email_campaigns")
      .select("id", { count: "exact", head: true })
      .eq("tenant_id", t.id);

    // Grab 3 sample subject lines to verify data is client-specific
    const { data: samples } = await db
      .from("email_campaigns")
      .select("subject_line, date_sent, audience_segment")
      .eq("tenant_id", t.id)
      .order("date_sent", { ascending: false })
      .limit(3);

    if ((count ?? 0) > 0) {
      counts.push({
        tenant: t.name,
        sheet_client: t.email_sheet_client,
        campaign_count: count ?? 0,
        sample_subjects: (samples ?? []).map((s) => `${s.date_sent} | ${s.audience_segment ?? "?"} | ${s.subject_line ?? "(no subject)"}`),
      });
    }
  }

  // Check for any tenant that has campaigns but no sheet_client mapping (data leak indicator)
  const unmapped = counts.filter((c) => !c.sheet_client);

  return NextResponse.json({
    total_tenants_with_data: counts.length,
    unmapped_tenants_with_data: unmapped.length,
    breakdown: counts,
    warning: unmapped.length > 0 ? `${unmapped.length} tenant(s) have email data but no sheet_client mapping — possible data leak` : null,
  });
}
