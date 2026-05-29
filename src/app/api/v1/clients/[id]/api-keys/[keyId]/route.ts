import { NextRequest } from "next/server";
import { getServiceClient } from "@/lib/supabase/service";
import { ok, error } from "@/lib/api/response";

function isDashboard(req: NextRequest) {
  return req.headers.get("X-Dashboard-Session") === "1";
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; keyId: string }> }
) {
  if (!isDashboard(req)) return error("UNAUTHORIZED", "Dashboard session required");
  const { id, keyId } = await params;
  const db = getServiceClient();
  const { error: dbErr } = await db
    .from("api_keys")
    .delete()
    .eq("id", keyId)
    .eq("tenant_id", id); // ensure the key belongs to this client
  if (dbErr) return error("INTERNAL_ERROR", dbErr.message);
  return ok({ deleted: true });
}
