/**
 * Test sends, and how to keep them out of reported email metrics.
 *
 * Before a campaign goes to a client's list, the team sends it to themselves
 * first. Those land in the same tables as real campaigns, and they are always
 * opened (the tester opens their own email), so each one contributes a 100%
 * open rate to the averages. Measured against production on 9 Sep 2026:
 * 17 such rows, every one of them audience_size = 1 AND open_rate = 100, all
 * on Asheville River Cabins, several sharing a subject line and a send date -
 * the signature of repeated test sends before one real send.
 *
 * They matter more than 17 rows suggests, because the dashboards average
 * open rate per CAMPAIGN, unweighted: a 1-recipient test counts the same as a
 * 7,431-recipient send.
 *
 * The rule is audience <= 1, and only that:
 *   - audience_size = 1 is the test signature above.
 *   - audience_size = 0 is a send to nobody; there is no rate to report.
 *   - audience_size IS NULL means the size was never recorded, which is NOT a
 *     test send. Those rows are KEPT. A bare `.gt("audience_size", 1)` drops
 *     them silently, because SQL comparisons against NULL are never true -
 *     hence the explicit two-arm filter below.
 *   - Small-but-real lists are untouched. The 6-20 bucket holds 8 campaigns
 *     across 7 clients averaging 50% open, which is ordinary performance, so
 *     the threshold deliberately stops at 1 rather than reaching for them.
 *
 * Filtering happens on READ, never in the sync. The raw rows stay in the
 * table so this stays reversible and the sync has no opinion about which
 * sends "count".
 */
import type { PostgrestFilterBuilder } from "@supabase/postgrest-js";

/** Largest audience still considered a test send rather than a real campaign. */
export const TEST_SEND_MAX_AUDIENCE = 1;

/**
 * PostgREST filter string that drops test sends while keeping rows whose
 * audience was never recorded. Apply with `.or(...)`:
 *
 *   query.or(EXCLUDE_TEST_SENDS_FILTER)
 */
export const EXCLUDE_TEST_SENDS_FILTER =
  `audience_size.is.null,audience_size.gt.${TEST_SEND_MAX_AUDIENCE}`;

/** Apply the filter to a Supabase query builder. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function excludeTestSends<T extends PostgrestFilterBuilder<any, any, any, any, any>>(q: T): T {
  return q.or(EXCLUDE_TEST_SENDS_FILTER) as T;
}

/**
 * JS-side equivalent, for rows already in memory (a merged sheet+GHL list, or
 * a payload that was fetched before this rule existed). Same semantics as the
 * SQL filter: unknown audience is kept.
 */
export function isTestSend(row: { audience_size?: number | null } | { sent?: number | null }): boolean {
  const size =
    "audience_size" in row ? row.audience_size :
    "sent" in row ? row.sent : null;
  if (size == null) return false; // unknown audience is not a test send
  return size <= TEST_SEND_MAX_AUDIENCE;
}
