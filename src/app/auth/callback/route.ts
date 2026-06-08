import { createSupabaseServerClient } from "@/lib/supabase/server";
import { NextRequest, NextResponse } from "next/server";

export async function GET(req: NextRequest) {
  const code = req.nextUrl.searchParams.get("code");
  const origin = req.nextUrl.origin;

  if (code) {
    const supabase = await createSupabaseServerClient();
    const { data, error } = await supabase.auth.exchangeCodeForSession(code);

    if (!error && data.user?.email?.endsWith("@hiddengem.media")) {
      return NextResponse.redirect(`${origin}/`);
    }

    // Wrong domain or error — sign out and show error
    await supabase.auth.signOut();
  }

  return NextResponse.redirect(`${origin}/?auth_error=domain`);
}
