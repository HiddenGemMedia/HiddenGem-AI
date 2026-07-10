import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase/service";
import { canUseChat } from "@/lib/chat-access";

function isDashboard(req: NextRequest) {
  return req.headers.get("X-Dashboard-Session") === "1";
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  if (!isDashboard(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  // Admin-managed chat allowlist; email is the middleware-verified header
  if (!(await canUseChat(req.headers.get("X-User-Email")))) {
    return NextResponse.json({ error: "Chat access is turned off for your account" }, { status: 403 });
  }

  const { id } = await params;
  const userId = req.nextUrl.searchParams.get("user_id");
  const db = getServiceClient();

  const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();

  let query = db
    .from("conversations")
    .select("id, title, created_at, updated_at")
    .eq("tenant_id", id)
    .gte("updated_at", thirtyDaysAgo)
    .order("updated_at", { ascending: false })
    .limit(50);

  if (userId) query = query.eq("user_id", userId);

  const { data, error } = await query;

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ conversations: data ?? [] });
}
