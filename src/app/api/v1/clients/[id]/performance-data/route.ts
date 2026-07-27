import { NextRequest } from "next/server";
import { getServiceClient } from "@/lib/supabase/service";
import { sheetDataCutoff } from "@/lib/sheet-data-cutoff";
import { error } from "@/lib/api/response";
import { NextResponse } from "next/server";

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (req.headers.get("X-Dashboard-Session") !== "1") {
    return error("UNAUTHORIZED", "Dashboard session required");
  }
  const { id } = await params;
  const db = getServiceClient();
  const { data, error: dbErr } = await db
    .from("monthly_performance")
    .select("*")
    .eq("tenant_id", id)
    .lt("month_date", sheetDataCutoff()) // sheet data: never show the in-progress month
    .order("month_date", { ascending: true });
  if (dbErr) return error("INTERNAL_ERROR", dbErr.message);
  return NextResponse.json({ rows: data ?? [] });
}
