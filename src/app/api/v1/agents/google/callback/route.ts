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

  // The connection belongs to the logged-in user - middleware verified the
  // session and set this header (the browser carries cookies through the
  // top-level redirect from Google).
  const userEmail = req.headers.get("X-User-Email");

  if (error || !code || !userEmail) {
    return NextResponse.redirect(`${origin}/agents?google=error`);
  }

  try {
    const tokens = await exchangeOpsCode(code);
    await saveOpsTokens(tokens, userEmail);
    return NextResponse.redirect(`${origin}/agents?google=connected`);
  } catch (err) {
    console.error("[ops/google/callback]", err);
    return NextResponse.redirect(`${origin}/agents?google=error`);
  }
}
