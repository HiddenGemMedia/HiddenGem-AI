import { NextResponse } from "next/server";
import { getOpsAuthUrl, isOpsGoogleConnected, disconnectOpsGoogle } from "@/lib/google-ops/oauth";

// Per-user Google connections: each agent user connects THEIR OWN account.
// Identity comes from the verified X-User-Email header set by middleware.
export async function GET(req: Request) {
  const dashSession = req.headers.get("X-Dashboard-Session");
  if (!dashSession) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const email = req.headers.get("X-User-Email");
  if (!email) return NextResponse.json({ error: "No user session" }, { status: 401 });

  const connected = await isOpsGoogleConnected(email);
  if (connected) return NextResponse.json({ connected: true, user: email });

  // Redirect to Google consent screen, pre-selecting the user's account
  return NextResponse.redirect(getOpsAuthUrl(email));
}

export async function DELETE(req: Request) {
  const dashSession = req.headers.get("X-Dashboard-Session");
  if (!dashSession) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const email = req.headers.get("X-User-Email");
  if (!email) return NextResponse.json({ error: "No user session" }, { status: 401 });

  await disconnectOpsGoogle(email);
  return NextResponse.json({ disconnected: true, user: email });
}
