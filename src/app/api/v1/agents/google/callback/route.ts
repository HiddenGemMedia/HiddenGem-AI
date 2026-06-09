import { NextResponse } from "next/server";
import { exchangeOpsCode, saveOpsTokens } from "@/lib/google-ops/oauth";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  const error = url.searchParams.get("error");

  if (error || !code) {
    return NextResponse.redirect(new URL("/agents?google=error", req.url));
  }

  try {
    const tokens = await exchangeOpsCode(code);
    await saveOpsTokens(tokens);
    return NextResponse.redirect(new URL("/agents?google=connected", req.url));
  } catch (err) {
    console.error("[ops/google/callback]", err);
    return NextResponse.redirect(new URL("/agents?google=error", req.url));
  }
}
