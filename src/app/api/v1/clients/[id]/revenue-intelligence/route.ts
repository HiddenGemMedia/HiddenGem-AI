import { NextRequest, NextResponse } from "next/server";
import { getRevenueIntelligence } from "@/lib/pms/revenue-intelligence";

export const maxDuration = 30;

function isDashboard(req: NextRequest) {
  return req.headers.get("X-Dashboard-Session") === "1";
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  if (!isDashboard(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const data = await getRevenueIntelligence(id);
  return NextResponse.json(data);
}
