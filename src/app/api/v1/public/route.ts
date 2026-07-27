/**
 * GET /api/v1/public
 * Returns the list of available public API endpoints.
 * No auth required - just discovery.
 */
import { NextResponse } from "next/server";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
};

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS });
}

export async function GET() {
  return NextResponse.json({
    version: "1",
    auth: "Authorization: Bearer hgm_<your_api_key>",
    note: "API keys are scoped per client. Contact HiddenGem Media to obtain a key.",
    endpoints: [
      {
        path: "/api/v1/public/revenue-intelligence",
        method: "GET",
        description: "Portfolio revenue KPIs, monthly trend, per-property breakdown, lost revenue opportunity, YoY comparison",
        params: [{ name: "fields", type: "string", description: "Comma-separated subset: summary,monthlyTrend,propertyBreakdown,bestMonth,worstMonth" }],
        scopes: ["read"],
      },
      {
        path: "/api/v1/public/pricing",
        method: "GET",
        description: "Per-property occupancy windows (30/60/90 days), booked nights, available nights, revenue, ADR",
        scopes: ["read"],
      },
      {
        path: "/api/v1/public/pms",
        method: "GET",
        description: "PMS analytics and connection status",
        params: [{ name: "type", type: "analytics | connection", description: "analytics (default) or connection status" }],
        scopes: ["read"],
      },
    ],
  }, { headers: CORS });
}
