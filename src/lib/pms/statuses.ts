/**
 * Canonical PMS booking status sets, shared by the dashboard APIs and the
 * Jarvis tools so every surface agrees on which bookings are real stays.
 *
 * Production statuses observed (2026-06): confirmed, inquiry, cancelled,
 * closed, blocked, ignored, inquiryNotPossible, inquiryPreapproved, expired,
 * pending. Dead inquiries and expired/pending requests carry quote amounts in
 * total_revenue, and blocked/ignored rows are zero-revenue owner blocks - so
 * analytics must allowlist real stays instead of blocklisting cancellations.
 *
 * Source of the allowlist: the team's "PMS Reporting" Google Sheet (owner
 * Makenna Moran, 27 Aug 2026), which records per PMS the raw statuses an
 * account manager counts when pulling direct revenue by hand: Guesty
 * Confirmed; Hostaway New and Modified; Uplisting Confirmed, needs check-in,
 * needs check out, checked in, checked out; CloudBeds Confirmed; Lodgify
 * Booked; OwnerRez Confirmed. Each adapter's STATUS_MAP folds those raw values
 * into the list below, and src/lib/pms/reporting-rules.ts records the sheet's
 * rule per provider so the two can be checked against each other.
 *
 * Uplisting additions (2026-09-03): the adapter now maps needs_check_in to
 * "confirmed" and needs_check_out to "checked_in". Before that the raw names
 * were stored verbatim (6 and 347 rows) and never matched this allowlist, so
 * the sheet counted stays the dashboards left out. Migration
 * 00095_pms_reporting_sheet_parity rewrites the stored rows.
 */

// Real stays: earn revenue and count toward nights/ADR/occupancy.
// "closed" = rows synced before the Guesty/Hostfully adapters started mapping
// that provider status to "confirmed"; semantically the same as confirmed.
// All values are lowercase, matching how every current provider stores them.
export const REVENUE_STATUSES: string[] = [
  "confirmed",
  "checked_in",
  "checked_out",
  "closed",
  "booked",
  "reserved",
];

const REVENUE_STATUS_SET = new Set(REVENUE_STATUSES);

// Statuses that make a date unavailable on the calendar: current/upcoming
// real stays plus owner blocks. "checked_out" excluded - the guest left.
export const CALENDAR_BLOCKING_STATUSES: string[] = [
  "confirmed",
  "checked_in",
  "closed",
  "booked",
  "reserved",
  "blocked",
];

export function isRevenueStatus(status: string | null | undefined): boolean {
  return REVENUE_STATUS_SET.has((status ?? "").toLowerCase());
}

// Refund/adjustment entries can sync as confirmed bookings with negative
// total_revenue (observed 2026-06: 7 rows, largest -$4,154.09). Floor them at 0
// in revenue/ADR aggregations so they don't subtract from totals or distort
// per-night rates; the raw value stays stored on the booking row.
export function clampBookingRevenue(totalRevenue: number | null | undefined): number {
  return Math.max(totalRevenue ?? 0, 0);
}
