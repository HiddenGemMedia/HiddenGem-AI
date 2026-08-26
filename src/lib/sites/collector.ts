// Site Command collector: fleet health for the AI websites.
// Registry auto-syncs from the Netlify API; each site gets a probe battery:
//   - HTTP reachability + latency on the real domain
//   - Netlify deploy state (failed builds surface immediately)
//   - SSL certificate + domain expiry countdowns
//   - BOOKING FLOW: listings + quote/booking endpoints
//   - MONEY FLOW: checkout surface exposes Stripe (payment-intent route alive)
//   - WEBHOOKS: Stripe + PMS webhook routes must REJECT an unsigned POST
//     (4xx) - proof the route exists and verifies signatures.
//
// The fleet is not uniform (template generations differ), so routes are
// DISCOVERED, not assumed: each flow has a candidate list mined from the
// actual site repos, the first conclusive route wins, and the discovery is
// cached per site (managed_sites.probe_routes) so steady-state runs probe one
// route per flow. A cached route that starts 404ing (template change) or a
// flow with no route (rescanned daily) triggers a fresh scan.
// not_detected still means "this template has no such route" - never an alarm.
// NOTE: relative imports only - bundled into Netlify scheduled functions.

import * as tls from "node:tls";

export type FlowState = "ok" | "broken" | "not_detected";
// unconfigured: the route exists but its integration is not set up - shown
// amber on the dashboard, never alerted as a break.
export type WebhookState = "verifying" | "unconfigured" | "broken" | "not_detected";

export type FlowKey = "listings" | "action" | "money" | "stripe_webhook" | "pms_webhook";

/**
 * WHAT THE PROBE ACTUALLY ASKED, per flow, on the last run.
 *
 * The dashboard renders a flow with no route as a grey "n/a", and until this
 * existed there was nothing anywhere - not in the notes, not in the row - to
 * tell "we checked every candidate and this template genuinely has no such
 * route" from "we never checked". They are opposite facts wearing one pill.
 *
 * That gap was not theoretical. On 23 Aug thecohostcompany.com's Stripe webhook
 * read n/a for 34 consecutive checks, roughly seventeen hours, while the site
 * answered 200 the whole time; the notes recorded nothing, the health rule
 * counts n/a as fine, and resolveRoute had already forgotten the route it used
 * to have. flohom.com did the same for 8 checks. Nobody could have seen either
 * from this dashboard.
 */
export type FlowCoverage = {
  /** Every path this run actually requested, in request order. */
  checked: string[];
  /** The path that answered conclusively, or null when none did. */
  found: string | null;
  /** The answering path's status. */
  status?: number;
  /**
   * Paths that EXIST but refused the verb (405 with an Allow header that does
   * not list it). Recorded because 405 and 404 are not the same fact and were
   * being treated as one: /api/quote on flohom.com and tabergfalls.com answers
   * `Allow: GET, HEAD, OPTIONS`, so a POST probe read 405 and wrote the route
   * off as absent. The endpoint is real and was monitored by nothing.
   */
  wrongMethod?: string[];
  /** "cached-only" means the steady-state single-route probe; "full" means the
   *  whole candidate list was walked (first run, cache miss, or daily rescan). */
  scanned: "full" | "cached-only";
};

export type ProbeCoverage = Partial<Record<FlowKey, FlowCoverage>>;

/** Cached per-site route discovery (managed_sites.probe_routes). */
export type ProbeRoutes = {
  listings?: string;
  action?: string; // quote / book / checkout
  money?: string;
  stripe_webhook?: string;
  pms_webhook?: string;
  scanned_at?: string;
  /** Written every run, read by the dashboard. Never an input to a decision. */
  coverage?: ProbeCoverage;
};

export type SiteProbe = {
  httpStatus: number | null;
  latencyMs: number | null;
  sslDaysLeft: number | null;
  domainDaysLeft: number | null;
  bookingFlow: FlowState;
  moneyFlow: FlowState;
  stripeWebhook: WebhookState;
  pmsWebhook: WebhookState;
  notes: string[];
  /** Updated discovery to persist back to managed_sites.probe_routes. */
  probeRoutes: ProbeRoutes;
};

export type NetlifySite = {
  id: string;
  /** Netlify site slug (console URLs). */
  slug: string;
  /** Display name: the primary domain. */
  name: string;
  url: string;
  repoUrl: string | null;
  deployState: string;
  deployAt: string | null;
  screenshotUrl: string | null;
  domainAliases: string[];
  sslStatus: string | null;
  framework: string | null;
  deployBranch: string | null;
  /** First line of the deploy's commit message. */
  deployTitle: string | null;
  deployCommitter: string | null;
  deployDurationSec: number | null;
  deployErrorMessage: string | null;
};

export type NetlifyDeploy = {
  id: string;
  state: string;
  branch: string | null;
  title: string | null;
  committer: string | null;
  durationSec: number | null;
  errorMessage: string | null;
  createdAt: string | null;
};

const TIMEOUT_MS = 12000;
const RESCAN_MISSING_MS = 24 * 60 * 60 * 1000; // flows with no route: rescan daily

// Candidate routes per flow, mined from the fleet's repos (hostaway, guesty,
// boom and static template generations). Order matters: most common first.
const LISTING_ROUTES = ["/api/stays", "/api/guesty/listings", "/api/listings", "/api/properties"];
const ACTION_ROUTES = ["/api/quote", "/api/guesty/quote", "/api/book", "/api/checkout"];
const MONEY_ROUTES = ["/api/stripe/payment-intent", "/api/payments/intent"];
const PMS_PROVIDERS = ["hostaway", "guesty", "hospitable", "uplisting", "ownerrez", "hostfully", "lodgify", "boom"];
const PMS_WEBHOOK_ROUTES = [
  ...PMS_PROVIDERS.map((p) => `/api/${p}/webhook`),
  ...PMS_PROVIDERS.map((p) => `/api/webhooks/${p}`),
  "/api/pms/webhook",
];

async function timedFetch(url: string, init?: RequestInit): Promise<Response> {
  return fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS), redirect: "follow" });
}

export async function listNetlifySites(): Promise<NetlifySite[]> {
  const token = process.env.NETLIFY_ACCESS_TOKEN;
  if (!token) throw new Error("NETLIFY_ACCESS_TOKEN not configured");
  const res = await timedFetch("https://api.netlify.com/api/v1/sites?per_page=100&filter=all", {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error(`Netlify API ${res.status}`);
  const sites = (await res.json()) as Array<Record<string, unknown>>;
  return sites.map(mapNetlifySite);
}

function mapNetlifySite(s: Record<string, unknown>): NetlifySite {
  const url = String((s.custom_domain ? `https://${s.custom_domain}` : s.ssl_url ?? s.url) ?? "");
  let host = String(s.name);
  try { host = new URL(url).hostname; } catch { /* keep slug */ }
  const pub = (s.published_deploy as Record<string, unknown> | null) ?? {};
  return {
    id: String(s.id),
    slug: String(s.name),
    name: host,
    url,
    repoUrl: (s.build_settings as { repo_url?: string } | null)?.repo_url ?? null,
    deployState: String(pub.state ?? "unknown"),
    deployAt: (pub.published_at as string | null) ?? null,
    screenshotUrl: (s.screenshot_url as string | null) ?? null,
    domainAliases: Array.isArray(s.domain_aliases) ? (s.domain_aliases as string[]) : [],
    sslStatus: (s.ssl_status as string | null) ?? null,
    framework: (pub.framework as string | null) ?? null,
    deployBranch: (pub.branch as string | null) ?? null,
    deployTitle: typeof pub.title === "string" ? pub.title.split("\n")[0] : null,
    deployCommitter: (pub.committer as string | null) ?? null,
    deployDurationSec: typeof pub.deploy_time === "number" ? pub.deploy_time : null,
    deployErrorMessage: (pub.error_message as string | null) ?? null,
  };
}

/** One site, live from Netlify (screenshot, aliases, deploy detail). */
export async function getNetlifySite(netlifySiteId: string): Promise<NetlifySite | null> {
  const token = process.env.NETLIFY_ACCESS_TOKEN;
  if (!token) return null;
  const res = await timedFetch(`https://api.netlify.com/api/v1/sites/${netlifySiteId}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) return null;
  return mapNetlifySite((await res.json()) as Record<string, unknown>);
}

/** Recent deploy history for one site (newest first). */
export async function listSiteDeploys(netlifySiteId: string, count = 8): Promise<NetlifyDeploy[]> {
  const token = process.env.NETLIFY_ACCESS_TOKEN;
  if (!token) throw new Error("NETLIFY_ACCESS_TOKEN not configured");
  const res = await timedFetch(`https://api.netlify.com/api/v1/sites/${netlifySiteId}/deploys?per_page=${count}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error(`Netlify API ${res.status}`);
  const deploys = (await res.json()) as Array<Record<string, unknown>>;
  return deploys.map((d) => ({
    id: String(d.id),
    state: String(d.state ?? "unknown"),
    branch: (d.branch as string | null) ?? null,
    title: typeof d.title === "string" ? d.title.split("\n")[0] : null,
    committer: (d.committer as string | null) ?? null,
    durationSec: typeof d.deploy_time === "number" ? d.deploy_time : null,
    errorMessage: (d.error_message as string | null) ?? null,
    createdAt: (d.created_at as string | null) ?? null,
  }));
}

/** Trigger a rebuild+deploy of a site's latest commit. */
export async function triggerRedeploy(netlifySiteId: string): Promise<boolean> {
  const token = process.env.NETLIFY_ACCESS_TOKEN;
  if (!token) return false;
  const res = await timedFetch(`https://api.netlify.com/api/v1/sites/${netlifySiteId}/builds`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: "{}",
  });
  return res.ok;
}

function sslDaysLeft(hostname: string): Promise<number | null> {
  return new Promise((resolve) => {
    const socket = tls.connect({ host: hostname, port: 443, servername: hostname, timeout: 8000 }, () => {
      const cert = socket.getPeerCertificate();
      socket.end();
      if (!cert?.valid_to) return resolve(null);
      resolve(Math.floor((new Date(cert.valid_to).getTime() - Date.now()) / 86400000));
    });
    socket.on("error", () => resolve(null));
    socket.on("timeout", () => { socket.destroy(); resolve(null); });
  });
}

async function domainDaysLeft(hostname: string): Promise<number | null> {
  // Netlify subdomains have no registration of their own
  if (hostname.endsWith(".netlify.app")) return null;
  const root = hostname.split(".").slice(-2).join(".");
  try {
    const res = await timedFetch(`https://rdap.org/domain/${root}`);
    if (!res.ok) return null;
    const j = (await res.json()) as { events?: Array<{ eventAction?: string; eventDate?: string }> };
    const exp = (j.events ?? []).find((e) => e.eventAction === "expiration")?.eventDate;
    return exp ? Math.floor((new Date(exp).getTime() - Date.now()) / 86400000) : null;
  } catch {
    return null;
  }
}

type RouteHit = { status: number; bodyText: string };

/**
 * One request, classified three ways rather than two.
 *
 * 404 is "no such route". 405 is "this route EXISTS and does not take that
 * verb" - a different fact, and collapsing the two is what hid the quote
 * endpoint on the two hostaway-generation sites. It still does not COUNT as a
 * hit, so no flow state changes because of this distinction; it is recorded, so
 * the dashboard can say the route is there.
 */
type RouteProbe =
  | { kind: "hit"; hit: RouteHit }
  | { kind: "wrong-method" }
  | { kind: "absent" };

async function hitRoute(base: string, path: string, method: "GET" | "POST"): Promise<RouteProbe> {
  try {
    const res = await timedFetch(`${base}${path}`, method === "POST"
      ? { method, headers: { "Content-Type": "application/json" }, body: "{}" }
      : { method });
    const bodyText = await res.text().catch(() => "");
    if (res.status === 404) return { kind: "absent" };
    if (res.status === 405) return { kind: "wrong-method" };
    return { kind: "hit", hit: { status: res.status, bodyText } };
  } catch {
    // Unreachable counts as absent; the home probe covers outages. Note that
    // this is also why a site that is up but slow can read n/a across the
    // board - see the coverage record, which now says so.
    return { kind: "absent" };
  }
}

/** First array of items anywhere at the top level of a JSON body. */
function extractList(bodyText: string): unknown[] | null {
  try {
    const j: unknown = JSON.parse(bodyText);
    if (Array.isArray(j)) return j;
    if (j && typeof j === "object") {
      const arr = Object.values(j).find(Array.isArray);
      if (arr) return arr as unknown[];
    }
  } catch { /* not JSON */ }
  return null;
}

type Resolved = { path: string; hit: RouteHit } | null;

/**
 * Probe the cached route first; scan candidates on cache miss/expiry.
 *
 * Returns the hit as before AND fills `cov` with what was asked, so a null
 * return is now accountable: the caller can say "checked four paths, none
 * present" instead of leaving a grey pill to mean whatever the reader assumes.
 */
async function resolveRoute(
  base: string,
  cachedPath: string | undefined,
  candidates: string[],
  method: "GET" | "POST",
  scanMissing: boolean,
  cov: ProbeCoverage,
  flow: FlowKey
): Promise<Resolved> {
  const checked: string[] = [];
  const wrongMethod: string[] = [];
  const record = (found: string | null, status?: number, scanned: "full" | "cached-only" = "full"): void => {
    cov[flow] = {
      checked,
      found,
      ...(status === undefined ? {} : { status }),
      ...(wrongMethod.length ? { wrongMethod } : {}),
      scanned,
    };
  };

  if (cachedPath) {
    checked.push(cachedPath);
    const p = await hitRoute(base, cachedPath, method);
    if (p.kind === "hit") {
      record(cachedPath, p.hit.status, "cached-only");
      return { path: cachedPath, hit: p.hit };
    }
    if (p.kind === "wrong-method") wrongMethod.push(cachedPath);
    // cached route vanished (template change) - fall through to a fresh scan
  }
  if (!cachedPath && !scanMissing) {
    // Nothing known and not the daily rescan: this run asked nothing at all,
    // and the record has to say that rather than imply an empty result.
    record(null, undefined, "cached-only");
    return null;
  }
  for (const path of candidates) {
    if (path === cachedPath) continue;
    checked.push(path);
    const p = await hitRoute(base, path, method);
    if (p.kind === "hit") {
      record(path, p.hit.status);
      return { path, hit: p.hit };
    }
    if (p.kind === "wrong-method") wrongMethod.push(path);
  }
  record(null);
  return null;
}

/** One line per flow that found nothing, naming what was asked. This is what
 *  goes into site_health.notes, which is per-check and kept for 30 days, so an
 *  incident like thecohostcompany's is legible afterwards and not only live. */
function coverageNote(flow: FlowKey, cov: ProbeCoverage): string | null {
  const c = cov[flow];
  if (!c || c.found) return null;
  const label = flow.replace("_", " ");
  if (c.wrongMethod?.length) {
    return `${label}: no route accepts the probe; ${c.wrongMethod.join(", ")} exists but refuses the method`;
  }
  if (!c.checked.length) return `${label}: not checked this run (route unknown, next full scan is daily)`;
  return `${label}: no route found (checked ${c.checked.length}: ${c.checked.join(", ")})`;
}

/** Unsigned junk must be REJECTED (4xx). A 5xx whose body says "unconfigured"
 *  means the route exists but the integration is not set up - informational,
 *  not an alarm. */
function classifyWebhook(hit: RouteHit): WebhookState {
  if (hit.status >= 400 && hit.status < 500) return "verifying";
  if (hit.status >= 500) return hit.bodyText.includes("unconfigured") ? "unconfigured" : "broken";
  return "broken"; // 2xx on an UNSIGNED webhook post = not verifying signatures
}

export async function probeSite(url: string, cached: ProbeRoutes = {}): Promise<SiteProbe> {
  const notes: string[] = [];
  const base = url.replace(/\/$/, "");
  const hostname = new URL(base).hostname;
  const scannedAt = cached.scanned_at ? new Date(cached.scanned_at).getTime() : 0;
  const scanMissing = Date.now() - scannedAt > RESCAN_MISSING_MS;
  const routes: ProbeRoutes = { scanned_at: scanMissing ? new Date().toISOString() : cached.scanned_at };
  // Filled by resolveRoute as it goes, then attached to `routes` and persisted.
  const coverage: ProbeCoverage = {};

  // 1. Reachability + latency
  let httpStatus: number | null = null;
  let latencyMs: number | null = null;
  try {
    const t0 = Date.now();
    const res = await timedFetch(base);
    latencyMs = Date.now() - t0;
    httpStatus = res.status;
  } catch (e) {
    notes.push(`home unreachable: ${e instanceof Error ? e.message : "error"}`);
  }

  // 2. SSL + domain in parallel
  const [ssl, domain] = await Promise.all([sslDaysLeft(hostname), domainDaysLeft(hostname)]);

  // Site not serving: flow states would all read as absent, which is noise,
  // and a scan now would wrongly drop the cached route discovery. Keep the
  // cache untouched and let the outage speak for itself.
  if (!httpStatus || httpStatus >= 500) {
    notes.push("flow checks skipped - site not serving");
    // The four n/a pills below are "not asked", not "asked and absent", and the
    // coverage record has to say which. The route cache itself is left exactly
    // as it was: an outage must not erase what this site is known to have.
    const skipped: FlowCoverage = { checked: [], found: null, scanned: "cached-only" };
    return {
      httpStatus, latencyMs, sslDaysLeft: ssl, domainDaysLeft: domain,
      bookingFlow: "not_detected", moneyFlow: "not_detected",
      stripeWebhook: "not_detected", pmsWebhook: "not_detected",
      notes,
      probeRoutes: {
        ...cached,
        coverage: { listings: skipped, action: skipped, money: skipped, stripe_webhook: skipped, pms_webhook: skipped },
      },
    };
  }

  // 3. Booking flow: a listings route (real inventory served) and/or a
  // quote/book/checkout route (must validate junk input with a 4xx).
  let bookingFlow: FlowState = "not_detected";
  let firstListingRef: string | null = null;
  const listings = await resolveRoute(base, cached.listings, LISTING_ROUTES, "GET", scanMissing, coverage, "listings");
  if (listings) {
    routes.listings = listings.path;
    const list = listings.hit.status < 400 ? extractList(listings.hit.bodyText) : null;
    if (list && list.length > 0) {
      bookingFlow = "ok";
      notes.push(`booking: ${list.length} listing(s) via ${listings.path}`);
      const first = list[0] as Record<string, unknown> | null;
      const ref = first?.slug ?? first?.id ?? first?._id ?? first?.listingId;
      if (ref && (typeof ref === "string" || typeof ref === "number")) firstListingRef = String(ref);
    } else {
      bookingFlow = "broken";
      notes.push(`booking: ${listings.path} ${listings.hit.status >= 400 ? listings.hit.status : "returned no listings"}`);
    }
  }
  let action = await resolveRoute(base, cached.action, ACTION_ROUTES, "POST", scanMissing, coverage, "action");

  // A QUOTE ENDPOINT THAT ONLY TAKES GET IS STILL A QUOTE ENDPOINT. flohom.com
  // and tabergfalls.com both serve /api/quote with `Allow: GET, HEAD, OPTIONS`,
  // so the POST probe read 405, the old hitRoute called that absent, and the
  // route went unmonitored on both. When the POST pass finds nothing but did
  // meet a 405, ask the same path with GET and classify from that instead.
  if (!action && coverage.action?.wrongMethod?.length) {
    const path = coverage.action.wrongMethod[0];
    const p = await hitRoute(base, path, "GET");
    coverage.action.checked.push(`${path} (GET)`);
    if (p.kind === "hit") {
      action = { path, hit: p.hit };
      coverage.action.found = path;
      coverage.action.status = p.hit.status;
      notes.push(`booking: ${path} is GET-only; probed with GET (${p.hit.status})`);
    }
  }

  if (action) {
    routes.action = action.path;
    if (action.hit.status >= 500) {
      bookingFlow = "broken";
      notes.push(`booking: ${action.path} ${action.hit.status}`);
    } else if (!listings) {
      bookingFlow = "ok";
      notes.push(`booking: no listings API on this template; ${action.path} responds and validates`);
    }
  }

  // 4. Money flow: payment route must exist and validate (4xx on junk)
  let moneyFlow: FlowState = "not_detected";
  const money = await resolveRoute(base, cached.money, MONEY_ROUTES, "POST", scanMissing, coverage, "money");
  if (money) {
    routes.money = money.path;
    if (money.hit.status >= 500) { moneyFlow = "broken"; notes.push(`money: ${money.path} ${money.hit.status}`); }
    else if (money.hit.status >= 400) moneyFlow = "ok";
    else { moneyFlow = "broken"; notes.push(`money: ${money.path} accepted junk input`); }
  }

  // 5. Webhooks. Stripe is /api/stripe/webhook on most templates; the hostaway
  // generation nests it per listing, so a real listing ref becomes a candidate.
  const stripeCandidates = ["/api/stripe/webhook"];
  if (firstListingRef) stripeCandidates.push(`/api/stripe/webhook/${firstListingRef}`);
  let stripeWebhook: WebhookState = "not_detected";
  const stripeHit = await resolveRoute(base, cached.stripe_webhook, stripeCandidates, "POST", scanMissing, coverage, "stripe_webhook");
  if (stripeHit) {
    stripeWebhook = classifyWebhook(stripeHit.hit);
    const guessedRef = firstListingRef !== null && stripeHit.path === `/api/stripe/webhook/${firstListingRef}` && stripeHit.path !== cached.stripe_webhook;
    if (stripeWebhook === "unconfigured" && guessedRef) {
      // A guessed per-listing ref cannot distinguish "unknown listing" from a
      // real config gap (flohom answers unconfigured for both). Report absent
      // rather than a false amber; a verified ref can be seeded in the cache.
      stripeWebhook = "not_detected";
      notes.push(`stripe webhook: per-listing route at ${stripeHit.path} but not externally verifiable (listing ids are not public)`);
    } else {
      routes.stripe_webhook = stripeHit.path;
      if (stripeWebhook === "unconfigured") notes.push(`stripe webhook: ${stripeHit.path} present but integration unconfigured`);
      if (stripeWebhook === "broken") notes.push(`stripe webhook: ${stripeHit.path} ${stripeHit.hit.status}`);
    }
  }

  let pmsWebhook: WebhookState = "not_detected";
  const pmsHit = await resolveRoute(base, cached.pms_webhook, PMS_WEBHOOK_ROUTES, "POST", scanMissing, coverage, "pms_webhook");
  if (pmsHit) {
    routes.pms_webhook = pmsHit.path;
    pmsWebhook = classifyWebhook(pmsHit.hit);
    notes.push(`pms webhook: ${pmsHit.path} (${pmsWebhook})`);
  }

  // Every flow that found nothing says what it asked. Without this a grey pill
  // is the only trace, and site_health.notes - the 30-day record - is silent on
  // exactly the flows a reader most needs explained.
  for (const flow of ["listings", "action", "money", "stripe_webhook", "pms_webhook"] as const) {
    const line = coverageNote(flow, coverage);
    if (line) notes.push(line);
  }
  routes.coverage = coverage;

  return { httpStatus, latencyMs, sslDaysLeft: ssl, domainDaysLeft: domain, bookingFlow, moneyFlow, stripeWebhook, pmsWebhook, notes, probeRoutes: routes };
}
