// Capacity: the weight function. Pure - no I/O, no clock, no database.
//
// What it is for (PLAN 4a): clients are not equivalent, so a client count is not a
// workload. One client with a PMS integration, Meta ads, email and 50 properties is
// not one unit of work. Weight turns a book into a number that can be compared with
// the same person's own history.
//
// Two modes, both built now (PLAN 8b, "build it hidden and let it switch itself on"):
//   proxy - services, portfolio size, tier, business type. Works today.
//   hours - estimated hours per task type, rolled up per client. Works the day
//           Gillian's numbers land, with no deploy.
// Both emit `points` on the SAME scale, because a person's ceiling is calibrated
// from their own history and that history must not change units underneath them.
//
// NOTE: relative imports only inside src/lib/capacity/.

import { WEIGHT_TUNABLES } from "./config";

export type WeightMode = "proxy" | "hours";

/**
 * The INPUTS to the weight function, exported separately from the output on
 * purpose. PLAN 8b: weekly snapshots persist this shape per client per week and
 * never the weight it produced, so the whole history can be recomputed in hours the
 * day the estimates arrive. See WEIGHT_INPUT_FIELDS in config.ts.
 *
 * `tier` is deliberately `unknown`: PLAN 13 records six cells in the sheet's
 * Business Tier column holding dates, plus two bold-formatted zeros. Typing it as
 * number would push the mess one layer out and someone would Number() it.
 */
export type ClientWeightInput = {
  client_id: string;
  /** Count of active services (PMS, GHL, Meta, email...). null means unknown, adds 0. */
  active_services: number | null;
  /** pms_properties count. null means no PMS at all, adds 0. */
  properties: number | null;
  /** Raw Business Tier cell from the CRM sheet. May be a date, a zero, a string. */
  tier: unknown;
  /** Raw Business Type cell from the CRM sheet. */
  business_type: string | null;
  /** Estimated hours of work per week for this client. null until the estimates land. */
  estimated_hours: number | null;
  /** On the sheet's management tab. Drives the client COUNT (PLAN 8c). */
  on_management_tab: boolean;
  /** Has live Asana work assigned to this manager. Drives the LOAD (PLAN 8c). */
  has_live_asana_work: boolean;
};

export type ClientWeight = {
  client_id: string;
  mode: WeightMode;
  /** Load contribution, always on the proxy-point scale, in both modes. */
  points: number;
  /** Estimated hours per week, or null when this client has no estimate. */
  hours: number | null;
  /** True when hours mode had no estimate for this client and used the proxy. */
  fellBackToProxy: boolean;
  /** Counts toward this manager's load (PLAN 8c). */
  countsTowardLoad: boolean;
  /** Counts toward the managed book (sheet only, PLAN 8c). */
  countsTowardClientCount: boolean;
  components: {
    base: number;
    services: number;
    portfolio: number;
    tier: number;
    businessType: number;
  };
  tier: 1 | 2 | 3 | null;
  /** False when the sheet cell was not a tier. Surfaces as data quality, not silence. */
  tierRecognised: boolean;
  /** False when the Business Type value is not in the table. Same reason. */
  businessTypeRecognised: boolean;
};

/**
 * Business Tier from the sheet, or null. Never coerces.
 *
 * The trap this exists for: Number(null) is 0, Number("") is 0, Number(false) is 0,
 * and new Date(...) values arrive as strings that read as plausible until you divide
 * by one. Only a finite 1, 2 or 3 - as a number or as the string form of one - is a
 * tier. Everything else is null, which contributes exactly zero weight and is
 * reported as unrecognised.
 */
export function normalizeTier(raw: unknown): 1 | 2 | 3 | null {
  if (typeof raw === "number") {
    return raw === 1 || raw === 2 || raw === 3 ? raw : null;
  }
  if (typeof raw === "string") {
    const t = raw.trim();
    if (t === "1" || t === "2" || t === "3") return Number(t) as 1 | 2 | 3;
    return null;
  }
  return null;
}

/** Portfolio band points. null, zero, negative or non-finite all contribute 0. */
export function portfolioPoints(properties: number | null | undefined): number {
  if (properties === null || properties === undefined) return 0;
  if (typeof properties !== "number" || !Number.isFinite(properties) || properties <= 0) return 0;
  for (const band of WEIGHT_TUNABLES.portfolioBands) {
    if (band.upTo === null || properties <= band.upTo) return band.points;
  }
  return 0;
}

function servicePoints(activeServices: number | null | undefined): number {
  if (typeof activeServices !== "number" || !Number.isFinite(activeServices) || activeServices <= 0) return 0;
  return activeServices * WEIGHT_TUNABLES.perActiveService;
}

function businessTypeLookup(raw: string | null): { points: number; recognised: boolean } {
  if (typeof raw !== "string") return { points: 0, recognised: false };
  const key = raw.trim().toLowerCase();
  if (key === "") return { points: 0, recognised: false };
  const hit = WEIGHT_TUNABLES.businessTypePoints[key];
  if (typeof hit !== "number" || !Number.isFinite(hit)) return { points: 0, recognised: false };
  return { points: hit, recognised: true };
}

function round2(n: number) { return Math.round(n * 100) / 100; }

/**
 * One client's contribution to a manager's weekly load.
 *
 * Both modes return `points` on the same scale. In hours mode points = hours /
 * hoursPerPoint, and a client with no estimate falls back to its proxy weight rather
 * than contributing nothing, because a silent zero understates load and PLAN 8c is
 * explicit that when sources disagree we err toward showing more load, never less.
 */
export function computeClientWeight(
  input: ClientWeightInput,
  mode: WeightMode = "proxy",
  opts?: { hoursPerPoint?: number },
): ClientWeight {
  const tier = normalizeTier(input.tier);
  const tierRecognised = tier !== null;
  const tierPts = tier === null ? 0 : (WEIGHT_TUNABLES.tierPoints[tier] ?? 0);
  const bt = businessTypeLookup(input.business_type);

  const components = {
    base: WEIGHT_TUNABLES.clientBase,
    services: servicePoints(input.active_services),
    portfolio: portfolioPoints(input.properties),
    tier: tierPts,
    businessType: bt.points,
  };
  const proxyPoints =
    components.base + components.services + components.portfolio + components.tier + components.businessType;

  const hoursPerPoint =
    typeof opts?.hoursPerPoint === "number" && Number.isFinite(opts.hoursPerPoint) && opts.hoursPerPoint > 0
      ? opts.hoursPerPoint
      : WEIGHT_TUNABLES.defaultHoursPerPoint;

  const hasHours =
    typeof input.estimated_hours === "number" &&
    Number.isFinite(input.estimated_hours) &&
    input.estimated_hours > 0;

  let points = proxyPoints;
  let hours: number | null = null;
  let fellBackToProxy = false;

  if (mode === "hours") {
    if (hasHours) {
      hours = input.estimated_hours as number;
      points = hours / hoursPerPoint;
    } else {
      fellBackToProxy = true;
      // Keep the point scale intact and express the fallback in hours too, so a
      // person's hours figure is not quietly missing a client.
      hours = proxyPoints * hoursPerPoint;
    }
  }

  // PLAN 8c: the load counts every client with live Asana work whatever the sheet
  // says; the client count follows the sheet.
  const countsTowardLoad = input.on_management_tab || input.has_live_asana_work;
  const countsTowardClientCount = input.on_management_tab;

  return {
    client_id: input.client_id,
    mode,
    points: countsTowardLoad ? round2(points) : 0,
    hours: hours === null ? null : round2(hours),
    fellBackToProxy,
    countsTowardLoad,
    countsTowardClientCount,
    components: {
      base: round2(components.base),
      services: round2(components.services),
      portfolio: round2(components.portfolio),
      tier: round2(components.tier),
      businessType: round2(components.businessType),
    },
    tier,
    tierRecognised,
    businessTypeRecognised: bt.recognised,
  };
}

export type PersonLoadInput = {
  clients: ClientWeightInput[];
  /**
   * PLAN section 5: the weight an account manager logs for work that never became an
   * Asana task - escalations, calls, firefighting. It feeds the load number and stays
   * visible as its own contribution rather than disappearing into a total.
   */
  unquantifiedWeight?: number | null;
  hoursPerPoint?: number;
};

export type PersonLoad = {
  mode: WeightMode;
  /** Weighted load in points, including unquantified self-reported work. */
  load: number;
  /** Load excluding the self-report, so the board can show both. */
  loadFromClients: number;
  unquantifiedPoints: number;
  /** Estimated hours per week, null in proxy mode. */
  hours: number | null;
  /** The managed book, per the sheet (PLAN 8c). */
  clientCount: number;
  /** Everything carrying load, including clients the sheet does not list. */
  loadClientCount: number;
  /** "6 clients, plus 1 not on the management tab" comes from this. */
  offSheetClientCount: number;
  /** Clients in hours mode with no estimate, which fell back to the proxy. */
  clientsOnProxyFallback: number;
  /** Sheet cells that were not a tier (PLAN 13's six dates). Data quality, visible. */
  clientsWithUnrecognisedTier: number;
  clientsWithUnrecognisedBusinessType: number;
  perClient: ClientWeight[];
};

/** Aggregate one manager's book. Order of clients does not affect the result. */
export function computePersonLoad(input: PersonLoadInput, mode: WeightMode = "proxy"): PersonLoad {
  const perClient = input.clients.map((c) => computeClientWeight(c, mode, { hoursPerPoint: input.hoursPerPoint }));
  const counted = perClient.filter((c) => c.countsTowardLoad);

  const loadFromClients = counted.reduce((s, c) => s + c.points, 0);
  const unquantified =
    typeof input.unquantifiedWeight === "number" && Number.isFinite(input.unquantifiedWeight) && input.unquantifiedWeight > 0
      ? input.unquantifiedWeight
      : 0;

  const hoursPerPoint =
    typeof input.hoursPerPoint === "number" && Number.isFinite(input.hoursPerPoint) && input.hoursPerPoint > 0
      ? input.hoursPerPoint
      : WEIGHT_TUNABLES.defaultHoursPerPoint;

  const hours =
    mode === "hours"
      ? round2(counted.reduce((s, c) => s + (c.hours ?? 0), 0) + unquantified * hoursPerPoint)
      : null;

  return {
    mode,
    load: round2(loadFromClients + unquantified),
    loadFromClients: round2(loadFromClients),
    unquantifiedPoints: round2(unquantified),
    hours,
    clientCount: perClient.filter((c) => c.countsTowardClientCount).length,
    loadClientCount: counted.length,
    offSheetClientCount: perClient.filter((c) => c.countsTowardLoad && !c.countsTowardClientCount).length,
    clientsOnProxyFallback: counted.filter((c) => c.fellBackToProxy).length,
    clientsWithUnrecognisedTier: perClient.filter((c) => !c.tierRecognised).length,
    clientsWithUnrecognisedBusinessType: perClient.filter((c) => !c.businessTypeRecognised).length,
    perClient,
  };
}

/**
 * The scale factor between hours and proxy points, measured rather than assumed.
 *
 * Run this over a week where both numbers exist for the same people, store the
 * result, and pass it to the weight functions from then on. Without it the switch to
 * hours moves everybody's load by an unknown factor and every calibrated ceiling
 * becomes wrong on the same day - which is the failure PLAN 8b exists to prevent.
 *
 * Ratio of SUMS, not the median of the per-client ratios. That distinction is the
 * whole point and I got it wrong the first time: what has to stay continuous is the
 * total load a person carries, and a median of ratios only preserves the typical
 * client. On the first three-client sample I tried, the median moved the aggregate
 * by 13.8%, which is 13.8% of every ceiling on the board on switchover day.
 *
 * Robustness comes from trimming instead: a client whose ratio is more than
 * hoursPerPointOutlierFactor away from the median in either direction is dropped
 * before the sums are taken, so one mis-keyed 400 hour estimate cannot move the
 * scale of the whole company. Returns null when there is nothing to measure, never
 * a plausible-looking 1.
 */
export function calibrateHoursPerPoint(samples: Array<{ points: number; hours: number }>): number | null {
  const clean = samples.filter(
    (s) => Number.isFinite(s.points) && Number.isFinite(s.hours) && s.points > 0 && s.hours > 0,
  );
  if (clean.length === 0) return null;

  const ratios = clean.map((s) => s.hours / s.points).sort((a, b) => a - b);
  const mid = Math.floor(ratios.length / 2);
  const median = ratios.length % 2 === 1 ? ratios[mid] : (ratios[mid - 1] + ratios[mid]) / 2;

  const k = WEIGHT_TUNABLES.hoursPerPointOutlierFactor;
  const kept = clean.filter((s) => {
    const r = s.hours / s.points;
    return r <= median * k && r >= median / k;
  });
  const pool = kept.length > 0 ? kept : clean;

  const totalHours = pool.reduce((s, x) => s + x.hours, 0);
  const totalPoints = pool.reduce((s, x) => s + x.points, 0);
  if (totalPoints <= 0) return null;
  return Math.round((totalHours / totalPoints) * 1000) / 1000;
}
