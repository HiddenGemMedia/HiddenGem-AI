/**
 * GET /api/v1/public/pricing
 *
 * Returns occupancy windows (30/60/90 day) and per-property revenue for
 * the tenant associated with the API key.
 *
 * Headers required:
 *   Authorization: Bearer hgm_<your_key>
 *
 * Response:
 *   { properties: PropertyData[] }  — same shape as the internal pricing route
 */

import { NextRequest, NextResponse } from "next/server";
import { validateApiKey, requireScope } from "@/lib/api/auth";

export const maxDuration = 30;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
};

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS });
}

export async function GET(req: NextRequest) {
  const auth = await validateApiKey(req);
  if (!auth) {
    return NextResponse.json(
      { error: "Unauthorized — provide a valid Bearer token" },
      { status: 401, headers: CORS }
    );
  }
  if (!requireScope(auth, "read")) {
    return NextResponse.json(
      { error: "Forbidden — key requires 'read' scope" },
      { status: 403, headers: CORS }
    );
  }

  const base = new URL(req.url);
  const upstream = await fetch(
    `${base.origin}/api/v1/clients/${auth.tenantId}/pricing`,
    { headers: { "X-Dashboard-Session": "1" }, signal: AbortSignal.timeout(25000) }
  );

  const data = await upstream.json();
  return NextResponse.json(data, { status: upstream.status, headers: CORS });
}
