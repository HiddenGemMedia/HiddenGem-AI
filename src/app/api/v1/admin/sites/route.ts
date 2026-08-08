import { NextRequest, NextResponse } from "next/server";
import { isAdminPlus } from "@/lib/roles";
import { getOpsDb } from "@/lib/supabase/ops-service";
import { triggerRedeploy } from "@/lib/sites/collector";

// Site Command: fleet health for the AI websites (admin dashboard).
// GET  -> registry + latest snapshot + 24h uptime per site
// POST -> { action: "redeploy", site_id } triggers a Netlify rebuild

export const runtime = "nodejs";
export const maxDuration = 30;

export async function GET(req: NextRequest) {
  if (!(await isAdminPlus(req))) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const db = getOpsDb();
  const [{ data: sites, error }, { data: recent }] = await Promise.all([
    db.from("managed_sites").select("*").order("is_platform").order("name"),
    db.from("site_health").select("site_id, checked_at, http_status, latency_ms, deploy_state, deploy_at, ssl_days_left, domain_days_left, booking_flow, money_flow, stripe_webhook, pms_webhook, notes")
      .gte("checked_at", new Date(Date.now() - 24 * 3600 * 1000).toISOString())
      .order("checked_at", { ascending: false }),
  ]);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  type HealthRow = { site_id: string; checked_at: string; http_status: number | null; [k: string]: unknown };
  const bySite = new Map<string, HealthRow[]>();
  for (const h of (recent ?? []) as HealthRow[]) {
    (bySite.get(h.site_id) ?? bySite.set(h.site_id, []).get(h.site_id)!).push(h);
  }
  const fleet = ((sites ?? []) as Array<{ id: string; [k: string]: unknown }>).map((s) => {
    const checks = bySite.get(s.id) ?? [];
    const latest = checks[0] ?? null;
    const up = checks.filter((c) => (c.http_status ?? 0) >= 200 && (c.http_status ?? 0) < 400).length;
    return {
      ...s,
      latest,
      uptime24h: checks.length ? Math.round((up / checks.length) * 1000) / 10 : null,
      checks24h: checks.length,
    };
  });
  return NextResponse.json({ fleet });
}

export async function POST(req: NextRequest) {
  if (!(await isAdminPlus(req))) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = (await req.json().catch(() => ({}))) as { action?: string; site_id?: string; hidden?: boolean };
  if (!body.site_id || !["redeploy", "set_hidden"].includes(body.action ?? "")) {
    return NextResponse.json({ error: "action (redeploy|set_hidden) and site_id required" }, { status: 400 });
  }
  const db = getOpsDb();
  if (body.action === "set_hidden") {
    const { error } = await db.from("managed_sites").update({ hidden: !!body.hidden }).eq("id", body.site_id);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ updated: true, hidden: !!body.hidden });
  }
  const { data: site } = await db.from("managed_sites").select("netlify_site_id, name").eq("id", body.site_id).maybeSingle();
  if (!site) return NextResponse.json({ error: "Unknown site" }, { status: 404 });
  const ok = await triggerRedeploy(site.netlify_site_id);
  return ok
    ? NextResponse.json({ triggered: true, site: site.name })
    : NextResponse.json({ error: "Netlify build trigger failed" }, { status: 502 });
}
