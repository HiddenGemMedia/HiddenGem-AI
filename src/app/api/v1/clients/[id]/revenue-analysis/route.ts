import { NextRequest, NextResponse } from "next/server";
import Anthropic from "@anthropic-ai/sdk";
import { getDirectiveSection } from "@/lib/anthropic/response-directive";
import { getServiceClient } from "@/lib/supabase/service";
import { getRevenueSignal } from "@/lib/revenue/signal-service";
import { cachedJson, revAnalysisCacheKey } from "@/lib/data-cache";

// Jarvis's read of the weekly Revenue Intelligence verdict, written for the Revenue
// Intelligence page. Grounded EXCLUSIVELY in the snapshot numbers we hand it -
// same zero-hallucination rule as the chat. Cached ~24h per tenant and
// invalidated by the Monday snapshot cron, so the LLM runs roughly once per
// client per week regardless of page traffic.

export const runtime = "edge"; // LLM call needs more than the 10s node default
const ANALYSIS_TTL_SECONDS = 24 * 60 * 60;

function isDashboard(req: NextRequest) {
  return req.headers.get("X-Dashboard-Session") === "1";
}

type Analysis = {
  headline: string;
  narrative: string;
  actions: Array<{ title: string; detail: string }>;
  watch: string;
};

function parseAnalysis(text: string): Analysis | null {
  try {
    const cleaned = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
    const j = JSON.parse(cleaned) as Partial<Analysis>;
    if (!j.headline || !j.narrative) return null;
    return {
      headline: String(j.headline),
      narrative: String(j.narrative),
      actions: Array.isArray(j.actions)
        ? j.actions.slice(0, 3).map((a) => ({ title: String(a?.title ?? ""), detail: String(a?.detail ?? "") })).filter((a) => a.title)
        : [],
      watch: String(j.watch ?? ""),
    };
  } catch {
    return null;
  }
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  if (!isDashboard(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;

  try {
    const { value, cache } = await cachedJson(revAnalysisCacheKey(id), ANALYSIS_TTL_SECONDS, async () => {
      const db = getServiceClient();

      const [{ data: tenant }, { data: snaps }, signal] = await Promise.all([
        db.from("tenants").select("name").eq("id", id).maybeSingle(),
        db.from("revenue_snapshots")
          .select("week_start, reconstructed, occ_0_30, occ_31_60, occ_61_90, open_nights_0_30, open_nights_31_60, open_nights_61_90, pickup_bookings_7d, pickup_nights_7d, lead_share_0_30, lead_share_31_60, lead_share_61_90, realized_adr, avg_booking_value, direct_share_pct, alos, cancellations_fwd, meta_spend_7d, meta_purchases_7d, cpb, cpb_pct_abv, meta_cpm_7d, meta_ctr_7d, meta_frequency_7d, coupon_share_pct")
          .eq("tenant_id", id)
          .order("week_start", { ascending: true })
          .limit(8),
        getRevenueSignal(id),
      ]);

      if (!snaps?.length) return { analysis: null as Analysis | null, reason: "no snapshots yet" };

      const anthropic = new Anthropic({
    apiKey: process.env.ANTHROPIC_API_KEY,
    // The SDK's default is a 10-MINUTE timeout with retries, which is far
    // outside this route's own budget: the platform would kill the invocation
    // long first and the caller would get nothing to explain it. One attempt,
    // ending just inside the route's limit, so a stalled model surfaces as an
    // error this route wrote rather than as a dead request.
    timeout: 55_000,
    maxRetries: 0,
  });
      const directiveSuffix = await getDirectiveSection();
      const message = await anthropic.messages.create({
        model: process.env.CLAUDE_MODEL ?? "claude-opus-5",
        max_tokens: 900,
        system: directiveSuffix + `You are Jarvis, the Marketing Analyst built into HiddenGem AI, managed by HiddenGem Media. You write a short weekly revenue read for the internal team.

HARD RULES:
- Use ONLY the numbers provided. Never invent, extrapolate to unstated dates, or cite outside benchmarks.
- Weeks marked reconstructed:true are backfilled estimates (history rebuilt from booking timestamps): their forward occupancy runs slightly LOW and their cancellations_fwd is null by design. Treat trends built on them as directional, say so when they anchor a conclusion, and never present a reconstructed week as a live measurement.
- Reference the operating bands: marketing cost target 10% of booking value, ceiling 15%.
- Occupancy windows are forward-looking (next 0-30 / 31-60 / 61-90 days). Lead shares describe bookings created in the last 28 days. Meta metrics cover the last 7 days.
- If there is only one snapshot, say plainly that trend calls need three weeks, and describe the starting position instead. Do not fake a trend.
- Never recommend changing a price by a specific amount; this tool suggests direction, humans decide.
- Voice: direct, concrete, no filler, no em dashes (use hyphens).

Respond with PURE JSON, no code fences:
{"headline": "<=12 words", "narrative": "<=110 words, plain prose", "actions": [{"title": "<=6 words", "detail": "<=25 words"}] (max 3), "watch": "<=25 words, the one number to watch next week"}`,
        messages: [{
          role: "user",
          content: `Client: ${tenant?.name ?? "this client"}
Weekly snapshots (oldest first):
${JSON.stringify(snaps)}

Rule-based signal verdict this week:
${JSON.stringify(signal)}`,
        }],
      });

      const text = message.content[0]?.type === "text" ? message.content[0].text : "";
      const analysis = parseAnalysis(text);
      return {
        analysis,
        weekStart: snaps[snaps.length - 1].week_start,
        weeksOfHistory: snaps.length,
      };
    });

    return NextResponse.json(value, { headers: { "X-Data-Cache": cache, "Cache-Control": "no-store" } });
  } catch (e) {
    // Fail soft: the page renders fine without the analysis card.
    console.error("[revenue-analysis]", e instanceof Error ? e.message : e);
    return NextResponse.json({ analysis: null }, { headers: { "Cache-Control": "no-store" } });
  }
}
