// Site Command collector: fleet health for the AI websites.
// Registry auto-syncs from the Netlify API; each site gets a probe battery:
//   - HTTP reachability + latency on the real domain
//   - Netlify deploy state (failed builds surface immediately)
//   - SSL certificate + domain expiry countdowns
//   - BOOKING FLOW: the template's /api/stays + /api/quote endpoints
//   - MONEY FLOW: checkout surface exposes Stripe (payment-intent route alive)
//   - WEBHOOKS: /api/stripe/webhook and /api/hostaway/webhook must REJECT an
//     unsigned POST (4xx) - proof the route exists and verifies signatures.
//     (A 404 means not present; 5xx means present but broken.)
// Fleet is not uniform (template generations differ), so probes distinguish
// ok / broken / not_detected - "not on this template yet" is never an alarm.
// NOTE: relative imports only - bundled into Netlify scheduled functions.

import * as tls from "node:tls";

export type FlowState = "ok" | "broken" | "not_detected";
export type SiteProbe = {
  httpStatus: number | null;
  latencyMs: number | null;
  sslDaysLeft: number | null;
  domainDaysLeft: number | null;
  bookingFlow: FlowState;
  moneyFlow: FlowState;
  stripeWebhook: "verifying" | "broken" | "not_detected";
  pmsWebhook: "verifying" | "broken" | "not_detected";
  notes: string[];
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
};

const TIMEOUT_MS = 12000;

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
  return sites.map((s) => {
    const url = String((s.custom_domain ? `https://${s.custom_domain}` : s.ssl_url ?? s.url) ?? "");
    let host = String(s.name);
    try { host = new URL(url).hostname; } catch { /* keep slug */ }
    return {
    id: String(s.id),
    slug: String(s.name),
    name: host,
    url,
    repoUrl: (s.build_settings as { repo_url?: string } | null)?.repo_url ?? null,
    deployState: String((s.published_deploy as { state?: string } | null)?.state ?? "unknown"),
    deployAt: (s.published_deploy as { published_at?: string } | null)?.published_at ?? null,
    };
  });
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

/** Unsigned POST to a webhook route: 4xx = route exists and rejects (healthy),
 *  404 = not on this template, 5xx = present but erroring, null = unreachable. */
async function probeWebhook(base: string, path: string): Promise<"verifying" | "broken" | "not_detected"> {
  try {
    const res = await timedFetch(`${base}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    if (res.status === 404 || res.status === 405) return "not_detected";
    if (res.status >= 400 && res.status < 500) return "verifying";
    if (res.status >= 500) return "broken";
    // 2xx on an UNSIGNED webhook post means it is NOT verifying signatures
    return "broken";
  } catch {
    return "broken";
  }
}

export async function probeSite(url: string): Promise<SiteProbe> {
  const notes: string[] = [];
  const base = url.replace(/\/$/, "");
  const hostname = new URL(base).hostname;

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

  // 3. Booking flow: listings then a quote-shaped call
  let bookingFlow: FlowState = "not_detected";
  try {
    const stays = await timedFetch(`${base}/api/stays`);
    if (stays.ok) {
      const body = await stays.json().catch(() => null);
      const list = Array.isArray(body) ? body : (body as { stays?: unknown[] } | null)?.stays;
      if (Array.isArray(list) && list.length > 0) {
        bookingFlow = "ok";
        notes.push(`booking: ${list.length} listing(s) served`);
      } else {
        bookingFlow = "broken";
        notes.push("booking: /api/stays returned no listings");
      }
    } else if (stays.status !== 404) {
      bookingFlow = "broken";
      notes.push(`booking: /api/stays ${stays.status}`);
    }
  } catch {
    bookingFlow = httpStatus ? "broken" : "not_detected";
  }
  // quote endpoint responsiveness (invalid input should yield 4xx, not 5xx)
  if (bookingFlow !== "not_detected") {
    try {
      const q = await timedFetch(`${base}/api/quote`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
      });
      if (q.status >= 500) { bookingFlow = "broken"; notes.push(`booking: /api/quote ${q.status}`); }
    } catch { /* quote probe is advisory */ }
  }

  // 4. Money flow: payment-intent route must exist and validate (4xx on junk)
  let moneyFlow: FlowState = "not_detected";
  try {
    const pi = await timedFetch(`${base}/api/stripe/payment-intent`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
    });
    if (pi.status === 404 || pi.status === 405) moneyFlow = "not_detected";
    else if (pi.status >= 400 && pi.status < 500) moneyFlow = "ok";
    else if (pi.status >= 500) { moneyFlow = "broken"; notes.push(`money: payment-intent ${pi.status}`); }
    else moneyFlow = "broken"; // 2xx on junk input = not validating
  } catch {
    moneyFlow = httpStatus ? "broken" : "not_detected";
  }

  // 5. Webhooks. Each site integrates ITS client's PMS, so the PMS webhook
  // path differs per site - try every known provider path; first hit wins.
  const PMS_WEBHOOK_PATHS = [
    "/api/hostaway/webhook", "/api/guesty/webhook", "/api/hospitable/webhook",
    "/api/uplisting/webhook", "/api/ownerrez/webhook", "/api/hostfully/webhook",
    "/api/lodgify/webhook", "/api/pms/webhook",
  ];
  const stripeWebhook = await probeWebhook(base, "/api/stripe/webhook");
  let pmsWebhook: "verifying" | "broken" | "not_detected" = "not_detected";
  for (const path of PMS_WEBHOOK_PATHS) {
    const state = await probeWebhook(base, path);
    if (state !== "not_detected") {
      pmsWebhook = state;
      notes.push(`pms webhook: ${path} (${state})`);
      break;
    }
  }

  return { httpStatus, latencyMs, sslDaysLeft: ssl, domainDaysLeft: domain, bookingFlow, moneyFlow, stripeWebhook, pmsWebhook, notes };
}
