import type { Tool } from "@anthropic-ai/sdk/resources";

// ── Website uptime check ──────────────────────────────────────────────────────

export const checkWebsiteTool: Tool = {
  name: "check_website",
  description:
    "Check whether a website is online by making an HTTP request. Returns the status code, up/down, and response time in ms. Use to verify a client's site is reachable.",
  input_schema: {
    type: "object" as const,
    properties: { url: { type: "string", description: "Full URL or bare domain, e.g. https://example.com or example.com" } },
    required: ["url"],
  },
};

export async function executeCheckWebsite(input: Record<string, unknown>) {
  let url = String(input.url ?? "").trim();
  if (!url) throw new Error("url is required");
  if (!/^https?:\/\//i.test(url)) url = "https://" + url;

  const start = Date.now();
  try {
    const res = await fetch(url, {
      method: "GET",
      redirect: "follow",
      signal: AbortSignal.timeout(12000),
      headers: { "User-Agent": "HiddenGemOps/1.0 (+monitoring)" },
    });
    return { url, up: res.status >= 200 && res.status < 400, status: res.status, response_time_ms: Date.now() - start };
  } catch (err) {
    return { url, up: false, error: err instanceof Error ? err.message : "request failed", response_time_ms: Date.now() - start };
  }
}

// ── Domain registration / expiry (RDAP — free, no key) ────────────────────────

export const checkDomainTool: Tool = {
  name: "check_domain",
  description:
    "Look up a domain's registration via RDAP: registrar and expiration date with days remaining (flags domains expiring within 30 days). No API key needed. Use to catch domains about to expire.",
  input_schema: {
    type: "object" as const,
    properties: { domain: { type: "string", description: "Domain name only, e.g. example.com (no scheme or path)" } },
    required: ["domain"],
  },
};

type RdapEvent = { eventAction?: string; eventDate?: string };
type RdapEntity = { roles?: string[]; vcardArray?: [string, Array<[string, unknown, string, string]>] };

export async function executeCheckDomain(input: Record<string, unknown>) {
  const domain = String(input.domain ?? "")
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/.*$/, "")
    .toLowerCase();
  if (!domain) throw new Error("domain is required");

  try {
    const res = await fetch(`https://rdap.org/domain/${domain}`, {
      signal: AbortSignal.timeout(12000),
      headers: { Accept: "application/rdap+json" },
    });
    if (!res.ok) return { domain, error: `RDAP lookup failed (${res.status})` };

    const data = (await res.json()) as { events?: RdapEvent[]; entities?: RdapEntity[] };
    const expires = data.events?.find((e) => e.eventAction === "expiration")?.eventDate ?? null;
    const registrar =
      data.entities?.find((e) => e.roles?.includes("registrar"))
        ?.vcardArray?.[1]?.find((x) => x[0] === "fn")?.[3] ?? null;
    const daysRemaining = expires ? Math.round((new Date(expires).getTime() - Date.now()) / 86400000) : null;

    return {
      domain,
      registrar,
      expires,
      days_remaining: daysRemaining,
      expiring_soon: daysRemaining != null && daysRemaining <= 30,
    };
  } catch (err) {
    return { domain, error: err instanceof Error ? err.message : "lookup failed" };
  }
}

// ── Vendor status (public Statuspage / Instatus JSON — free, no key) ──────────

export const checkVendorStatusTool: Tool = {
  name: "check_vendor_status",
  description:
    "Check a vendor's public status page for outages (works for Statuspage.io-backed vendors). Known vendors: gohighlevel, guesty, mailgun, hostfully, twilio, slack, github. Pass a known vendor name or a custom status_url. Returns the current indicator (none/minor/major/critical). If the vendor isn't reachable this way, suggest a web search instead.",
  input_schema: {
    type: "object" as const,
    properties: {
      vendor: { type: "string", description: "Known vendor name, e.g. gohighlevel, guesty, mailgun" },
      status_url: { type: "string", description: "Custom status page base URL, e.g. https://status.example.com" },
    },
  },
};

const VENDOR_STATUS_BASES: Record<string, string> = {
  gohighlevel: "https://status.gohighlevel.com",
  highlevel:   "https://status.gohighlevel.com",
  ghl:         "https://status.gohighlevel.com",
  guesty:      "https://status.guesty.com",
  mailgun:     "https://status.mailgun.com",
  hostfully:   "https://status.hostfully.com",
  twilio:      "https://status.twilio.com",
  slack:       "https://status.slack.com",
  github:      "https://www.githubstatus.com",
};

export async function executeCheckVendorStatus(input: Record<string, unknown>) {
  const vendorRaw = String(input.vendor ?? "").trim().toLowerCase();
  let base = String(input.status_url ?? "").trim().replace(/\/$/, "");
  if (!base && vendorRaw) base = VENDOR_STATUS_BASES[vendorRaw] ?? "";

  if (!base) {
    return {
      known: false,
      message: `No known status page for "${vendorRaw || "(none)"}". Use search_web for "${vendorRaw || "vendor"} status" instead, or pass a status_url.`,
    };
  }

  try {
    const res = await fetch(`${base}/api/v2/status.json`, {
      signal: AbortSignal.timeout(12000),
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return { vendor: vendorRaw || base, known: false, error: `Status page returned ${res.status}. Try search_web instead.` };
    const data = (await res.json()) as { status?: { indicator?: string; description?: string }; page?: { name?: string } };
    return {
      vendor: data.page?.name ?? vendorRaw ?? base,
      indicator: data.status?.indicator ?? "unknown",
      description: data.status?.description ?? "Unknown",
      operational: (data.status?.indicator ?? "none") === "none",
      source: base,
    };
  } catch (err) {
    return { vendor: vendorRaw || base, known: false, error: err instanceof Error ? err.message : "lookup failed. Try search_web." };
  }
}
