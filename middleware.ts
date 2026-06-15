import { createServerClient } from "@supabase/ssr";
import { NextRequest, NextResponse } from "next/server";

// Routes under /api/v1/ that have their own auth and must NOT require a session.
// Everything else under /api/v1/ is a dashboard route that requires a valid Supabase session.
const SELF_AUTHED_PREFIXES = [
  "/api/v1/public",   // Bearer API-key auth (matches /api/v1/public and /api/v1/public/*)
  "/api/v1/cron",     // CRON_SECRET Bearer auth (called by Netlify scheduler)
  "/api/v1/webhooks", // Bearer API-key auth (called by external systems)
  "/api/v1/agents/chat-events", // Google Chat events - verified in-route via Google-signed JWT
];

export async function middleware(request: NextRequest) {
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

  // getUser() contacts the Supabase Auth server - safe for auth decisions.
  const { data: { user } } = await supabase.auth.getUser();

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
    if (!user && !isCronCaller) {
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
  if (user) {
    requestHeaders.set("X-Dashboard-Session", "1");
    if (user.email) requestHeaders.set("X-User-Email", user.email);
    const fullName = (user.user_metadata?.full_name ?? user.user_metadata?.name ?? "") as string;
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
