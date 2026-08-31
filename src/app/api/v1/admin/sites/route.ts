import { NextRequest, NextResponse } from "next/server";
import { isAdminPlus } from "@/lib/roles";
import { getOpsDb } from "@/lib/supabase/ops-service";
import { triggerRedeploy, listNetlifySites, listSiteDeploys, getNetlifySite, type NetlifySite } from "@/lib/sites/collector";

// Site Command: fleet health for the AI websites (admin dashboard).
// GET                  -> registry + latest snapshot + 24h uptime per site,
//                         enriched live from Netlify (screenshot, deploy detail)
// GET ?site_id=&detail -> one site's deep view: deploy history + check history
// POST                 -> { action: "redeploy" | "set_hidden", site_id }

export const runtime = "nodejs";
export const maxDuration = 30;

type HealthRow = { site_id: string; checked_at: string; http_status: number | null; latency_ms: number | null; [k: string]: unknown };

export async function GET(req: NextRequest) {
  if (!(await isAdminPlus(req))) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const db = getOpsDb();
  const siteId = req.nextUrl.searchParams.get("site_id");
  if (siteId && req.nextUrl.searchParams.get("detail") === "1") return siteDetail(siteId);

  // Database health: a real timed round-trip through the same client the
  // whole platform uses - reachability + query speed, no extra credentials.
  const dbPing = (async () => {
    const t0 = Date.now();
    const { error: pingErr } = await db.from("app_config").select("key").limit(1);
    return { ok: !pingErr, latency_ms: pingErr ? null : Date.now() - t0 };
  })();

  const [{ data: sites, error }, { data: recent }, live, dbHealth] = await Promise.all([
    db.from("managed_sites").select("*").order("is_platform").order("name"),
    db.from("site_health").select("site_id, checked_at, http_status, latency_ms, deploy_state, deploy_at, ssl_days_left, domain_days_left, booking_flow, money_flow, stripe_webhook, pms_webhook, db_status, price_check, price_detail, notes")
      .gte("checked_at", new Date(Date.now() - 24 * 3600 * 1000).toISOString())
      .order("checked_at", { ascending: false }),
    // Live Netlify enrichment is best-effort: the fleet renders without it.
    listNetlifySites().catch(() => []),
    dbPing,
  ]);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const liveById = new Map(live.map((l) => [l.id, l]));
  const bySite = new Map<string, HealthRow[]>();
  for (const h of (recent ?? []) as HealthRow[]) {
    (bySite.get(h.site_id) ?? bySite.set(h.site_id, []).get(h.site_id)!).push(h);
  }
  const fleet = ((sites ?? []) as Array<{ id: string; netlify_site_id: string; [k: string]: unknown }>).map((s) => {
    const checks = bySite.get(s.id) ?? [];
    const latest = checks[0] ?? null;
    const up = checks.filter((c) => (c.http_status ?? 0) >= 200 && (c.http_status ?? 0) < 400).length;
    const l = liveById.get(s.netlify_site_id);
    return {
      ...s,
      latest,
      uptime24h: checks.length ? Math.round((up / checks.length) * 1000) / 10 : null,
      checks24h: checks.length,
      live: l ? liveShape(l) : null,
    };
  });
  return NextResponse.json({ fleet, db: dbHealth });
}

function liveShape(l: NetlifySite) {
  return {
    screenshot_url: l.screenshotUrl,
    domain_aliases: l.domainAliases,
    ssl_status: l.sslStatus,
    framework: l.framework,
    deploy_state: l.deployState,
    deploy_at: l.deployAt,
    deploy_branch: l.deployBranch,
    deploy_title: l.deployTitle,
    deploy_committer: l.deployCommitter,
    deploy_duration_sec: l.deployDurationSec,
    deploy_error: l.deployErrorMessage,
  };
}

// Aggregate database detail, strictly read-only: names, counts and sizes -
// never guest rows. One SQL round-trip via the Management API.
const DB_DETAIL_SQL = `select
  current_setting('server_version') as version,
  pg_database_size(current_database())::bigint as size_bytes,
  (select count(*)::int from pg_stat_user_tables) as table_count,
  (select coalesce(json_agg(t), '[]'::json) from (
     select relname as name, n_live_tup::bigint as rows, pg_total_relation_size(relid)::bigint as bytes
     from pg_stat_user_tables
     order by pg_total_relation_size(relid) desc
     limit 25
  ) t) as tables`;

async function fetchDbDetail(ref: string) {
  const token = process.env.SUPABASE_ACCESS_TOKEN;
  if (!token) return null;
  const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  const [projRes, queryRes] = await Promise.all([
    fetch(`https://api.supabase.com/v1/projects/${ref}`, { headers, signal: AbortSignal.timeout(10000) }),
    fetch(`https://api.supabase.com/v1/projects/${ref}/database/query`, {
      method: "POST", headers, signal: AbortSignal.timeout(15000),
      body: JSON.stringify({ query: DB_DETAIL_SQL }),
    }),
  ]);
  if (!queryRes.ok) return null;
  const proj = projRes.ok ? ((await projRes.json()) as { name?: string; region?: string }) : {};
  const rows = (await queryRes.json()) as Array<Record<string, unknown>>;
  const d = Array.isArray(rows) ? rows[0] : null;
  if (!d) return null;
  return {
    project_name: proj.name ?? null,
    region: proj.region ?? null,
    version: (d.version as string | null) ?? null,
    size_bytes: Number(d.size_bytes) || 0,
    table_count: Number(d.table_count) || 0,
    tables: ((d.tables as Array<Record<string, unknown>>) ?? []).map((t) => ({
      name: String(t.name), rows: Number(t.rows) || 0, bytes: Number(t.bytes) || 0,
    })),
  };
}

async function siteDetail(siteId: string) {
  const db = getOpsDb();
  const { data: site } = await db.from("managed_sites").select("*").eq("id", siteId).maybeSingle();
  if (!site) return NextResponse.json({ error: "Unknown site" }, { status: 404 });

  const weekAgo = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();
  const [deploys, { data: history }, liveSite, dbDetail] = await Promise.all([
    listSiteDeploys(site.netlify_site_id, 8).catch(() => []),
    db.from("site_health")
      .select("checked_at, http_status, latency_ms, ssl_days_left, domain_days_left, booking_flow, money_flow, stripe_webhook, pms_webhook, db_status, price_check, price_detail, notes")
      .eq("site_id", siteId).gte("checked_at", weekAgo)
      .order("checked_at", { ascending: false }).limit(400),
    getNetlifySite(site.netlify_site_id).catch(() => null),
    site.supabase_ref ? fetchDbDetail(site.supabase_ref).catch(() => null) : Promise.resolve(null),
  ]);

  const checks = (history ?? []) as Array<{ checked_at: string; http_status: number | null; latency_ms: number | null; [k: string]: unknown }>;
  const ok = (c: { http_status: number | null }) => (c.http_status ?? 0) >= 200 && (c.http_status ?? 0) < 400;
  // Full health of one snapshot - mirrors the dashboard's siteIsHealthy so the
  // pulse strip can never show green while the status dot is red.
  const fullyHealthy = (c: Record<string, unknown>) =>
    ok(c as { http_status: number | null }) &&
    ![c.booking_flow, c.money_flow, c.stripe_webhook, c.pms_webhook].includes("broken") &&
    c.price_check !== "unpriced" &&
    (!c.db_status || c.db_status === "ACTIVE_HEALTHY") &&
    ((c.ssl_days_left as number | null) ?? 99) > 14 && ((c.domain_days_left as number | null) ?? 99) > 30;
  const dayAgo = Date.now() - 24 * 3600 * 1000;
  const day = checks.filter((c) => new Date(c.checked_at).getTime() >= dayAgo);
  return NextResponse.json({
    site: { ...site, live: liveSite ? liveShape(liveSite) : null },
    database: dbDetail,
    deploys,
    latest: checks[0] ?? null,
    uptime24h: day.length ? Math.round((day.filter(ok).length / day.length) * 1000) / 10 : null,
    uptime7d: checks.length ? Math.round((checks.filter(ok).length / checks.length) * 1000) / 10 : null,
    // newest-first strip of the last 48 checks for the drawer's pulse bar:
    // ok = everything passed, issues = up but something broken, down = unreachable
    pulse: checks.slice(0, 48).map((c) => ({
      t: c.checked_at,
      ms: c.latency_ms,
      state: !ok(c) ? "down" : fullyHealthy(c) ? "ok" : "issues",
    })),
    avgLatencyMs: day.length ? Math.round(day.reduce((a, c) => a + (c.latency_ms ?? 0), 0) / day.length) : null,
  });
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
