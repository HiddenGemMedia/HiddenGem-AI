import { createServerClient } from "@supabase/ssr";
import { NextRequest, NextResponse } from "next/server";

// Server-side OAuth initiation: sets the PKCE code verifier via response Set-Cookie
// headers rather than browser JS, which is more reliable across browsers and avoids
// race conditions with signOut cookie-clearing operations.
export async function GET(req: NextRequest) {
  const origin = req.nextUrl.origin;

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
