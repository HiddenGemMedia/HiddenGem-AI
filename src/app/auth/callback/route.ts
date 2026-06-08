import { createServerClient } from "@supabase/ssr";
import { NextRequest, NextResponse } from "next/server";

export async function GET(req: NextRequest) {
  const code = req.nextUrl.searchParams.get("code");
  const origin = req.nextUrl.origin;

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
