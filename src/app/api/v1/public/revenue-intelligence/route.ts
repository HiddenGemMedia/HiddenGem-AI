/**
 * GET /api/v1/public/revenue-intelligence
 *
 * Public endpoint — authenticates via API key (Bearer token).
 * Tenant is derived from the key; no client ID needed in the URL.
 *
 * Headers required:
 *   Authorization: Bearer hgm_<your_key>
 *
 * Optional query params:
 *   ?fields=summary,monthlyTrend,propertyBreakdown  (comma-separated subset)
 *
 * Response: same shape as the internal revenue-intelligence route.
 */

import { NextRequest, NextResponse } from "next/server";
import { validateApiKey, requireScope } from "@/lib/api/auth";

export const maxDuration = 30;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
};

// Handle preflight
export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS });
}

export async function GET(req: NextRequest) {
  // API key auth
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

  // Proxy to the internal route using the tenant from the key
  const base = new URL(req.url);
  const internalUrl = `${base.origin}/api/v1/clients/${auth.tenantId}/revenue-intelligence`;
  const upstream = await fetch(internalUrl, {
    headers: { "X-Dashboard-Session": "1" },
    signal: AbortSignal.timeout(25000),
  });

  const data = await upstream.json();

  // Optional field filtering: ?fields=summary,monthlyTrend
  const fieldsParam = req.nextUrl.searchParams.get("fields");
  const filtered = fieldsParam
    ? Object.fromEntries(
        fieldsParam.split(",").map(f => f.trim()).filter(f => f in data).map(f => [f, data[f]])
      )
    : data;

  return NextResponse.json(filtered, {
    status: upstream.status,
    headers: CORS,
  });
}
