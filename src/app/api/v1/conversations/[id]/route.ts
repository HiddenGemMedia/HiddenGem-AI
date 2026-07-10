import { NextRequest } from "next/server";
import { validateApiKey } from "@/lib/api/auth";
import { error, ok } from "@/lib/api/response";
import { getServiceClient } from "@/lib/supabase/service";
import { canUseChat } from "@/lib/chat-access";

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const isDashboard = req.headers.get("X-Dashboard-Session") === "1";
  let tenantId: string;

  if (isDashboard) {
    // Admin-managed chat allowlist; email is the middleware-verified header
    if (!(await canUseChat(req.headers.get("X-User-Email")))) {
      return error("FORBIDDEN", "Chat access is turned off for your account");
    }
    const t = req.nextUrl.searchParams.get("tenant_id");
    if (!t) return error("UNAUTHORIZED", "tenant_id required for dashboard session");
    tenantId = t;
  } else {
    const auth = await validateApiKey(req);
    if (!auth) return error("UNAUTHORIZED", "Invalid or missing API key");
    tenantId = auth.tenantId;
  }

  const { id: conversationId } = await params;
  const db = getServiceClient();

  // Scope the delete to the conversation's tenant so a session can only delete
  // its own conversations. Messages are removed via ON DELETE CASCADE.
  const { data, error: dbErr } = await db
    .from("conversations")
    .delete()
    .eq("id", conversationId)
    .eq("tenant_id", tenantId)
    .select("id");

  if (dbErr) return error("INTERNAL_ERROR", dbErr.message);
  if (!data || data.length === 0) return error("NOT_FOUND", "Conversation not found");

  return ok({ deleted: conversationId });
}
