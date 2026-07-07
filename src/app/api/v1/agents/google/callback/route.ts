import { createServerClient } from "@supabase/ssr";
import { NextRequest, NextResponse } from "next/server";
import { exchangeOpsCode, saveOpsTokens } from "@/lib/google-ops/oauth";

// On Netlify, req.nextUrl.origin resolves to the deploy-specific URL - build
// the public origin from env/headers so redirects land on the real domain.
function getPublicOrigin(req: NextRequest): string {
  if (process.env.URL) return process.env.URL;
  const fwdHost = req.headers.get("x-forwarded-host");
  if (fwdHost) {
    const proto = req.headers.get("x-forwarded-proto") ?? "https";
    return `${proto}://${fwdHost}`;
  }
  return req.nextUrl.origin;
}

export async function GET(req: NextRequest) {
  const origin = getPublicOrigin(req);
  const code = req.nextUrl.searchParams.get("code");
  const error = req.nextUrl.searchParams.get("error");

  // Build the redirect responses up front and bind Supabase to them. The user
  // sits on Google's consent screen long enough that their access token often
  // expires; when they return, getUser() refreshes it and ROTATES the session
  // cookie. Those refreshed cookies must ride back on the redirect that carries
  // the user to /agents - otherwise the browser keeps the now-consumed token
  // and the next request logs them out. (This route is excluded from middleware
  // so it owns its own session cookie handling, exactly like /auth/callback.)
  const connected = NextResponse.redirect(`${origin}/agents?google=connected`);
  const errored = NextResponse.redirect(`${origin}/agents?google=error`);

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return req.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value, options }) => {
            connected.cookies.set(name, value, options);
            errored.cookies.set(name, value, options);
          });
        },
      },
    }
  );

  // Identity comes from the verified app session, not from Google.
  const { data: { user } } = await supabase.auth.getUser();
  const userEmail = user?.email ?? null;

  if (error || !code || !userEmail) {
    return errored;
  }

  try {
    const tokens = await exchangeOpsCode(code);
    await saveOpsTokens(tokens, userEmail);
    return connected;
  } catch (err) {
    console.error("[ops/google/callback]", err);
    return errored;
  }
}
