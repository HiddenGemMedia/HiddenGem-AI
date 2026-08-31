import type { Config } from "@netlify/functions";
import { createClient } from "@supabase/supabase-js";
import { listNetlifySites, probeSite, type ProbeRoutes, type QuoteFixture } from "../../src/lib/sites/collector";
import { getChatWebhook, postToChatWebhook } from "../../src/lib/ops-agent/chat-webhooks";
import { redConditions } from "../../src/lib/sites/conditions";
import { NET_TIMEOUT, deadlineFetch } from "../../src/lib/net/timeout";

/** Status of every Supabase project the webteam can see, in ONE call.
 *  Missing token or API failure -> empty map (db checks quietly skip). */
async function fetchDbStatuses(): Promise<Map<string, string>> {
  const token = process.env.SUPABASE_ACCESS_TOKEN;
  if (!token) return new Map();
  try {
    const res = await fetch("https://api.supabase.com/v1/projects", {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(12000),
    });
    if (!res.ok) return new Map();
    const list = (await res.json()) as Array<{ id: string; status: string }>;
    return new Map(list.map((p) => [p.id, p.status]));
  } catch {
    return new Map();
  }
}

// Site Command collector: syncs the fleet registry from the Netlify API and
// snapshots each site's health (reachability, deploys, SSL/domain, booking,
// money, webhooks). Every 30 minutes; history pruned at 30 days.

function getDb() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false }, global: { fetch: deadlineFetch(NET_TIMEOUT.bulk) } }
  );
}

const PLATFORM_SITES = new Set(["hiddengem-ai", "hgadsroi"]);

export default async function handler(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("Unauthorized", { status: 401 });
  }
  const db = getDb();
  const [sites, dbStatuses] = await Promise.all([listNetlifySites(), fetchDbStatuses()]);
  console.log(`[site-health] ${sites.length} sites from Netlify, ${dbStatuses.size} Supabase projects visible`);
  // priceDetail is carried ALONGSIDE the conditions, never inside them. The
  // sentence names the dates it asked about, and those move every day, so
  // folding it into a condition string would make the set differ on every run
  // and re-alert the same unchanged break once a day forever. The condition
  // stays the stable "quotes not pricing"; this is only ever rendered.
  type AlertCandidate = { siteId: string; name: string; url: string; conditions: string[]; previous: string[]; priceDetail: string | null };
  const alertCandidates: AlertCandidate[] = [];

  for (const s of sites) {
    if (!s.url) continue;
    const { data: row, error } = await db
      .from("managed_sites")
      .upsert(
        { netlify_site_id: s.id, slug: s.slug, name: s.name, url: s.url, repo_url: s.repoUrl, is_platform: PLATFORM_SITES.has(s.slug), last_seen: new Date().toISOString() },
        { onConflict: "netlify_site_id" }
      )
      .select("id, hidden, last_alerted_conditions, probe_routes, supabase_ref, quote_probe")
      .single();
    if (error || !row) { console.error(`[site-health] registry upsert failed for ${s.name}: ${error?.message}`); continue; }

    try {
      const p = await probeSite(
        s.url,
        (row.probe_routes as ProbeRoutes | null) ?? {},
        (row.quote_probe as QuoteFixture | null) ?? null,
      );
      if (JSON.stringify(p.probeRoutes) !== JSON.stringify(row.probe_routes ?? {})) {
        await db.from("managed_sites").update({ probe_routes: p.probeRoutes }).eq("id", row.id);
      }
      const { data: prev } = await db
        .from("site_health")
        .select("http_status, booking_flow, money_flow, stripe_webhook, pms_webhook, db_status, price_check")
        .eq("site_id", row.id)
        .order("checked_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      const dbStatus = row.supabase_ref ? (dbStatuses.get(row.supabase_ref) ?? null) : null;
      const { error: insErr } = await db.from("site_health").insert({
        site_id: row.id,
        http_status: p.httpStatus, latency_ms: p.latencyMs,
        deploy_state: s.deployState, deploy_at: s.deployAt,
        ssl_days_left: p.sslDaysLeft, domain_days_left: p.domainDaysLeft,
        booking_flow: p.bookingFlow, money_flow: p.moneyFlow,
        stripe_webhook: p.stripeWebhook, pms_webhook: p.pmsWebhook,
        db_status: dbStatus,
        price_check: p.priceCheck.state,
        price_detail: p.priceCheck.detail,
        notes: p.notes,
      });
      if (insErr) console.error(`[site-health] snapshot insert failed for ${s.name}: ${insErr.message}`);
      else console.log(`[site-health] ${s.name}: http=${p.httpStatus} booking=${p.bookingFlow} money=${p.moneyFlow} stripeWh=${p.stripeWebhook} price=${p.priceCheck.state}`);

      // Alerts cover ONLY unhidden client sites (per Leshan): hidden and
      // platform sites keep collecting history but never page this channel.
      if (!row.hidden && !PLATFORM_SITES.has(s.slug)) {
        alertCandidates.push({
          siteId: row.id, name: s.name, url: s.url,
          conditions: redConditions(p, s.deployState, prev ?? null, dbStatus),
          previous: (row.last_alerted_conditions as string[] | null) ?? [],
          priceDetail: p.priceCheck.state === "unpriced" ? p.priceCheck.detail : null,
        });
      }
    } catch (e) {
      console.error(`[site-health] probe failed for ${s.name}:`, e instanceof Error ? e.message : e);
    }
  }

  // ── Site alerts: transition-based, unhidden sites only ────────────────────
  // A message fires when a site's red-condition set CHANGES since the last
  // alert (new break or recovery). Site outages are urgent, so these post ANY
  // time, ANY day (per Leshan 2026-08-08) - unlike Asana alerts, which keep
  // the weekday 9:30-4:30 ET window. The transition dedupe still guarantees
  // one message per break and one per recovery, never repeats.
  {
    const changed = alertCandidates.filter(
      (c) => JSON.stringify([...c.conditions].sort()) !== JSON.stringify([...c.previous].sort())
    );
    if (changed.length > 0) {
      const webhook = await getChatWebhook(process.env.ASANA_ALERTS_SPACE || "Client Websites");
      if (webhook) {
        // Readability (per Leshan): stacked card per site - bold name line,
        // one short bullet per fact. Never comma-chain conditions.
        const lines = ["*Jarvis - website health update*"];
        for (const c of changed) {
          lines.push("");
          if (c.conditions.length > 0) {
            lines.push(`🔴 *<${c.url}|${c.name}>*`);
            for (const cond of c.conditions) {
              lines.push(`• ${cond}`);
              // The one condition that is about what a VISITOR is being shown
              // rather than about a route's status code, so it gets the
              // sentence too. Everything else is self-explanatory in three
              // words; "quotes not pricing" is not.
              if (cond === "quotes not pricing" && c.priceDetail) lines.push(`   ${c.priceDetail}`);
            }
          } else {
            lines.push(`🟢 *<${c.url}|${c.name}>*`);
            lines.push("• recovered - all checks green");
          }
        }
        const ok = await postToChatWebhook(webhook, lines.join("\n"));
        if (ok) {
          for (const c of changed) {
            await db.from("managed_sites").update({ last_alerted_conditions: c.conditions }).eq("id", c.siteId);
          }
          console.log(`[site-health] alerted ${changed.length} site state change(s)`);
        } else {
          console.error("[site-health] alert post failed - state not marked, next run retries");
        }
      }
    }
  }

  // prune history older than 30 days (best effort)
  await db.from("site_health").delete().lt("checked_at", new Date(Date.now() - 30 * 86400000).toISOString());
  return new Response("OK");
}

export const config: Config = {};
