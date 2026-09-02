// Meta click identifiers: what a valid one looks like, and when it is still
// worth sending.
//
// ── WHY THESE ARE VALIDATED HARD ──────────────────────────────────────────
// These arrive from a browser, through a client's WordPress site, into an
// endpoint that writes to our database. Everything here is therefore untrusted
// input on a public write path, and a click id is also the one field we then
// forward verbatim to Meta. A malformed value is not a security problem so much
// as a silent one: Meta accepts the event and matches nothing, which is exactly
// the failure this whole feature exists to remove.
//
// So: exact shapes, bounded lengths, and anything else refused rather than
// stored and forwarded in hope.

/**
 * fbc is Meta's own format: fb.<subdomain index>.<creation ms>.<fbclid>
 *
 * The subdomain index is 0, 1 or 2 depending on where the cookie was set, so it
 * is NOT always 1 - pinning it to 1 would reject perfectly good click ids from
 * sites serving on a bare domain. The fbclid tail is opaque base64url-ish and
 * can be long, so it is bounded rather than pattern-matched.
 */
const FBC_RE = /^fb\.[0-2]\.\d{10,16}\.[A-Za-z0-9_-]{5,400}$/;

/** fbp is the browser id the Pixel sets: fb.<index>.<creation ms>.<random>. */
const FBP_RE = /^fb\.[0-2]\.\d{10,16}\.\d{5,25}$/;

/**
 * Meta's default attribution window is 7-day click. A click id older than that
 * is still a real click id and still matches a person, but it can no longer
 * attribute the conversion - so attaching it adds a match parameter and changes
 * no outcome, while making the numbers look better than the targeting is.
 * Ten days, not seven: the window is measured to the CLICK, and a booking made
 * on day 6 is still inside it when we send on day 7.
 */
export const CLICK_WINDOW_DAYS = 10;

export function isValidFbc(value: unknown): value is string {
  return typeof value === "string" && FBC_RE.test(value);
}

export function isValidFbp(value: unknown): value is string {
  return typeof value === "string" && FBP_RE.test(value);
}

/**
 * Build an fbc from a bare fbclid, for the case where the Meta Pixel is absent
 * or was blocked and never wrote the _fbc cookie itself.
 *
 * `capturedAtMs` must be when the CLICK was seen, not when this runs. Meta reads
 * that timestamp as the click time, so stamping it at send would make every
 * click look like it happened at the moment of booking.
 */
export function fbcFromFbclid(fbclid: string, capturedAtMs: number): string | null {
  const id = fbclid.trim();
  if (!/^[A-Za-z0-9_-]{5,400}$/.test(id)) return null;
  if (!Number.isFinite(capturedAtMs) || capturedAtMs <= 0) return null;
  const candidate = `fb.1.${Math.floor(capturedAtMs)}.${id}`;
  return isValidFbc(candidate) ? candidate : null;
}

/** Whether a click captured at `capturedAt` can still attribute at `now`. */
export function isClickStillAttributable(capturedAt: string | null, now: Date = new Date()): boolean {
  if (!capturedAt) return false;
  const t = new Date(capturedAt).getTime();
  if (!Number.isFinite(t)) return false;
  const ageDays = (now.getTime() - t) / 86_400_000;
  // A capture timestamp in the future is a broken clock somewhere, not a fresh
  // click. Refuse it rather than treat it as maximally fresh.
  return ageDays >= 0 && ageDays <= CLICK_WINDOW_DAYS;
}

/**
 * What a capture writes, given what it carried.
 *
 * captured_at is the CLICK's time and it decides whether the id can still
 * attribute when a booking arrives. It is therefore written ONLY when a new
 * fbc arrives, because that is the only event that carries a click time. A
 * later visit that brings only an fbp (the Pixel's browser id, which every
 * page view refreshes) must not re-stamp the row: doing so would make a
 * six-week-old click read as fresh, and the sync would attach an id that can
 * no longer attribute anything. Found by adversarial review on 2 Sep 2026,
 * after the first version stamped captured_at on every write.
 *
 * A brand-new fbp-only row gets the database default (now()), which is the
 * honest reading: we have no click time, so the row ages from when we saw it.
 */
export function clickRowPatch(input: {
  fbc: string | null;
  fbp: string | null;
  capturedAt: Date;
}): { fbc?: string; fbp?: string; captured_at?: string } {
  const patch: { fbc?: string; fbp?: string; captured_at?: string } = {};
  if (input.fbc) {
    patch.fbc = input.fbc;
    patch.captured_at = input.capturedAt.toISOString();
  }
  if (input.fbp) patch.fbp = input.fbp;
  return patch;
}
