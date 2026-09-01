// How guest identifiers are normalized and hashed for Meta CAPI.
//
// Every one of these has the same failure mode, and it is the quiet one: a
// value hashed slightly differently from the way Meta hashes it produces a
// perfectly valid SHA-256 that simply never matches anybody. Nothing errors,
// the event is accepted, and the match is lost. So the normalization rules are
// here in one place with the reason attached, and proved in
// scripts/meta-capi-identity-proof.ts.
//
// NODE ONLY - uses node:crypto, so this must never be imported by an Edge
// route. The CAPI sync is `runtime = "nodejs"`.
import { createHash } from "crypto";

/**
 * Meta's baseline: trim, lowercase, SHA-256, lowercase hex.
 *
 * Correct as-is for EMAIL. Names and phones need more than this first - see
 * normalizeName and normalizePhoneForMeta, and pass their output through here.
 */
export function sha256(value: string): string {
  return createHash("sha256").update(value.trim().toLowerCase()).digest("hex");
}

/**
 * Names: lowercase, and punctuation removed.
 *
 * sha256() lowercases and trims, which is the whole job for an email, but it
 * leaves punctuation alone. Meta strips it from names before hashing on its
 * side, so "O'Brien" hashed as written can never equal Meta's hash of
 * "obrien" - and the same goes for "Mary-Jane" and for any name that arrives
 * with a stray full stop. Letters only, NFKC-normalized first so accented
 * characters compare as themselves rather than as decomposed pairs.
 */
export function normalizeName(raw: string): string {
  return raw.normalize("NFKC").toLowerCase().replace(/[^\p{L}]/gu, "");
}

/**
 * Phones: country code + digits, nothing else.
 *
 * Guest and GHL phones are stored digits-only, so a bare US 10-digit number
 * hashes to something Meta - which always prefixes the country code - can
 * never match. Prefix "1" on NANP 10-digit numbers; anything already carrying
 * a country code (11+ digits) is left alone.
 */
export function normalizePhoneForMeta(raw: string): string {
  const d = raw.replace(/\D/g, "");
  return d.length === 10 ? `1${d}` : d;
}
