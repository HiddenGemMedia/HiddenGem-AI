import { createServerClient } from "@supabase/ssr";
import { NextRequest, NextResponse } from "next/server";

// Routes under /api/v1/ that have their own auth and must NOT require a session.
// Everything else under /api/v1/ is a dashboard route that requires a valid Supabase session.
const SELF_AUTHED_PREFIXES = [
  "/api/v1/public",   // Bearer API-key auth (matches /api/v1/public and /api/v1/public/*)
  "/api/v1/cron",     // CRON_SECRET Bearer auth (called by Netlify scheduler)
  "/api/v1/webhooks", // Bearer API-key auth (called by external systems)
];

export async function middleware(request: NextRequest) {
  let response = NextResponse.next({ request });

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
          response = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  // Validates the session and refreshes tokens when needed.
  // getUser() contacts the Supabase Auth server — safe for auth decisions.
  const { data: { user } } = await supabase.auth.getUser();

  const { pathname } = request.nextUrl;

  // Enforce session auth on all dashboard API routes
  if (
    pathname.startsWith("/api/v1/") &&
    !SELF_AUTHED_PREFIXES.some((prefix) => pathname.startsWith(prefix))
  ) {
    if (!user) {
      return NextResponse.json(
        { error: "Unauthorized — valid session required" },
        { status: 401 }
      );
    }
  }

  response.headers.set("X-Robots-Tag", "noindex, nofollow, noarchive, nosnippet, noimageindex");
  return response;
}

export const config = {
  // Exclude auth routes (PKCE exchange), static assets, and the MCP edge route
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|auth/|api/mcp/|.*\\.(?:svg|png|jpg|ico)).*)",
  ],
};
