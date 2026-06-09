import { NextRequest, NextResponse } from "next/server";
import { exchangeCode, getLongLivedToken } from "@/lib/meta/oauth";
import { getServiceClient } from "@/lib/supabase/service";
import { encryptToken } from "@/lib/crypto/credentials";
import { cookies } from "next/headers";

export async function GET(req: NextRequest) {
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? process.env.URL ?? "";
  const code = req.nextUrl.searchParams.get("code");
  const state = req.nextUrl.searchParams.get("state");

  if (!code) {
    return NextResponse.redirect(`${siteUrl}/?meta_error=missing_code`);
  }

  // Verify CSRF state nonce — prevents an attacker from replacing the agency token
  // by crafting a callback URL with a code from their own Facebook account.
  try {
    const cookieStore = await cookies();
    const storedNonce = cookieStore.get("meta_oauth_nonce")?.value;
    cookieStore.delete("meta_oauth_nonce");

    if (!state || !storedNonce) {
      return NextResponse.redirect(`${siteUrl}/?meta_error=invalid_state`);
    }
    const { nonce } = JSON.parse(Buffer.from(state, "base64url").toString());
    if (nonce !== storedNonce) {
      return NextResponse.redirect(`${siteUrl}/?meta_error=invalid_state`);
    }
  } catch {
    return NextResponse.redirect(`${siteUrl}/?meta_error=invalid_state`);
  }

  try {
    const { shortToken } = await exchangeCode(code);
    const { token, expiresAt } = await getLongLivedToken(shortToken);

    const db = getServiceClient();
    // Replace any existing agency token
    await db.from("meta_agency_tokens").delete().neq("id", "00000000-0000-0000-0000-000000000000");
    await db.from("meta_agency_tokens").insert({
      access_token: await encryptToken(token),
      token_expires_at: expiresAt.toISOString(),
      scopes: ["ads_read", "ads_management", "pages_read_engagement", "business_management"],
    });
  } catch (err) {
    console.error("[meta-ads/callback]", err);
    return NextResponse.redirect(`${siteUrl}/?meta_error=auth_failed`);
  }

  return NextResponse.redirect(`${siteUrl}/?meta_connected=1`);
}
