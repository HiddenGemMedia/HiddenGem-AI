// Defense-in-depth: the PMS integration layer is READ-ONLY by design. Our
// platform pulls reservations/properties/reviews from each PMS and never writes
// back - the PMSAdapter interface exposes only fetch* methods, and the only
// legitimate non-GET calls any adapter makes are OAuth token requests and
// Hostfully's pricing /quotes endpoint (which returns a price, it does not
// mutate a reservation).
//
// This guard enforces that invariant at the HTTP layer so that NO code path -
// present or future, a bug, a bad merge, or a compromised dependency - can ever
// issue a write (cancel / modify / create a reservation) to a PMS provider.
// It is the runtime backstop behind the read-only adapter design.
//
// Policy:
//   - GET / HEAD            -> always allowed (all reads)
//   - POST to a known auth  -> allowed (Guesty + Hostaway OAuth token endpoints)
//   - POST to Hostfully     -> allowed ONLY for the /quotes pricing endpoint
//   - anything else (PUT / PATCH / DELETE, or any other POST) -> BLOCKED (throws)
//
// The allowlist is host-locked and derived from the actual endpoints the
// adapters call today, so it permits exactly current behaviour and nothing more.

// Exact, host-locked allowlist of the ONLY legitimate non-GET PMS requests.
const ALLOWED_NON_GET: RegExp[] = [
  // Guesty OAuth2 client-credentials token (open-api + booking hosts)
  /^https:\/\/(open-api|booking)\.guesty\.com\/oauth2\/token(?:\?|$)/i,
  // Hostaway OAuth access token
  /^https:\/\/api\.hostaway\.com\/v1\/accessTokens(?:\?|$)/i,
  // Hostfully pricing quote - returns a price for dates/guests; does NOT create
  // or change a reservation. Versioned path (e.g. /api/v3.3/quotes).
  /^https:\/\/platform\.hostfully\.com\/api\/v[\d.]+\/quotes(?:\?|$)/i,
];

/** Thrown when a non-read PMS request is attempted. This should never fire. */
export class PmsWriteBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PmsWriteBlockedError";
  }
}

/**
 * Pure policy decision (no I/O) - exported for unit testing.
 * Returns true only for reads and the explicitly-allowlisted auth/quote POSTs.
 */
export function isReadOnlyPmsRequest(method: string | undefined, url: string): boolean {
  const m = (method ?? "GET").toUpperCase();
  if (m === "GET" || m === "HEAD") return true;
  if (m === "POST") return ALLOWED_NON_GET.some((re) => re.test(url));
  return false; // PUT / PATCH / DELETE / etc. are never permitted against a PMS
}

/**
 * Drop-in replacement for fetch() used by every PMS adapter. Forwards the
 * request unchanged for allowed (read / auth / quote) calls, and throws before
 * sending for anything that could write to a PMS. Request semantics for allowed
 * calls are identical to calling fetch() directly.
 */
export async function pmsFetch(input: string | URL, init?: RequestInit): Promise<Response> {
  const url = typeof input === "string" ? input : input.toString();
  const method = (init?.method ?? "GET").toUpperCase();

  if (!isReadOnlyPmsRequest(method, url)) {
    let host = "unknown-host";
    try { host = new URL(url).host; } catch { /* keep placeholder */ }
    // Loud and persistent: a blocked call means something tried to write to a
    // PMS. Log (host + method only, never the URL/query which can carry tokens)
    // and refuse to send the request.
    console.error(
      `[PMS-SAFEGUARD] BLOCKED ${method} -> ${host}: the PMS layer is read-only; ` +
        `reservation writes are not permitted from this platform.`
    );
    throw new PmsWriteBlockedError(
      `[PMS-SAFEGUARD] Blocked a non-read ${method} request to PMS host ${host}. ` +
        `This platform only reads from PMS providers; it never cancels or modifies reservations.`
    );
  }

  return fetch(input, init);
}
