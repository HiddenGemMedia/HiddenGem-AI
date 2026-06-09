import { NextRequest } from "next/server";
import { validateApiKey } from "@/lib/api/auth";
import { error, ok } from "@/lib/api/response";
import { getMetaAuthUrl } from "@/lib/meta/oauth";
import { nanoid } from "nanoid";
import { cookies } from "next/headers";

export async function GET(req: NextRequest) {
  const isDashboard = req.headers.get("X-Dashboard-Session") === "1";

  if (!isDashboard) {
    const auth = await validateApiKey(req);
    if (!auth) return error("UNAUTHORIZED", "Invalid or missing API key");
  }

  const appId = process.env.META_APP_ID;
  if (!appId || appId === "your-meta-app-id") {
    return error("BAD_REQUEST", "META_APP_ID is not configured. Set it in your Netlify environment variables.");
  }

  const nonce = nanoid(16);
  const state = Buffer.from(JSON.stringify({ nonce })).toString("base64url");

  // Store nonce in an httpOnly cookie so the callback can verify it (CSRF protection)
  const cookieStore = await cookies();
  cookieStore.set("meta_oauth_nonce", nonce, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: 600, // 10 minutes
    path: "/",
  });

  const authUrl = getMetaAuthUrl(state);
  return ok({ auth_url: authUrl });
}
