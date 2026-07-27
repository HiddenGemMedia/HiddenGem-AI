import { NextRequest } from "next/server";
import { error, ok } from "@/lib/api/response";
import { getServiceClient } from "@/lib/supabase/service";
import { sheetDataCutoff } from "@/lib/sheet-data-cutoff";

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (req.headers.get("X-Dashboard-Session") !== "1") return error("UNAUTHORIZED", "Unauthorized");
  const { id } = await params;
  const db = getServiceClient();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error: dbErr } = await (db as any)
    .from("ads_roi")
    .select("*")
    .eq("tenant_id", id)
    .lt("month", sheetDataCutoff()) // sheet data: never show the in-progress month
    .order("month", { ascending: false })
    .order("campaign_type");
  if (dbErr) return error("INTERNAL_ERROR", dbErr.message);
  return ok({ rows: data ?? [], synced_at: data?.[0]?.synced_at ?? null });
}
