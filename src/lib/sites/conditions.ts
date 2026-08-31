// WHEN A SITE COUNTS AS RED, and how long it has to stay that way.
//
// Lifted out of the scheduled function so the rule can be proved directly
// (scripts/site-price-check-proof.ts). A copy of this logic inside a test
// would prove nothing about what actually runs at 30-minute intervals.
import type { SiteProbe } from "./collector";

export type PrevSnapshot = {
  http_status: number | null;
  booking_flow: string | null;
  money_flow: string | null;
  stripe_webhook: string | null;
  pms_webhook: string | null;
  db_status: string | null;
  price_check: string | null;
} | null;

/** Red conditions for a snapshot. Stable keys - the dedupe compares sets.
 *  Volatile conditions (unreachable, broken flows) must hold on TWO
 *  consecutive checks before they count - a single cold-start blip never
 *  produces a red-then-recovered message pair. */
export function redConditions(p: SiteProbe, deployState: string, prev: PrevSnapshot, dbStatus: string | null): string[] {
  const c: string[] = [];
  const downNow = !p.httpStatus || p.httpStatus >= 500;
  const downPrev = prev ? !prev.http_status || prev.http_status >= 500 : false;
  if (downNow && downPrev) c.push("site unreachable");
  // Volatile-confirmed like the flows: brief COMING_UP restarts never page.
  const dbBadNow = dbStatus !== null && dbStatus !== "ACTIVE_HEALTHY";
  const dbBadPrev = prev?.db_status != null && prev.db_status !== "ACTIVE_HEALTHY";
  if (dbBadNow && dbBadPrev) c.push(`database ${String(dbStatus).toLowerCase().replace(/_/g, " ")}`);
  if (deployState === "error") c.push("deploy failed");
  if (p.sslDaysLeft !== null && p.sslDaysLeft <= 14) c.push(`SSL expires in ${p.sslDaysLeft}d`);
  if (p.domainDaysLeft !== null && p.domainDaysLeft <= 30) c.push(`domain expires in ${p.domainDaysLeft}d`);
  if (p.bookingFlow === "broken" && prev?.booking_flow === "broken") c.push("booking flow broken");
  if (p.moneyFlow === "broken" && prev?.money_flow === "broken") c.push("money flow broken");
  if (p.stripeWebhook === "broken" && prev?.stripe_webhook === "broken") c.push("Stripe webhook broken");
  if (p.pmsWebhook === "broken" && prev?.pms_webhook === "broken") c.push("PMS webhook broken");
  // THE ONE A GUEST SEES FIRST. Same two-run rule as the flows above, because
  // a PMS hiccup on a single 30-minute check is not worth a message; two in a
  // row is an hour of visitors being told to send an enquiry instead of
  // booking. Only "unpriced" ever reaches here - not_configured and
  // not_checked mean nobody asked, and silence is the honest answer to that.
  if (p.priceCheck.state === "unpriced" && prev?.price_check === "unpriced") c.push("quotes not pricing");
  return c;
}
