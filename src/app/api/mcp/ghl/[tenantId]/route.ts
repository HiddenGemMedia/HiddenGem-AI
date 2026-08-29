import { NextRequest } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { decryptToken } from "@/lib/crypto/credentials";
import { findGhlWriteInRpcBody } from "@/lib/ghl/read-only";
import { NET_TIMEOUT, deadlineFetch } from "@/lib/net/timeout";

// Edge runtime: no function timeout, required for SSE streaming to Anthropic's MCP client
export const runtime = "edge";

const GHL_MCP_URL = "https://services.leadconnectorhq.com/mcp/";

function getDb() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false }, global: { fetch: deadlineFetch(NET_TIMEOUT.bulk) } }
  );
}

// MCP session headers that must be forwarded in both directions.
const MCP_PASSTHROUGH_HEADERS = ["mcp-session-id", "last-event-id"];

function forwardMcpHeaders(from: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  for (const h of MCP_PASSTHROUGH_HEADERS) {
    const v = from.get(h);
    if (v) out[h] = v;
  }
  return out;
}

// Anthropic calls this proxy with: Authorization: Bearer <CRON_SECRET>
// We look up the tenant's GHL credentials and forward with proper headers.
export async function POST(req: NextRequest, { params }: { params: Promise<{ tenantId: string }> }) {
  const { tenantId } = await params;

  const internalSecret = process.env.CRON_SECRET;
  if (!internalSecret || req.headers.get("authorization") !== `Bearer ${internalSecret}`) {
    return new Response("Unauthorized", { status: 401 });
  }

  const db = getDb();
  const { data: conn } = await db
    .from("ghl_connections")
    .select("access_token, location_id")
    .eq("tenant_id", tenantId)
    .eq("is_active", true)
    .maybeSingle();

  if (!conn) return new Response("No active GHL connection for tenant", { status: 404 });

  const accessToken = await decryptToken(conn.access_token);

  const body = await req.text();

  // READ-ONLY enforcement: client CRM tokens exist to pull data into reports,
  // never to mutate a client's GHL account. Block any tools/call that is not
  // unambiguously a read before it leaves the platform.
  const writeAttempt = findGhlWriteInRpcBody(body);
  if (writeAttempt) {
    console.error(`[GHL-SAFEGUARD] BLOCKED MCP write for tenant ${tenantId}: ${writeAttempt}`);
    return new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        error: { code: -32603, message: `Blocked: GHL access from this platform is read-only (attempted: ${writeAttempt})` },
        id: null,
      }),
      { status: 403, headers: { "Content-Type": "application/json" } }
    );
  }

  let ghlRes: Response;
  try {
    ghlRes = await fetch(GHL_MCP_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Accept": "application/json, text/event-stream",
        "Authorization": `Bearer ${accessToken}`,
        "locationId": conn.location_id,
        ...forwardMcpHeaders(req.headers),
      },
      body,
      signal: AbortSignal.timeout(8000),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "GHL MCP timeout";
    console.error(`[ghl-mcp proxy] POST failed for tenant ${tenantId}:`, msg);
    return new Response(JSON.stringify({ error: msg }), { status: 504, headers: { "Content-Type": "application/json" } });
  }

  // If GHL rejects the token, mark the connection so future requests skip it immediately
  if (ghlRes.status === 401 || ghlRes.status === 403) {
    const errMsg = `Token rejected by GHL (${ghlRes.status}) - please reconnect in Settings`;
    await db.from("ghl_connections")
      .update({ last_error: errMsg, last_checked_at: new Date().toISOString() })
      .eq("tenant_id", tenantId);
    console.error(`[ghl-mcp proxy] Token rejected for tenant ${tenantId}: HTTP ${ghlRes.status}`);
  }

  const contentType = ghlRes.headers.get("Content-Type") ?? "application/json";
  return new Response(ghlRes.body, {
    status: ghlRes.status,
    headers: {
      "Content-Type": contentType,
      // Forward session-continuity headers from GHL → Anthropic
      ...forwardMcpHeaders(ghlRes.headers),
    },
  });
}

// MCP also uses GET for SSE-based transports - forward as-is
export async function GET(req: NextRequest, { params }: { params: Promise<{ tenantId: string }> }) {
  const { tenantId } = await params;

  const internalSecret = process.env.CRON_SECRET;
  if (!internalSecret || req.headers.get("authorization") !== `Bearer ${internalSecret}`) {
    return new Response("Unauthorized", { status: 401 });
  }

  const db = getDb();
  const { data: conn } = await db
    .from("ghl_connections")
    .select("access_token, location_id")
    .eq("tenant_id", tenantId)
    .eq("is_active", true)
    .maybeSingle();

  if (!conn) return new Response("No active GHL connection for tenant", { status: 404 });

  const accessToken = await decryptToken(conn.access_token);

  const url = new URL(GHL_MCP_URL);
  req.nextUrl.searchParams.forEach((v, k) => url.searchParams.set(k, v));

  let ghlRes: Response;
  try {
    ghlRes = await fetch(url.toString(), {
      method: "GET",
      headers: {
        "Accept": "application/json, text/event-stream",
        "Authorization": `Bearer ${accessToken}`,
        "locationId": conn.location_id,
        ...forwardMcpHeaders(req.headers),
      },
      signal: AbortSignal.timeout(8000),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "GHL MCP timeout";
    console.error(`[ghl-mcp proxy] GET failed for tenant ${tenantId}:`, msg);
    return new Response(JSON.stringify({ error: msg }), { status: 504, headers: { "Content-Type": "application/json" } });
  }

  const contentType = ghlRes.headers.get("Content-Type") ?? "application/json";
  return new Response(ghlRes.body, {
    status: ghlRes.status,
    headers: {
      "Content-Type": contentType,
      ...forwardMcpHeaders(ghlRes.headers),
    },
  });
}
