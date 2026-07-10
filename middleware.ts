import { createServerClient } from "@supabase/ssr";
import { NextRequest, NextResponse } from "next/server";

// The subset of Supabase JWT claims this middleware consumes (the full payload
// type lives in @supabase/auth-js, which is not a direct dependency).
type SessionClaims = {
  sub?: string;
  email?: string;
  user_metadata?: { full_name?: string; name?: string } & Record<string, unknown>;
};

// Routes under /api/v1/ that have their own auth and must NOT require a session.
// Everything else under /api/v1/ is a dashboard route that requires a valid Supabase session.
const SELF_AUTHED_PREFIXES = [
  "/api/v1/public",   // Bearer API-key auth (matches /api/v1/public and /api/v1/public/*)
  "/api/v1/cron",     // CRON_SECRET Bearer auth (called by Netlify scheduler)
  "/api/v1/webhooks", // Bearer API-key auth (called by external systems)
  "/api/v1/agents/chat-events", // Google Chat events - verified in-route via Google-signed JWT
];

export async function middleware(request: NextRequest) {
  // Dev-only bypass: set DEV_BYPASS_EMAIL in .env.local to skip Google auth locally.
  // This env var must NEVER be set in production (Netlify env vars).
  const devEmail = process.env.NEXT_PUBLIC_DEV_BYPASS_EMAIL;
  if (devEmail && process.env.NODE_ENV === "development") {
    const requestHeaders = new Headers(request.headers);
    requestHeaders.delete("X-Dashboard-Session");
    requestHeaders.delete("X-User-Email");
    requestHeaders.delete("X-User-Id");
    requestHeaders.delete("X-User-Name");
    requestHeaders.set("X-Dashboard-Session", "1");
    requestHeaders.set("X-User-Email", devEmail);
    const response = NextResponse.next({ request: { headers: requestHeaders } });
    response.headers.set("X-Robots-Tag", "noindex, nofollow, noarchive, nosnippet, noimageindex");
    return response;
  }

  // Capture any session-refresh cookies Supabase wants to set, so we can apply
  // them to our final response (built at the end with modified request headers).
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let pendingCookies: Array<{ name: string; value: string; options: any }> = [];

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          pendingCookies = cookiesToSet; // applied to the final response below
        },
      },
    }
  );

  // getClaims() cryptographically verifies the session JWT (signature + expiry).
  // With asymmetric signing keys it verifies locally against the project's JWKS
  // (cached in-process), avoiding the per-request Auth-server round-trip that
  // getUser() makes; with legacy symmetric (HS256) keys it falls back to the
  // same server-side check as getUser(). An expired-but-refreshable session is
  // refreshed first, so the cookie re-apply below still works.
  // Trade-off vs getUser(): a session revoked server-side stays valid here
  // until its access token expires (~1h max). Role/allowlist checks in the
  // routes and pages still hit the database on every request, so revoking a
  // role or agent access takes effect immediately regardless.
  let claims: SessionClaims | null = null;
  try {
    // Local JWKS verification (ES256) - no per-request round-trip to the Auth
    // server. A commit ("Campaigns table fixes") reverted this to getUser(),
    // which put a network fetch in the edge hot path on EVERY request and was
    // crashing the Netlify edge function under load ("invocation failed").
    const { data: claimsData, error: claimsError } = await supabase.auth.getClaims();
    claims = claimsError ? null : ((claimsData?.claims ?? null) as SessionClaims | null);
  } catch {
    claims = null; // fail closed - treat any verification failure as unauthenticated
  }

  const { pathname } = request.nextUrl;

  // Trusted internal scheduler: Netlify scheduled functions authenticate with
  // CRON_SECRET and call dashboard sync routes (admin/sync-*, meta-ads/sync,
  // clients/*/sync) server-to-server, where no browser session exists. They
  // get the same X-Dashboard-Session grant a verified user would.
  // (The 2026-06-09 security hardening unintentionally cut these off - every
  // auto-sync except /cron/pms-sync 401'd from then on.)
  const cronSecret = process.env.CRON_SECRET;
  const isCronCaller =
    !!cronSecret && request.headers.get("authorization") === `Bearer ${cronSecret}`;

  // Enforce session auth on all dashboard API routes
  if (
    pathname.startsWith("/api/v1/") &&
    !SELF_AUTHED_PREFIXES.some((prefix) => pathname.startsWith(prefix))
  ) {
    if (!claims && !isCronCaller) {
      return NextResponse.json(
        { error: "Unauthorized - valid session required" },
        { status: 401 }
      );
    }
  }

  // Strip the client-supplied X-Dashboard-Session header so routes cannot be
  // fooled by a forged header - only this middleware sets it, after verifying
  // a valid Supabase session above.
  const requestHeaders = new Headers(request.headers);
  requestHeaders.delete("X-Dashboard-Session");
  requestHeaders.delete("X-User-Email");
  requestHeaders.delete("X-User-Name");
  requestHeaders.delete("X-User-Id");
  if (claims) {
    requestHeaders.set("X-Dashboard-Session", "1");
    if (claims.email) requestHeaders.set("X-User-Email", claims.email);
    if (claims.sub) requestHeaders.set("X-User-Id", claims.sub);
    const fullName = (claims.user_metadata?.full_name ?? claims.user_metadata?.name ?? "") as string;
    // URI-encode: header values must be ASCII-safe and names may not be
    if (fullName) requestHeaders.set("X-User-Name", encodeURIComponent(fullName));
  } else if (isCronCaller) {
    // Internal scheduler - dashboard grant, but no user identity
    requestHeaders.set("X-Dashboard-Session", "1");
  }

  const response = NextResponse.next({ request: { headers: requestHeaders } });

  // Re-apply any Supabase session-refresh cookies
  for (const { name, value, options } of pendingCookies) {
    response.cookies.set(name, value, options);
  }

  response.headers.set("X-Robots-Tag", "noindex, nofollow, noarchive, nosnippet, noimageindex");
  return response;
}

export const config = {
  // Exclude OAuth-return routes (they own their own session-cookie handling so
  // a token rotated mid-callback isn't dropped), static assets, and the MCP
  // edge route. The Supabase login callback (auth/) and the ops Google connect
  // callback both finish an OAuth round-trip and must not be double-handled.
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|auth/|api/v1/agents/google/callback|api/mcp/|.*\\.(?:svg|png|jpg|ico)).*)",
  ],
};
