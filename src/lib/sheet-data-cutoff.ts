// Google-Sheet-sourced data (email_campaigns, monthly_performance, ads_roi) is
// manually maintained and lags for the in-progress month, so we never surface
// the current month anywhere - the latest visible period is last month.
//
// Apply to every read of those tables:
//   .lt("date_sent", sheetDataCutoff())     // email_campaigns
//   .lt("month_date", sheetDataCutoff())    // monthly_performance
//   .lt("month", sheetDataCutoff())         // ads_roi
// or, for readers that fetch-then-filter in JS, drop rows whose date >= cutoff.
//
// Returns the first day of the current month (UTC) as "YYYY-MM-DD". Any row
// strictly before this is in a completed month. Dynamic: the cap advances on
// its own as the calendar rolls over (Aug 1 reveals July, etc.).
export function sheetDataCutoff(now: Date = new Date()): string {
  const first = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  return first.toISOString().slice(0, 10);
}
