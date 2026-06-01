import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase/service";

function isAdmin(req: NextRequest) {
  const secret = process.env.ADMIN_SECRET ?? process.env.CRON_SECRET;
  return secret && req.headers.get("X-Admin-Secret") === secret;
}

// GET — list all clients with their pixel_id
export async function GET(req: NextRequest) {
  if (!isAdmin(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const db = getServiceClient();
  const { data } = await db
    .from("meta_client_assignments")
    .select("tenant_id, pixel_id, capi_last_sent_at, ad_account_id")
    .order("tenant_id");
  return NextResponse.json({ clients: data ?? [] });
}
