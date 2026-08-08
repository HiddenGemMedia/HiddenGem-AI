import type { Config } from "@netlify/functions";
import { createClient } from "@supabase/supabase-js";
import { listNetlifySites, probeSite } from "../../src/lib/sites/collector";

// Site Command collector: syncs the fleet registry from the Netlify API and
// snapshots each site's health (reachability, deploys, SSL/domain, booking,
// money, webhooks). Every 30 minutes; history pruned at 30 days.

function getDb() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false } }
  );
}

const PLATFORM_SITES = new Set(["hiddengem-ai", "hgadsroi"]);

export default async function handler(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("Unauthorized", { status: 401 });
  }
  const db = getDb();
  const sites = await listNetlifySites();
  console.log(`[site-health] ${sites.length} sites from Netlify`);

  for (const s of sites) {
    if (!s.url) continue;
    const { data: row, error } = await db
      .from("managed_sites")
      .upsert(
        { netlify_site_id: s.id, slug: s.slug, name: s.name, url: s.url, repo_url: s.repoUrl, is_platform: PLATFORM_SITES.has(s.slug), last_seen: new Date().toISOString() },
        { onConflict: "netlify_site_id" }
      )
      .select("id")
      .single();
    if (error || !row) { console.error(`[site-health] registry upsert failed for ${s.name}: ${error?.message}`); continue; }

    try {
      const p = await probeSite(s.url);
      const { error: insErr } = await db.from("site_health").insert({
        site_id: row.id,
        http_status: p.httpStatus, latency_ms: p.latencyMs,
        deploy_state: s.deployState, deploy_at: s.deployAt,
        ssl_days_left: p.sslDaysLeft, domain_days_left: p.domainDaysLeft,
        booking_flow: p.bookingFlow, money_flow: p.moneyFlow,
        stripe_webhook: p.stripeWebhook, pms_webhook: p.pmsWebhook,
        notes: p.notes,
      });
      if (insErr) console.error(`[site-health] snapshot insert failed for ${s.name}: ${insErr.message}`);
      else console.log(`[site-health] ${s.name}: http=${p.httpStatus} booking=${p.bookingFlow} money=${p.moneyFlow} stripeWh=${p.stripeWebhook}`);
    } catch (e) {
      console.error(`[site-health] probe failed for ${s.name}:`, e instanceof Error ? e.message : e);
    }
  }

  // prune history older than 30 days (best effort)
  await db.from("site_health").delete().lt("checked_at", new Date(Date.now() - 30 * 86400000).toISOString());
  return new Response("OK");
}

export const config: Config = {};
