const API_VERSION = "v19.0";
const GRAPH_URL = `https://graph.facebook.com/${API_VERSION}`;

// EVERY CALL TO META IS BOUNDED. None of these carried a timeout, so a Graph
// endpoint that accepted a connection and then stopped answering held the
// request open until the platform's own limit killed it - which is what a user
// sees as "the Meta connection timed out". A bounded failure is a message on
// screen; an unbounded one is a page that never finishes.
//
// The ad-account listing pages, so the ceiling is per page rather than for the
// whole walk; a slow account list degrades into fewer pages, not a hung route.
const META_TIMEOUT_MS = 10000;
const REDIRECT_URI =
  process.env.META_REDIRECT_URI ??
  "http://localhost:3000/api/v1/meta-ads/callback";

const SCOPES = [
  "ads_read",
  "ads_management",
  "pages_read_engagement",
  "business_management",
];

export function getMetaAuthUrl(state: string): string {
  const params = new URLSearchParams({
    client_id: process.env.META_APP_ID ?? "",
    redirect_uri: REDIRECT_URI,
    scope: SCOPES.join(","),
    state,
    response_type: "code",
  });
  return `https://www.facebook.com/${API_VERSION}/dialog/oauth?${params}`;
}

export async function exchangeCode(code: string): Promise<{
  shortToken: string;
}> {
  const params = new URLSearchParams({
    client_id: process.env.META_APP_ID ?? "",
    client_secret: process.env.META_APP_SECRET ?? "",
    redirect_uri: REDIRECT_URI,
    code,
  });
  const res = await fetch(`${GRAPH_URL}/oauth/access_token?${params}`, {
    signal: AbortSignal.timeout(META_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Meta token exchange failed: ${res.status}`);
  const data = await res.json();
  return { shortToken: data.access_token };
}

export async function getLongLivedToken(shortToken: string): Promise<{
  token: string;
  expiresAt: Date;
}> {
  const params = new URLSearchParams({
    grant_type: "fb_exchange_token",
    client_id: process.env.META_APP_ID ?? "",
    client_secret: process.env.META_APP_SECRET ?? "",
    fb_exchange_token: shortToken,
  });
  const res = await fetch(`${GRAPH_URL}/oauth/access_token?${params}`, {
    signal: AbortSignal.timeout(META_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Meta long-lived token failed: ${res.status}`);
  const data = await res.json();
  const expiresAt = new Date(Date.now() + (data.expires_in ?? 5184000) * 1000);
  return { token: data.access_token, expiresAt };
}

export async function getAdAccounts(
  accessToken: string
): Promise<Array<{ id: string; name: string; account_id: string }>> {
  // Meta's /me/adaccounts pages at 25 by default. Without a high limit AND
  // following paging.next, agencies with >25 ad accounts had clients silently
  // dropped from the picker (e.g. an account at position 50 of 57 never showed).
  const out: Array<{ id: string; name: string; account_id: string }> = [];
  // Send the (non-expiring, high-value) token via the Authorization header so it
  // never lands in a URL/query string (access logs, proxies, error trackers).
  // We can't follow Meta's paging.next URL because it re-embeds the token in the
  // query string - instead we paginate ourselves with the `after` cursor.
  let after: string | null = null;
  let guard = 0;
  do {
    const url = new URL(`${GRAPH_URL}/me/adaccounts`);
    url.searchParams.set("fields", "id,name,account_id");
    url.searchParams.set("limit", "200");
    if (after) url.searchParams.set("after", after);
    const res: Response = await fetch(url.toString(), {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(META_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`Failed to fetch ad accounts: ${res.status}`);
    const data: {
      data?: Array<{ id: string; name: string; account_id: string }>;
      paging?: { next?: string; cursors?: { after?: string } };
    } = await res.json();
    out.push(...(data.data ?? []));
    // Only continue while Meta reports a next page; use the cursor, not the URL.
    after = data.paging?.next ? data.paging?.cursors?.after ?? null : null;
    guard++;
  } while (after && guard < 50);
  // Sort alphabetically so a 50+ account picker is actually navigable.
  return out.sort((a, b) => (a.name ?? "").localeCompare(b.name ?? ""));
}
