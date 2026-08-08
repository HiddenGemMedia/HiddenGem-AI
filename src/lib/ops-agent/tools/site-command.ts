import type { Tool } from "@anthropic-ai/sdk/resources";
import { getOpsDb } from "@/lib/supabase/ops-service";

// Site Command for Jarvis: fleet health of the AI websites, read from the
// collector's snapshots (managed_sites + site_health, refreshed every 30 min).

export const siteHealthTool: Tool = {
  name: "site_health",
  description:
    "Health of the AI websites fleet (Netlify sites): reachability, latency, last deploy, SSL/domain expiry, and booking/money/webhook flow checks. Pass site_name to focus on one site (fuzzy match), or omit for the whole fleet. States: ok/verifying = healthy, broken = needs attention, not_detected = that check does not apply to this site's template.",
  input_schema: {
    type: "object" as const,
    properties: {
      site_name: { type: "string", description: "Optional site name filter, e.g. 'stay saluda'" },
    },
    required: [],
  },
};

export async function executeSiteHealth(input: Record<string, unknown>) {
  const db = getOpsDb();
  const { data: sites, error } = await db.from("managed_sites").select("*").order("name");
  if (error) return { error: error.message };
  const needle = String(input.site_name ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const filtered = (sites ?? []).filter((s: { name: string; slug?: string | null }) =>
    !needle || `${s.name} ${s.slug ?? ""}`.toLowerCase().replace(/[^a-z0-9]/g, "").includes(needle));
  if (!filtered.length) return { error: `No managed site matching "${input.site_name}". Known sites: ${(sites ?? []).map((s: { name: string }) => s.name).join(", ")}` };

  const out = [];
  for (const s of filtered) {
    const { data: latest } = await db.from("site_health")
      .select("checked_at, http_status, latency_ms, deploy_state, deploy_at, ssl_days_left, domain_days_left, booking_flow, money_flow, stripe_webhook, pms_webhook, notes")
      .eq("site_id", s.id).order("checked_at", { ascending: false }).limit(1).maybeSingle();
    out.push({ name: s.name, url: s.url, is_platform: s.is_platform, latest: latest ?? "no checks yet" });
  }
  return { sites: out, note: "States: ok/verifying healthy; broken needs attention; not_detected means the check does not apply to that site's template generation - it is not a failure." };
}
