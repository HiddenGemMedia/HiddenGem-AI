import { NextResponse } from "next/server";
import { getOpsAuthUrl, isOpsGoogleConnected } from "@/lib/google-ops/oauth";

export async function GET(req: Request) {
  const dashSession = req.headers.get("X-Dashboard-Session");
  if (!dashSession) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const connected = await isOpsGoogleConnected();
  if (connected) return NextResponse.json({ connected: true });

  // Redirect to Google consent screen
  return NextResponse.redirect(getOpsAuthUrl());
}

export async function DELETE(req: Request) {
  const dashSession = req.headers.get("X-Dashboard-Session");
  if (!dashSession) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { getOpsDb } = await import("@/lib/supabase/ops-service");
  await getOpsDb().from("ops_google_tokens").delete().neq("id", "00000000-0000-0000-0000-000000000000");
  return NextResponse.json({ disconnected: true });
}
