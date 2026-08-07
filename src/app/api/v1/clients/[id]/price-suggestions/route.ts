import { NextRequest, NextResponse } from "next/server";
import { getPricingReport } from "@/lib/revenue/pricing-service";

export const runtime = "nodejs";
export const maxDuration = 60;

function isDashboard(req: NextRequest) {
  return req.headers.get("X-Dashboard-Session") === "1";
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!isDashboard(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const report = await getPricingReport(id);
  if (!report) return NextResponse.json({ error: "Pricing report unavailable" }, { status: 503 });
  return NextResponse.json(report);
}
