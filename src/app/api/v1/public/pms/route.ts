/**
 * GET /api/v1/public/pms
 *
 * Returns PMS analytics (revenue by month, stay distribution, ADR)
 * for the tenant associated with the API key.
 *
 * Headers required:
 *   Authorization: Bearer hgm_<your_key>
 *
 * Query params (all optional):
 *   ?type=analytics          — revenue/stay/ADR analytics (default)
 *   ?type=connection         — PMS connection status + last sync time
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

  const type = req.nextUrl.searchParams.get("type") ?? "analytics";
  const dataType = type === "connection" ? "" : `?data_type=${type}`;

  const base = new URL(req.url);
  const upstream = await fetch(
    `${base.origin}/api/v1/clients/${auth.tenantId}/pms${dataType}`,
    { headers: { "X-Dashboard-Session": "1" }, signal: AbortSignal.timeout(25000) }
  );

  const data = await upstream.json();
  return NextResponse.json(data, { status: upstream.status, headers: CORS });
}
