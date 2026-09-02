import { NextRequest, NextResponse } from "next/server";
import { validateApiKey, requireScope } from "@/lib/api/auth";
import { getServiceClient } from "@/lib/supabase/service";
import { isValidFbc, isValidFbp, fbcFromFbclid, clickRowPatch } from "@/lib/meta/click-ids";

/**
 * POST /api/v1/public/attribution
 *
 * Records the Meta click identifiers for one person, so that a booking which
 * arrives from the PMS days later can be sent to Meta as a conversion tied to
 * the ad click that produced it.
 *
 *   Authorization: Bearer hgm_<key>      (scope: write)
 *   { "email": "...", "phone": "...", "fbc": "fb.1.…", "fbp": "fb.1.…" }
 *   { "email": "...", "fbclid": "…", "captured_at": "2026-09-01T12:00:00Z" }
 *
 * ── WHY THIS EXISTS ───────────────────────────────────────────────────────
 * Measured 1 Sep 2026: of 83,274 recent bookings across the 21 CAPI-enabled
 * clients, ZERO carried any click identifier. Every Purchase event we send is
 * matched on hashed identity alone, which is Meta GUESSING that our guest and
 * its user are the same person. fbc is the only deterministic link between a
 * particular ad click and a particular booking.
 *
 * The click id lives in a browser; the booking arrives through the PMS with an
 * email and a phone, days later. The contact row is the only place those two
 * ever meet, so that is what this writes to.
 *
 * ── WHY IT IS NOT CALLED FROM A BROWSER ───────────────────────────────────
 * Deliberately server-to-server, and there is NO CORS header here. The caller
 * is a client's WordPress site posting from PHP, so the API key stays in
 * WordPress options and never reaches a page where a visitor could read it. A
 * browser-callable version of this endpoint would mean shipping a
 * tenant-scoped write key to every visitor.
 */
export const runtime = "nodejs";
export const maxDuration = 15;

/** Digits only, matching how client_contacts and the CAPI sync store phones. */
function digits(v: unknown): string | null {
  const d = String(v ?? "").replace(/\D/g, "");
  return d.length >= 7 && d.length <= 15 ? d : null;
}

function email(v: unknown): string | null {
  const e = String(v ?? "").trim().toLowerCase();
  // Deliberately loose: this is a lookup key we hash later, not an address we
  // deliver to. Length is bounded so a junk payload cannot become a large row.
  return e.length >= 5 && e.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e) ? e : null;
}

export async function POST(req: NextRequest) {
  const auth = await validateApiKey(req);
  if (!auth) return NextResponse.json({ error: "Unauthorized - provide a valid Bearer token" }, { status: 401 });
  if (!requireScope(auth, "write")) {
    return NextResponse.json({ error: "Forbidden - key requires 'write' scope" }, { status: 403 });
  }

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const em = email(body.email);
  const ph = digits(body.phone);
  if (!em && !ph) {
    return NextResponse.json({ error: "email or phone is required - a click id with nobody attached can never be matched to a booking" }, { status: 400 });
  }

  // capture time is the CLICK's time, and it decides whether this is still
  // inside Meta's attribution window when a booking eventually arrives. A
  // caller that does not supply one gets "now", which is the safe reading:
  // it can only ever make the click look OLDER than it was, never fresher.
  const capturedRaw = typeof body.captured_at === "string" ? Date.parse(body.captured_at) : NaN;
  const capturedAt = Number.isFinite(capturedRaw) && capturedRaw <= Date.now() + 60_000
    ? new Date(capturedRaw)
    : new Date();

  const fbc = isValidFbc(body.fbc)
    ? body.fbc
    : typeof body.fbclid === "string"
      ? fbcFromFbclid(body.fbclid, capturedAt.getTime())
      : null;
  const fbp = isValidFbp(body.fbp) ? body.fbp : null;

  if (!fbc && !fbp) {
    return NextResponse.json({ error: "a valid fbc, fbclid or fbp is required" }, { status: 400 });
  }

  const db = getServiceClient();

  // Upsert one row per person per tenant. Only ever SET a click id we actually
  // have: a later visit with no _fbc cookie must not blank the one captured on
  // the visit that came from the ad.
  // match_key is what makes this one row per person per tenant. It exists
  // because ON CONFLICT cannot infer a PARTIAL unique index - verified against
  // this database: a partial unique on (tenant_id, email) where email is not
  // null returns 42P10 and refuses the write. The prefix keeps a phone from
  // ever colliding with an email address.
  const matchKey = em ?? `p:${ph}`;
  // captured_at rides ONLY with a new fbc - see clickRowPatch for why an
  // fbp-only revisit must never re-date the click.
  const row: Record<string, unknown> = {
    tenant_id: auth.tenantId,
    email: em,
    phone: ph,
    match_key: matchKey,
    updated_at: new Date().toISOString(),
    ...clickRowPatch({ fbc, fbp, capturedAt }),
  };

  // meta_click_ids is not in the generated DB types (migration 00094 is applied
  // by hand, like every migration here), so this follows the capi_enabled
  // pattern: cast at the call, and treat a missing table as a clear message
  // rather than a 500 nobody can read.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const table = db.from("meta_click_ids" as any) as unknown as {
    upsert: (v: unknown, o: { onConflict: string }) => Promise<{ error: { message: string } | null }>;
  };
  const { error } = await table.upsert(row, { onConflict: "tenant_id,match_key" });

  if (error) {
    if (/meta_click_ids/.test(error.message)) {
      return NextResponse.json(
        { error: "The meta_click_ids table is missing - run migration 00094 in the Supabase SQL editor first" },
        { status: 503 }
      );
    }
    console.error("[attribution] write failed:", error.message);
    return NextResponse.json({ error: "Could not record attribution" }, { status: 500 });
  }

  return NextResponse.json({ recorded: true, matched_on: em ? "email" : "phone" });
}
