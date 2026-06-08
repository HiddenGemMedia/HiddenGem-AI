import { createServerClient } from "@supabase/ssr";
import { NextRequest, NextResponse } from "next/server";

// Netlify resolves req.nextUrl.origin to the deploy-specific URL (abc123--site.netlify.app).
// Build the public-facing origin from headers/env so redirect_to matches Supabase's allowlist.
function getPublicOrigin(req: NextRequest): string {
  // 1. Netlify injects URL env as the main production URL at runtime
  if (process.env.URL) return process.env.URL;
  // 2. Netlify sets x-forwarded-host to the host the browser requested
  const fwdHost = req.headers.get("x-forwarded-host");
  if (fwdHost) {
    const proto = req.headers.get("x-forwarded-proto") ?? "https";
    return `${proto}://${fwdHost}`;
  }
  // 3. Local dev fallback
  return req.nextUrl.origin;
}

export async function GET(req: NextRequest) {
  const origin = getPublicOrigin(req);

  const cookiesToSet: { name: string; value: string; options: Record<string, unknown> }[] = [];

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return req.cookies.getAll();
        },
        setAll(cs) {
          cs.forEach((c) => cookiesToSet.push(c as { name: string; value: string; options: Record<string, unknown> }));
        },
      },
    }
  );

  const { data } = await supabase.auth.signInWithOAuth({
    provider: "google",
    options: {
      redirectTo: `${origin}/auth/callback`,
      skipBrowserRedirect: true,
    },
  });

  if (data?.url) {
    const res = NextResponse.redirect(data.url);
    cookiesToSet.forEach(({ name, value, options }) => {
      res.cookies.set(name, value, options as Parameters<typeof res.cookies.set>[2]);
    });
    return res;
  }

  return NextResponse.redirect(`${origin}/?auth_error=domain`);
}
