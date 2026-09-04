import type { PMSProvider } from "./adapter";

/**
 * PMS reporting rules, transcribed from the team's "PMS Reporting" sheet.
 *
 * The sheet (Google Sheet "PMS Reporting", owner Makenna Moran, 27 Aug 2026):
 *   https://docs.google.com/spreadsheets/d/1QKJ25NKCJK07d8Bu1EvQD5ccqQWqPmbsze3U9vDlTBg
 *
 * It is how account managers pull DIRECT booking revenue per client by hand:
 * for each PMS, which date to window on, which revenue field to sum, which
 * statuses count and which channel labels are direct. The platform's
 * dashboards must land on the same numbers, so this file records the sheet's
 * rule per provider as documentation-as-code. The adapters in
 * src/lib/pms/<provider>.ts and the shared readers must agree with it; when
 * the sheet changes, change this file and the adapter in the same commit.
 *
 * Where each rule is actually enforced:
 *   - date basis: pms_bookings.booked_at (reservation created / booked-on),
 *     falling back to check_in only when booked_at is null. Never the stay
 *     date for a revenue figure over a period.
 *   - statuses: REVENUE_STATUSES in ./statuses.ts. Each adapter's STATUS_MAP
 *     folds the raw values listed here into that allowlist.
 *   - direct channels: classifyChannel / isDirectPlatform in
 *     src/lib/meta/direct-booking-platforms.ts. The platform rule is "anything
 *     that is not an OTA is direct"; the directChannels lists below are the
 *     sheet's own allowlists, kept so a reader can see the two agree. They
 *     are informational, classifyChannel is the check that runs.
 *   - property subset: resolvePropertyIds in ./property-filter.ts for tenants
 *     that share one PMS account.
 *
 * Keep this file dependency-free (types only) so Jarvis tools and scripts can
 * import it without pulling in fetch code.
 */

/** The sheet windows every PMS on the booked-on date. */
export type ReportingDateBasis = "booked";

export type PMSReportingRule = {
  /** Which date a revenue figure over a period is windowed on. */
  dateBasis: ReportingDateBasis;
  /** The upstream field the adapter stores into pms_bookings.total_revenue,
   *  and the label the sheet uses for the same figure. Null when the sheet
   *  does not name one or nothing syncs for the provider. */
  revenueField: { upstream: string | null; sheetLabel: string | null };
  /** Raw upstream statuses the sheet counts (spelled as the sheet has them).
   *  Empty when the sheet does not name statuses for the PMS. */
  statusesCounted: string[];
  /** The sheet's direct-channel allowlist for this PMS. Informational:
   *  classifyChannel() is the enforced rule. Empty when the sheet has none. */
  directChannels: string[];
  /** Caveats a reader comparing sheet to dashboard needs to know. */
  notes: string[];
};

/**
 * Keyed by PMSProvider; providers the sheet does not cover (igms, smoobu,
 * beds24, openhotel, streamline, liverez, track, custom) are absent and get
 * the platform defaults described above.
 */
export const PMS_REPORTING_RULES: Partial<Record<PMSProvider, PMSReportingRule>> = {
  guesty: {
    dateBasis: "booked",
    revenueField: { upstream: "money.hostPayout", sheetLabel: "Total Payout" },
    statusesCounted: ["Confirmed"],
    directChannels: ["BE-API", "Direct", "Manual", "manual", "website"],
    notes: [
      "Adapter falls back through money.ownerRevenue, totalPaid, netIncome, fareAccommodation and totalRevenue when hostPayout is absent.",
      "Shared-account tenants (Paradise Pointe, Stay Saluda, Treetop Escapes) carry the whole Guesty account; the property subset comes from tenants.pms_included_property_ids via resolvePropertyIds.",
    ],
  },
  hostaway: {
    dateBasis: "booked",
    revenueField: { upstream: "totalPrice", sheetLabel: "Total Paid" },
    statusesCounted: ["New", "Modified"],
    directChannels: ["Booking Website", "Hostaway Direct"],
    notes: [
      "The sheet's Total Paid does not exist in the reservation payload. Verified against 3,000 live rows: stored payloads only carry totalPrice, so the platform reports the booking's total price, not cash collected. Deposits still outstanding make the sheet lower than the dashboard for the same window.",
    ],
  },
  hospitable: {
    dateBasis: "booked",
    revenueField: { upstream: "financials.guest.total_price (cents, converted)", sheetLabel: "Total Revenue" },
    statusesCounted: [],
    directChannels: ["Direct"],
    notes: [
      "The sheet does not name statuses for Hospitable; the adapter's STATUS_MAP (accepted, confirmed, booked, new, checked in/out, past) decides.",
      "booked_at comes from booking_date, booked_at, created_at, created or reserved_at, aliased onto rawData.createdAt by the adapter. A <3% tail of old payloads has none and falls back to check_in.",
    ],
  },
  ownerrez: {
    dateBasis: "booked",
    revenueField: { upstream: "total_amount", sheetLabel: "Total" },
    statusesCounted: ["Confirmed"],
    directChannels: ["Website", "None"],
    notes: [
      "\"None\" on the sheet is a booking with no listing_site; classifyChannel treats an empty channel as direct, so the two agree.",
      "Adapter STATUS_MAP also counts active, Booked and Closed as confirmed.",
    ],
  },
  uplisting: {
    dateBasis: "booked",
    revenueField: { upstream: "gross_revenue", sheetLabel: "Gross Revenue" },
    statusesCounted: ["Confirmed", "needs check-in", "needs check out", "checked in", "checked out"],
    directChannels: ["Booking site Uplisting"],
    notes: [
      "gross_revenue is present on 907 of 907 live rows (avg 2566.86). The adapter used to prefer total_payout (avg 2266.34, host side after channel fees); switched 2026-09-03 and backfilled by migration 00095.",
      "needs_check_in maps to confirmed and needs_check_out to checked_in as of 2026-09-03; earlier rows stored the raw names and were invisible to every revenue reader.",
      "Adapter trusts Uplisting's explicit `direct` boolean over the channel label.",
    ],
  },
  lodgify: {
    dateBasis: "booked",
    revenueField: { upstream: "total_amount (then totalAmount, totalPrice, price)", sheetLabel: "Total Amount" },
    statusesCounted: ["Booked"],
    directChannels: ["Website", "Manual"],
    notes: [
      "One Lodgify client (Hiawassee Glamping). The v2 bookings payload shape has not been captured in this repo, so the adapter reads both camelCase (totalAmount, propertyId) and snake_case (total_amount, property_id) spellings.",
      "Booking-created date is aliased onto rawData.createdAt from created_at, date_created or DateCreated, whichever the payload carries.",
    ],
  },
  cloudbeds: {
    dateBasis: "booked",
    revenueField: { upstream: "total", sheetLabel: "Total" },
    statusesCounted: ["Confirmed"],
    directChannels: [],
    notes: [
      "The sheet lists no channel allowlist for CloudBeds; classifyChannel runs on sourceName.",
      "Adapter also counts checked_in and checked_out; not_confirmed is an inquiry.",
    ],
  },
  hostfully: {
    dateBasis: "booked",
    revenueField: { upstream: "totalGuestPayment (then totalPrice, total, totalAmount)", sheetLabel: "Total" },
    statusesCounted: [],
    directChannels: [],
    notes: [
      "The sheet does not name statuses or channels for Hostfully; the adapter counts BOOKED, CHECKED_IN, CHECKED_OUT and CLOSED.",
      "Hostfully's DIRECT_AIRBNB channel label is an OTA booking despite the prefix; classifyChannel catches it on the airbnb fragment.",
    ],
  },
  newbook: {
    dateBasis: "booked",
    revenueField: { upstream: "total", sheetLabel: null },
    statusesCounted: [],
    directChannels: ["Instagram", "None", "Facebook", "Other"],
    notes: [
      "The sheet does not name a revenue field or statuses for Newbook; the adapter stores total and counts Confirmed, Unconfirmed (a real held booking, Newbook confirms on payment), Arrived and Departed.",
    ],
  },
  resnexus: {
    dateBasis: "booked",
    revenueField: { upstream: null, sheetLabel: null },
    statusesCounted: [],
    directChannels: ["Booked online", "phone"],
    notes: [
      "The adapter is a registered stub (src/lib/pms/resnexus.ts): ResNexus exposes no public API beyond the partner-gated Availability Exchange, so nothing syncs and the platform cannot reproduce this client's sheet figures yet.",
    ],
  },
};

/**
 * PMSs that appear on the sheet but have no adapter and no PMSProvider value.
 * Their clients' figures exist only in the sheet.
 */
export const SHEET_PROVIDERS_WITHOUT_ADAPTER: { name: string; note: string }[] = [
  { name: "Arctic", note: "No adapter and no PMSProvider value; the sheet is the only source for that client." },
];

/** One-line human summary of a provider's sheet rule, for Jarvis and tooling. */
export function describeReportingRule(provider: PMSProvider): string {
  const rule = PMS_REPORTING_RULES[provider];
  if (!rule) {
    return `${provider}: not on the PMS Reporting sheet; platform defaults apply (booked-on date, REVENUE_STATUSES, non-OTA channels are direct).`;
  }
  const revenue = rule.revenueField.upstream
    ? `${rule.revenueField.sheetLabel ?? rule.revenueField.upstream} (adapter field: ${rule.revenueField.upstream})`
    : "none (nothing syncs)";
  const statuses = rule.statusesCounted.length ? rule.statusesCounted.join(", ") : "not named on the sheet";
  const channels = rule.directChannels.length ? rule.directChannels.join(", ") : "not named on the sheet";
  return `${provider}: revenue = ${revenue}; windowed on the booked-on date; statuses counted: ${statuses}; direct channels per sheet: ${channels}.`;
}
