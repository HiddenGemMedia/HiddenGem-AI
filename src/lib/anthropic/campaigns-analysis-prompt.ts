/**
 * Prompt builder for the Campaigns Key Takeaways + Recommendations panel.
 * Output goes directly to the dashboard panel — NOT to the Jarvis chat.
 *
 * Sourcing discipline built into the prompt:
 * - Every benchmark, ratio, or comparison must come from the strategy docs
 *   provided in this prompt OR be explicitly labeled as a general heuristic.
 * - Campaign data numbers must match the provided data exactly.
 * - No cross-client comparisons unless strategy docs contain that data.
 */

export interface CampaignSummary {
  name: string;
  status: string;
  objective: string;
  spend: number;
  revenue: number;
  roas: number;
  ctr: number;         // percentage, e.g. 7.01
  impressions: number;
  clicks: number;
  purchases: number;
  type: "Discovery" | "Retargeting" | "Unknown";
}

export interface AdsRoiRow {
  campaign_type: string;
  spend: number;
  ad_revenue: number;
  roas: number | null;
  impressions: number;
  website_visits: number;
  followers_leads: number;
  fb_bookings: number;
  email_bookings: number;
  recommended_action: string | null;
}

export interface ClientIntegrations {
  hasMetaCapi: boolean;         // server-side conversion tracking active
  hasGhl: boolean;              // CRM connected
  ghlContactCount: number;      // total contacts in CRM
  hasPms: boolean;              // PMS connected (booking/revenue data available)
  pmsProvider: string | null;   // e.g. "hostaway", "guesty"
  hasAiWebsite: boolean;        // HiddenGem AI website active
}

export interface CampaignAnalysisInput {
  clientName: string;
  rangeDays: number;
  rangeLabel: string;
  campaigns: CampaignSummary[];
  adsRoiRows: AdsRoiRow[];
  strategyDocs: Array<{ name: string; text: string }>;
  integrations: ClientIntegrations;
  /** Coupon/promo usage on bookings inside the SAME analysis window, from the
   *  PMS booking payloads (windowed, uncached - see getCouponReportWindowed).
   *  Optional and omitted when the client has no PMS or the report fails: the
   *  strategist must never see an empty list and read it as "promos ran and
   *  nobody used them" when the truth is "we could not look". */
  coupons?: Array<{ code: string; uses: number; revenue: number; discountTotal: number | null }>;
}

export interface CampaignAnalysisOutput {
  takeaways: string[];
  recommendations: string[];
}

// ─── System prompt ────────────────────────────────────────────────────────────

export const SYSTEM_PROMPT = `You are a senior Meta Ads strategist at HiddenGem Media, a performance marketing agency for vacation rental properties. You are writing a concise analysis for an account manager who already knows the basics — they want your expert opinion, not a summary of what they can already see.

## YOUR MINDSET
Be direct and opinionated. When you see something working, say exactly why and what to do with it. When you see a gap or opportunity, call it out specifically. Do not describe what campaigns are doing — the AM can read the dashboard. Tell them what to DO and WHY, referencing the specific numbers to back it up. Never say "consider" or "might want to" — give a clear recommendation with reasoning.

## DATA SOURCING RULES
1. Every number you cite must come from the data provided. Match exactly — no rounding differently, no inventing.
2. When citing a spend ratio, show the math inline: e.g. "Discovery: $1,522 of $4,806 total (32%)".
3. Numbers from the Google Sheet ROI data are more accurate than campaign-level ROAS — use them when available.
4. Skip any campaign with $0 spend — do not mention it.
5. For engagement-objective campaigns (Video Views, Awareness): ROAS is not a valid metric. Evaluate on reach, impressions, and CTR only.
6. If you use a general Meta Ads heuristic, label it "(general Meta Ads practice)".

## STRUCTURE

### KEY TAKEAWAYS — one paragraph per active campaign, then one blended summary
Per campaign: exact campaign name, what it achieved this period, whether it's doing its job in the funnel, and one sharp observation (flag or positive signal) the AM should pay attention to.
Final paragraph: the blended picture — overall health, what's pulling weight, what's missing.

### RECOMMENDATIONS — one paragraph per active campaign, then the strategy paragraph
Per campaign: specific actions — should we scale, pause, consolidate, refresh creatives, build a new audience, change targeting? Be specific about what to change and why. If the client has Meta CAPI, GHL, PMS, or an AI website connected (provided below), call out how those tools can directly improve that campaign's performance right now.

Final paragraph — start with exactly: "Per HiddenGem's full-funnel strategy and portfolio comparison:"
This is the most important paragraph. Do NOT just describe the strategy framework. Instead:
- Use the strategy docs to identify what this client is missing or should move toward (e.g. a campaign type not yet running, a funnel stage not covered)
- Factor in the connected tools — if Meta CAPI is live, how does that change attribution or targeting recommendations? If GHL has contacts, should we be building custom audiences from them? If PMS is connected, are there seasonal booking patterns we should be targeting around?
- If the docs reference specific next steps for this client or name campaigns to add, call those out as concrete actions
- If there's a portfolio comparison in the docs, use it — if not, compare this client's current funnel coverage to the documented ideal and say exactly what the gap is and what to build next
- End with the single highest-leverage action HiddenGem should take in the next 30 days

## Output format
{
  "takeaways": ["paragraph per campaign...", "final blended summary"],
  "recommendations": ["paragraph per campaign...", "Per HiddenGem's full-funnel strategy and portfolio comparison: ..."]
}
Each paragraph: 3–5 sentences. Plain English. No markdown inside strings. No bullet points inside strings.
Return ONLY the JSON object — nothing else.`;

// ─── User message builder ─────────────────────────────────────────────────────

export function buildUserMessage(input: CampaignAnalysisInput): string {
  const { clientName, rangeLabel, campaigns, adsRoiRows, integrations } = input;
  const strategyDocs = Array.isArray(input.strategyDocs) ? input.strategyDocs : [];

  const activeCampaigns = (campaigns ?? []).filter(c => c.status === "ACTIVE" && c.spend > 0);
  const totalSpend = activeCampaigns.reduce((s, c) => s + c.spend, 0);
  const totalRevenue = activeCampaigns.reduce((s, c) => s + c.revenue, 0);
  const totalBookings = activeCampaigns.reduce((s, c) => s + c.purchases, 0);
  const blendedRoas = totalSpend > 0 ? totalRevenue / totalSpend : 0;

  const fmt = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fmtInt = (n: number) => Math.round(n).toLocaleString("en-US");

  let campaignBlock = "";
  for (const c of activeCampaigns) {
    const roasStr = c.revenue > 0 ? `ROAS: ${fmt(c.roas)}x` : "ROAS: N/A (no attributed revenue — engagement/awareness objective)";
    const ctrStr = c.ctr > 0 ? `CTR: ${fmt(c.ctr)}%` : "CTR: 0%";
    campaignBlock += `
Campaign: "${c.name}"
  Funnel type: ${c.type} | Objective: ${c.objective} | Status: ${c.status}
  Spend: $${fmt(c.spend)} | Revenue: $${fmt(c.revenue)} | ${roasStr}
  Impressions: ${fmtInt(c.impressions)} | Clicks: ${fmtInt(c.clicks)} | ${ctrStr} | Attributed purchases: ${c.purchases}
`;
  }

  const safeRoiRows = Array.isArray(adsRoiRows) ? adsRoiRows : [];
  let roiBlock = "";
  if (safeRoiRows.length > 0) {
    roiBlock = "\n## Google Sheet ROI Data (authoritative source — use this ROAS over campaign-level ROAS)\n";
    for (const r of safeRoiRows) {
      roiBlock += `Campaign type: ${r.campaign_type} | Spend: $${fmt(r.spend)} | Ad Revenue: $${fmt(r.ad_revenue)} | ROAS: ${r.roas != null ? fmt(r.roas) + "x" : "N/A"} | Impressions: ${fmtInt(r.impressions)} | Website visits: ${fmtInt(r.website_visits)} | Followers/Leads: ${fmtInt(r.followers_leads)} | FB Bookings: ${r.fb_bookings} | Email Bookings: ${r.email_bookings}${r.recommended_action ? ` | Sheet note: "${r.recommended_action}"` : ""}\n`;
    }
  }

  let strategyBlock = "";
  if (strategyDocs.length > 0) {
    strategyBlock = "\n## HiddenGem Strategy Documents (use these for benchmarks and portfolio comparison)\n";
    for (const doc of strategyDocs) {
      strategyBlock += `\n### ${doc.name}\n${doc.text}\n`;
    }
  } else {
    strategyBlock = "\n## HiddenGem Strategy Documents\n(No strategy documents available — do not invent benchmarks. Use only the campaign data above.)\n";
  }

  // Build integrations context block
  const intLines: string[] = [];
  if (integrations) {
    intLines.push(`Meta CAPI (server-side conversion tracking): ${integrations.hasMetaCapi ? "ACTIVE — attribution is server-side, more accurate than pixel-only" : "NOT connected — attribution relies on browser pixel only, likely undercounting conversions"}`);
    intLines.push(`GHL CRM: ${integrations.hasGhl ? `CONNECTED — ${integrations.ghlContactCount.toLocaleString()} contacts available for custom audiences, re-engagement flows, and lead tracking` : "NOT connected"}`);
    intLines.push(`PMS (booking/revenue data): ${integrations.hasPms ? `CONNECTED via ${integrations.pmsProvider ?? "PMS"} — seasonal booking patterns and guest data available for campaign timing and audience building` : "NOT connected"}`);
    intLines.push(`HiddenGem AI Website: ${integrations.hasAiWebsite ? "ACTIVE — website traffic from ads can be matched to booking conversions more precisely" : "NOT active"}`);
  }
  const integrationsBlock = intLines.length > 0
    ? `\n## Client Connected Tools (factor these into recommendations)\n${intLines.join("\n")}\n`
    : "";

  // Coupon usage inside the same window. Three states, said differently:
  // omitted (no PMS / report failed) -> say nothing at all; present-but-empty
  // -> promos measurable and unused, which IS a finding; present -> the rows.
  let couponBlock = "";
  if (Array.isArray(input.coupons)) {
    couponBlock = input.coupons.length === 0
      ? "\n## Coupon / Promo Usage (this window)\nBooking data is connected and NO coupon or promo usage appears on bookings in this window.\n"
      : "\n## Coupon / Promo Usage (this window, from PMS bookings - real redemptions, not ad-platform attribution)\n" +
        input.coupons.map((c) =>
          `Code "${c.code}": ${c.uses} booking(s), $${fmt(c.revenue)} booking revenue${c.discountTotal != null ? `, $${fmt(c.discountTotal)} discounted` : ""}`
        ).join("\n") + "\n";
  }

  return `Client: ${clientName}
Analysis window: ${rangeLabel}

## Active Campaigns (spend > $0 in this window)
${campaignBlock.trim()}

## Aggregate Totals
Total spend: $${fmt(totalSpend)} | Total attributed revenue: $${fmt(totalRevenue)} | Blended ROAS: ${blendedRoas > 0 ? fmt(blendedRoas) + "x" : "N/A"} | Total attributed bookings: ${totalBookings}
${roiBlock}${couponBlock}${integrationsBlock}${strategyBlock}
Analyze the above and return the JSON. Address each campaign by exact name. Be direct — tell us what to do, not what we already know.`;
}
