import { getServiceClient } from "@/lib/supabase/service";
import { sheetDataCutoff } from "@/lib/sheet-data-cutoff";
import { EXCLUDE_TEST_SENDS_FILTER } from "@/lib/email/test-sends";

export const getEmailPerformanceTool = {
  name: "get_email_performance",
  description:
    "Retrieve email campaign performance data: open rates, click-through rates (CTR), send counts, segments, and subject lines. Use for questions about email marketing results, best-performing campaigns, audience engagement, or email strategy.",
  input_schema: {
    type: "object" as const,
    properties: {
      limit: {
        type: "number",
        description: "Max campaigns to return (default 20, max 100)",
      },
      sort_by: {
        type: "string",
        enum: ["date", "open_rate", "ctr"],
        description: "Sort by date (newest first), open rate, or CTR (default: date)",
      },
      segment: {
        type: "string",
        description: "Filter by audience segment name (optional)",
      },
    },
    required: [],
  },
};

export async function executeGetEmailPerformance(
  tenantId: string,
  input: { limit?: number; sort_by?: "date" | "open_rate" | "ctr"; segment?: string }
) {
  const db = getServiceClient();
  const limit = Math.min(input.limit ?? 20, 100);

  const sortField = input.sort_by === "open_rate" ? "open_rate"
    : input.sort_by === "ctr" ? "ctr"
    : "date_sent";

  let query = db
    .from("email_campaigns")
    .select("date_sent, subject_line, audience_segment, audience_size, open_rate, ctr, ctor")
    .eq("tenant_id", tenantId)
    .lt("date_sent", sheetDataCutoff()) // sheet data: never show the in-progress month
    .or(EXCLUDE_TEST_SENDS_FILTER)       // team test sends are not campaigns
    .order(sortField, { ascending: false })
    .limit(limit);

  if (input.segment) query = query.ilike("audience_segment", `%${input.segment}%`);

  const { data: campaigns, error } = await query;
  if (error) throw new Error(error.message);

  if (!campaigns || campaigns.length === 0) {
    return {
      note: "No email campaign data found. Email data is synced from a connected Google Sheet.",
      campaigns: [],
      summary: null,
    };
  }

  const withOpen = campaigns.filter(c => c.open_rate != null);
  const avgOpen = withOpen.length > 0
    ? withOpen.reduce((s, c) => s + Number(c.open_rate), 0) / withOpen.length : 0;
  const avgCtr = campaigns.filter(c => c.ctr != null).length > 0
    ? campaigns.filter(c => c.ctr != null).reduce((s, c) => s + Number(c.ctr), 0) / campaigns.filter(c => c.ctr != null).length : 0;
  const best = [...campaigns].sort((a, b) => Number(b.open_rate ?? 0) - Number(a.open_rate ?? 0))[0];

  return {
    summary: {
      campaigns_returned: campaigns.length,
      avg_open_rate_pct: Math.round(avgOpen * 10) / 10,
      avg_ctr_pct: Math.round(avgCtr * 100) / 100,
      best_subject: best?.subject_line ?? null,
      best_open_rate_pct: best?.open_rate ?? null,
    },
    campaigns: campaigns.map(c => ({
      date: c.date_sent,
      subject: c.subject_line,
      segment: c.audience_segment,
      list_size: c.audience_size,
      open_rate_pct: c.open_rate,
      ctr_pct: c.ctr,
      ctor_pct: c.ctor,
    })),
  };
}
