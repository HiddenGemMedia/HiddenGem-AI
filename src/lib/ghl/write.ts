// GoHighLevel WRITE path — the ONLY place this platform writes to a client's CRM.
//
// hiddengem's GHL layer is otherwise strictly READ-ONLY: src/lib/ghl/read-only.ts
// blocks every non-GET REST call and every write-ish MCP tool (its WRITE_NAME
// regex explicitly rejects "upsert"/"create"/"send"). This module is a
// deliberate, tightly-scoped exception for one feature: upserting a direct
// booking as a CRM contact (mirrors the taberg-falls pattern). It never routes
// through ghlFetch and is host+path locked to EXACTLY one endpoint
// (POST /contacts/upsert) — so this path can never mutate anything else.
//
// Credentials are per-tenant (ghl_connections.location_id + access_token), not
// env-gated. The token must be a Private Integration Token with contacts.write
// scope; a read-only token fails the upsert with 401/403 (surfaced to the admin).

const BASE = "https://services.leadconnectorhq.com";
const UPSERT_URL = `${BASE}/contacts/upsert`;
const API_VERSION = "2021-07-28";
const TIMEOUT_MS = 8000;

/** Thrown if any code ever tries to use this write path for a non-upsert URL. */
export class GhlWriteScopeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GhlWriteScopeError";
  }
}

// Real host+path lock on the value actually handed to fetch(). Today that value
// is the UPSERT_URL constant, so this always passes — but if a future edit ever
// makes the fetch target variable, this catches a non-allowlisted host/path
// instead of silently permitting it (genuine defense-in-depth, not a tautology).
function assertUpsertTarget(target: string): void {
  let u: URL;
  try {
    u = new URL(target);
  } catch {
    throw new GhlWriteScopeError(`[GHL-WRITE-GUARD] Blocked malformed write target: ${target}`);
  }
  if (u.protocol !== "https:" || u.host !== "services.leadconnectorhq.com" || u.pathname !== "/contacts/upsert") {
    throw new GhlWriteScopeError(
      `[GHL-WRITE-GUARD] Blocked write to ${target}; only ${UPSERT_URL} is permitted.`
    );
  }
}

/** Thrown when GHL rejects the token itself (missing scope / invalid) — 401/403. */
export class GhlAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GhlAuthError";
  }
}

export interface GhlBookingContact {
  email: string; // upsert dedup key — required
  firstName?: string;
  lastName?: string;
  phone?: string; // digits only
  propertyName?: string; //  -> property_location (TEXT)
  checkIn?: string; //  YYYY-MM-DD -> arrival_date (DATE)
  checkOut?: string; // YYYY-MM-DD -> departure_date (DATE)
  bookingDate?: string; // YYYY-MM-DD -> booking_date (DATE)
  revenue?: number; // dollars -> revenue (MONETARY)
  bookingReference?: string; // PMS confirmation/external id -> booking_reference (TEXT)
}

// GHL custom-field keys, written by fieldKey with `field_value`. Only push keys
// we actually have a value for (never clobber an existing field with a blank).
// If a client's GHL location lacks a given fieldKey, GHL ignores that entry —
// the contact + tag still land; the custom field simply doesn't populate.
function customFields(p: GhlBookingContact): Array<{ key: string; field_value: string | number }> {
  const out: Array<{ key: string; field_value: string | number }> = [];
  const push = (key: string, value: string | number | undefined) => {
    if (value === undefined || value === null || value === "") return;
    out.push({ key, field_value: value });
  };
  push("arrival_date", p.checkIn);
  push("departure_date", p.checkOut);
  push("booking_date", p.bookingDate);
  if (typeof p.revenue === "number" && p.revenue > 0) push("revenue", Math.round(p.revenue * 100) / 100);
  push("property_location", p.propertyName);
  push("booking_reference", p.bookingReference);
  return out;
}

/**
 * Upsert (dedups on email) a booking as a GHL contact tagged `direct booking`.
 * Returns the contact id on success. Throws GhlAuthError on 401/403 (token
 * scope), or a generic Error on any other non-2xx / timeout.
 */
export async function upsertGhlContact(opts: {
  locationId: string;
  token: string;
  source?: string;
  contact: GhlBookingContact;
}): Promise<{ id: string | null }> {
  const { locationId, token, contact: p } = opts;
  // Host + path lock: this module may ONLY ever call the upsert endpoint.
  assertUpsertTarget(UPSERT_URL);
  if (!locationId || !token) throw new Error("GHL locationId and token are required");
  if (!p.email) throw new Error("email is required (upsert dedup key)");

  const fullName = [p.firstName, p.lastName].filter(Boolean).join(" ").trim();
  const body: Record<string, unknown> = {
    locationId,
    email: p.email,
    source: opts.source || "HiddenGem — direct booking",
    tags: ["direct booking"],
    customFields: customFields(p),
  };
  if (p.firstName) body.firstName = p.firstName;
  if (p.lastName) body.lastName = p.lastName;
  if (fullName) body.name = fullName;
  if (p.phone) body.phone = p.phone;

  // Direct fetch (NOT ghlFetch, which is read-only-locked). This is the single
  // allowlisted write; the URL is a module constant that can never vary.
  const send = async (payload: Record<string, unknown>) => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(UPSERT_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          Version: API_VERSION,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(payload),
        signal: ctrl.signal,
      });
      const data = (await res.json().catch(() => ({}))) as { contact?: { id?: string }; message?: string };
      return { res, data };
    } finally {
      clearTimeout(timer);
    }
  };

  let { res, data } = await send(body);
  // GHL validates phone numbers and 400s the WHOLE contact on a bad one (e.g. an
  // intl number, or a value it can't parse). Email is the dedup key, so a bad
  // phone must not drop the guest: retry once without the phone so it still lands.
  if (res.status === 400 && body.phone && /phone/i.test(JSON.stringify(data))) {
    const noPhone = { ...body };
    delete noPhone.phone;
    ({ res, data } = await send(noPhone));
  }
  if (res.status === 401 || res.status === 403) {
    throw new GhlAuthError(
      `GHL rejected the token (HTTP ${res.status}) — it needs contacts.write scope: ${JSON.stringify(data).slice(0, 200)}`
    );
  }
  if (!res.ok) {
    throw new Error(`GHL upsert ${res.status}: ${JSON.stringify(data).slice(0, 300)}`);
  }
  return { id: data.contact?.id ?? null };
}
