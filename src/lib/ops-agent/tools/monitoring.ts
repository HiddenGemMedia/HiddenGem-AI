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
