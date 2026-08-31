import type { Tool } from "@anthropic-ai/sdk/resources";
import { getOpsDb } from "@/lib/supabase/ops-service";

// Site Command for Jarvis: fleet health of the AI websites, read from the
// collector's snapshots (managed_sites + site_health, refreshed every 30 min).

export const siteHealthTool: Tool = {
  name: "site_health",
  description:
    "Health of the AI websites fleet (Netlify sites): reachability, latency, last deploy, SSL/domain expiry, booking/money/webhook flow checks, and whether the site can actually QUOTE A PRICE for real dates (price_check). Pass site_name to focus on one site (fuzzy match), or omit for the whole fleet. By default only ACTIVE (unhidden) sites are returned; pass include_hidden true only if the user explicitly asks about a hidden or pre-launch site. States: ok/verifying = healthy, broken = needs attention, not_detected = that check does not apply to this site's template. price_check is separate, and it matters more than booking_flow when somebody asks why guests cannot book: priced = a real quote came back, unpriced = visitors are being told the dates cannot be priced online, not_configured/not_checked = nobody asked.",
  input_schema: {
    type: "object" as const,
    properties: {
      site_name: { type: "string", description: "Optional site name filter, e.g. 'stay saluda'" },
      include_hidden: { type: "boolean", description: "Include sites hidden from the dashboard (pre-launch or parked). Default false." },
    },
    required: [],
  },
};

export async function executeSiteHealth(input: Record<string, unknown>) {
  const db = getOpsDb();
  const { data: sites, error } = await db.from("managed_sites").select("*").order("name");
  if (error) return { error: error.message };
  const includeHidden = input.include_hidden === true;
  const visible = (sites ?? []).filter((s: { hidden?: boolean | null }) => includeHidden || !s.hidden);
  const needle = String(input.site_name ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const filtered = visible.filter((s: { name: string; slug?: string | null }) =>
    !needle || `${s.name} ${s.slug ?? ""}`.toLowerCase().replace(/[^a-z0-9]/g, "").includes(needle));
  if (!filtered.length) {
    const hiddenMatch = needle && (sites ?? []).some((s: { name: string; slug?: string | null; hidden?: boolean | null }) =>
      s.hidden && `${s.name} ${s.slug ?? ""}`.toLowerCase().replace(/[^a-z0-9]/g, "").includes(needle));
    if (hiddenMatch) return { error: `"${input.site_name}" matches a HIDDEN site (pre-launch or parked). Retry with include_hidden: true if the user explicitly asked about it.` };
    return { error: `No active managed site matching "${input.site_name}". Active sites: ${visible.map((s: { name: string }) => s.name).join(", ")}` };
  }

  const out = [];
  for (const s of filtered) {
    const { data: latest } = await db.from("site_health")
      .select("checked_at, http_status, latency_ms, deploy_state, deploy_at, ssl_days_left, domain_days_left, booking_flow, money_flow, stripe_webhook, pms_webhook, db_status, price_check, price_detail, notes")
      .eq("site_id", s.id).order("checked_at", { ascending: false }).limit(1).maybeSingle();
    const dbStatus = (latest as { db_status?: string | null } | null)?.db_status ?? null;
    out.push({
      name: s.name, url: s.url, is_platform: s.is_platform,
      ...(s.hidden ? { hidden: true } : {}),
      database: s.supabase_ref
        ? { status: dbStatus ?? "unknown", healthy: dbStatus === "ACTIVE_HEALTHY" }
        : "none (static site, not an issue)",
      latest: latest ?? "no checks yet",
    });
  }
  return { sites: out, note: "price_check is the guest's-eye view and it OVERRIDES booking_flow when the two disagree: booking_flow only asks whether the quote route answers at all, and a route that answers can still be unable to price anything. unpriced means visitors are right now being shown 'these dates look open, but we can't price them online right now' and pushed to send an enquiry instead of booking - say so plainly and quote price_detail, which names the dates that were asked for. priced means a real quote came back for real dates. not_configured means no quote fixture is seeded for that site, so it has never been checked - report that as a gap, not as a clean bill of health. not_checked means the site was not serving, so the outage is the story. Other states: ok/verifying healthy; broken needs attention; unconfigured means the route exists but its integration is not set up (worth flagging, not an outage); not_detected means the check does not apply to that site's template generation - it is not a failure. Each site's database field is ITS OWN Supabase project: healthy=true is good; any other status (INACTIVE = paused, COMING_UP, etc.) on a live site is a serious issue to call out; 'none' means the site is static and has no database - never an issue." };
}
