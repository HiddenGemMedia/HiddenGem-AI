import { createServerClient } from "@supabase/ssr";
import { NextRequest, NextResponse } from "next/server";

// On Netlify, req.nextUrl.origin resolves to the deploy-specific URL.
// Use URL env var (Netlify's main site URL) or x-forwarded-host for the real public origin.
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
  const code = req.nextUrl.searchParams.get("code");
  const origin = getPublicOrigin(req);

  if (code) {
    const successResponse = NextResponse.redirect(`${origin}/`);
    const errorResponse = NextResponse.redirect(`${origin}/?auth_error=domain`);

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
              successResponse.cookies.set(name, value, options);
            });
          },
        },
      }
    );

    const { data, error } = await supabase.auth.exchangeCodeForSession(code);

    if (!error && data.user?.email?.endsWith("@hiddengem.media")) {
      return successResponse;
    }

    if (error) {
      // PKCE mismatch or expired code — tell user to try again
      return NextResponse.redirect(`${origin}/?auth_error=retry`);
    }

    // Wrong domain — sign out
    await supabase.auth.signOut();
  }

  return NextResponse.redirect(`${origin}/?auth_error=domain`);
}
