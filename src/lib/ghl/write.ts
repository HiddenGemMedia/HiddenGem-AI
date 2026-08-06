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
const MAX_429_RETRIES = 3;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// GHL rate-limits at 100 requests / 10s and 429s the overflow. Honor Retry-After
// when present, else exponential backoff (0.6s, 1.2s, 2.4s...) capped at 10s.
function backoffMs(res: Response, attempt: number): number {
  const ra = Number(res.headers.get("retry-after"));
  if (Number.isFinite(ra) && ra > 0) return Math.min(ra * 1000, 10_000);
  return Math.min(600 * 2 ** attempt, 10_000);
}

/** Thrown if any code ever tries to use this write path for a non-upsert URL. */
export class GhlWriteScopeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GhlWriteScopeError";
  }
}

// Real host+path lock on the value actually handed to fetch(). Exactly two
// writes are permitted: POST /contacts/upsert (the booking push) and
// PUT /contacts/{id} (setGhlContactSource - body is built inside this module
// and only ever carries `source`, so it cannot mutate anything else). If a
// future edit makes a fetch target variable, this catches a non-allowlisted
// host/path/method instead of silently permitting it.
function assertWriteTarget(target: string, method: "POST" | "PUT"): void {
  let u: URL;
  try {
    u = new URL(target);
  } catch {
    throw new GhlWriteScopeError(`[GHL-WRITE-GUARD] Blocked malformed write target: ${target}`);
  }
  const ok =
    u.protocol === "https:" &&
    u.host === "services.leadconnectorhq.com" &&
    ((method === "POST" && u.pathname === "/contacts/upsert") ||
      (method === "PUT" && /^\/contacts\/[A-Za-z0-9]{8,64}$/.test(u.pathname)));
  if (!ok) {
    throw new GhlWriteScopeError(
      `[GHL-WRITE-GUARD] Blocked ${method} to ${target}; only POST ${UPSERT_URL} and PUT /contacts/{id} (source-only) are permitted.`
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
  couponCode?: string; // promo/coupon code used on the booking -> coupon_code (TEXT)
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
  push("coupon_code", p.couponCode);
  return out;
}

/**
 * Upsert (dedups on email) a booking as a GHL contact tagged `direct booking`.
 * Returns the contact id and whether GHL CREATED the contact (isNew) - GHL only
 * applies `source` at creation, so pre-existing contacts keep a blank source
 * unless healed afterwards (see setGhlContactSource). isNew is null when the
 * API response doesn't say. Throws GhlAuthError on 401/403 (token scope), or a
 * generic Error on any other non-2xx / timeout.
 */
export async function upsertGhlContact(opts: {
  locationId: string;
  token: string;
  source?: string;
  contact: GhlBookingContact;
}): Promise<{ id: string | null; isNew: boolean | null }> {
  const { locationId, token, contact: p } = opts;
  // Host + path lock: this call may ONLY ever hit the upsert endpoint.
  assertWriteTarget(UPSERT_URL, "POST");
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
      const data = (await res.json().catch(() => ({}))) as { contact?: { id?: string }; new?: boolean; message?: string };
      return { res, data };
    } finally {
      clearTimeout(timer);
    }
  };

  // Retry on 429 (rate limit) with backoff before treating anything as an error.
  const sendWithBackoff = async (payload: Record<string, unknown>) => {
    let r = await send(payload);
    for (let attempt = 0; r.res.status === 429 && attempt < MAX_429_RETRIES; attempt++) {
      await sleep(backoffMs(r.res, attempt));
      r = await send(payload);
    }
    return r;
  };

  let { res, data } = await sendWithBackoff(body);
  // GHL 400s the WHOLE contact on a bad phone. It surfaces this several ways -
  // "invalid phone", or "Invalid country calling code" / "dial code" when it
  // can't parse the number's country prefix. Email is the dedup key, so a bad
  // phone must not drop the guest: retry once without the phone so it still lands.
  if (res.status === 400 && body.phone && /phone|country|calling code|dial/i.test(JSON.stringify(data))) {
    const noPhone = { ...body };
    delete noPhone.phone;
    ({ res, data } = await sendWithBackoff(noPhone));
  }
  if (res.status === 401 || res.status === 403) {
    throw new GhlAuthError(
      `GHL rejected the token (HTTP ${res.status}) — it needs contacts.write scope: ${JSON.stringify(data).slice(0, 200)}`
    );
  }
  if (!res.ok) {
    throw new Error(`GHL upsert ${res.status}: ${JSON.stringify(data).slice(0, 300)}`);
  }
  return { id: data.contact?.id ?? null, isNew: typeof data.new === "boolean" ? data.new : null };
}

/**
 * Set the attribution `source` on an existing contact. GHL's upsert only
 * applies `source` when it CREATES a contact - guests who already existed in
 * the CRM (imports, website forms, manual adds) keep a blank source no matter
 * how many bookings we push. The push route calls this to stamp those blanks
 * (per ops request: "HG-AI"). The body is built HERE and carries `source` and
 * nothing else - combined with the PUT path lock in assertWriteTarget, this
 * write can never touch any other contact field.
 */
export async function setGhlContactSource(opts: {
  token: string;
  contactId: string;
  source: string;
}): Promise<void> {
  const { token, contactId, source } = opts;
  if (!token || !contactId || !source) throw new Error("token, contactId and source are required");
  const url = `${BASE}/contacts/${contactId}`;
  assertWriteTarget(url, "PUT");

  const putOnce = async () => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    try {
      return await fetch(url, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${token}`,
          Version: API_VERSION,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({ source }),
        signal: ctrl.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  };

  let res = await putOnce();
  for (let attempt = 0; res.status === 429 && attempt < MAX_429_RETRIES; attempt++) {
    await sleep(backoffMs(res, attempt));
    res = await putOnce();
  }
  if (res.status === 401 || res.status === 403) {
    const body = await res.text().catch(() => "");
    throw new GhlAuthError(`GHL rejected the token (HTTP ${res.status}) on source update: ${body.slice(0, 200)}`);
  }
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`GHL source update ${res.status}: ${body.slice(0, 300)}`);
  }
}
