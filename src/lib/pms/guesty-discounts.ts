// The Guesty discount rule, in a module with NO IMPORTS AT ALL.
//
// WHY IT IS NOT IN guesty.ts. src/lib/revenue/coupons.ts has to apply the same
// rule, and coupons.ts is reached by two EDGE routes
// (clients/[id]/revenue-analysis and clients/[id]/campaigns-analysis). Importing
// it from guesty.ts pulls in token-cache.ts, which imports node's "crypto", and
// the Edge runtime has no such module - the build reports "Ecmascript file had
// an error" with that exact import trace. Splitting the rule out keeps ONE home
// for it without dragging the whole Guesty adapter, its OAuth token cache and
// node crypto behind it.
//
// guesty.ts re-exports everything here, so existing importers are unaffected.

export type GuestyDiscount = {
  /** The coupon's NAME, as Guesty's invoice line calls it. */
  title: string;
  /**
   * The redeemable CODE a guest actually types, when the line has one.
   *
   * THIS FIELD EXISTS BECAUSE title IS THE NAME, NOT THE CODE. The original
   * note here claimed "a coupon CODE arrives as type DISCOUNT with the code as
   * its title (VIP100)". That is true only when somebody happened to name the
   * coupon after its code. Shawal reported the reports showing names on 26 Aug
   * 2026, and a sweep of six live Guesty accounts over Sep 2025 - Dec 2026
   * settled it: the code is `description`, and title is the display name.
   *
   *     name "Welcome Incentive- Hidden Gem"  ->  code "WELCOME100"
   *     name "First Stay Incentive"           ->  code "WELCOME10"
   *     name "Duble Wedding Discount"         ->  code "DUBLE10"
   *     name "10% off - TTE, PP, & GSC for HGM" -> code "WELCOMEBACK10"
   *     name "Josh"                           ->  code "JOSHFAM"
   *
   * Null when the line carries no description, which in that same sweep was
   * every AFWD row, every channel PROMOTION (Airbnb's "Early bird", "Last
   * minute", "Seasonal discount") and Guesty's own built-in "Weekly discount" /
   * "Monthly discount". Those genuinely have no code, and a reader must fall
   * back to the name rather than invent one.
   *
   * The one shape worth knowing: for manually created PROMOTIONs Guesty copies
   * the name into description verbatim ("Weekly 10% Discount"), so code and
   * title are the same string and preferring code changes nothing.
   */
  code: string | null;
  type: string;
  amount: number;
};

/**
 * Coupons and promotions, distilled from a reservation's money object before
 * GUESTY_RAWDATA_DROP_KEYS drops it. Guesty puts them in money.invoiceItems as
 * typed line items: a redeemed coupon arrives as type "DISCOUNT" carrying both
 * a name (title) and its code (description), automatic promotions as type
 * "PROMOTION" ("Last minute", "Early bird", "Member Price"), and length-of-stay
 * discounts as type "AFWD". Keeping name/code/type/amount is what lets
 * getCouponReport grow a guesty arm exactly like the hospitable one, at no
 * extra API call: money already rides every sync.
 *
 * Named and exported rather than left inline so the rule has ONE home. The
 * historical backfill (scripts/guesty-coupon-backfill.ts) reaches it through
 * fetchBookings rather than re-deriving discounts from its own copy: two copies
 * would let backfilled months disagree with live-synced ones about what counts
 * as a coupon, and that disagreement would only ever surface as a quiet gap in
 * a client's report.
 */
export function guestyDiscountsFromMoney(money: Record<string, unknown>): GuestyDiscount[] {
  const invoiceItems = Array.isArray(money?.invoiceItems)
    ? (money.invoiceItems as Array<Record<string, unknown>>)
    : [];
  return invoiceItems
    .filter((it) => {
      const type = String(it.type ?? it.normalType ?? "").toUpperCase();
      return type === "DISCOUNT" || type === "PROMOTION" || type === "COUPON" || type === "AFWD";
    })
    .map((it) => {
      // Trimmed because live data carries at least one code with a trailing
      // space ("MN Promo "), and an untrimmed key would rank as its own coupon.
      const code = it.description == null ? "" : String(it.description).trim().slice(0, 120);
      return {
        title: String(it.title ?? "").slice(0, 120),
        code: code === "" ? null : code,
        type: String(it.type ?? it.normalType ?? "").toUpperCase(),
        amount: Number(it.amount ?? 0),
      };
    })
    .filter((it) => it.title !== "" || it.code !== null);
}

/** What a reader should show for one Guesty discount line: the redeemable code
 *  when there is one, the display name when there is not. The single place that
 *  rule lives, so the dashboard, the ROI export, the GHL push and Jarvis cannot
 *  drift apart on it. */
export function guestyDiscountLabel(d: { code?: string | null; title?: string | null }): string {
  const code = typeof d.code === "string" ? d.code.trim() : "";
  if (code !== "") return code;
  return typeof d.title === "string" ? d.title.trim() : "";
}
