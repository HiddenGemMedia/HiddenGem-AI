import { headers } from "next/headers";

// Identity of the current request, as verified by the middleware.
//
// The middleware cryptographically verifies the Supabase session JWT, strips
// any client-supplied X-Dashboard-Session / X-User-* headers, and re-sets them
// only after verification - so on every route covered by the middleware
// matcher (all pages and /api/v1/* routes) these headers are trustworthy.
// If the middleware did not run, the headers are absent and this fails closed
// (treated as unauthenticated).
export type VerifiedIdentity = {
  /** True when the middleware verified a Supabase session (or trusted cron caller). */
  isDashboardSession: boolean;
  /** Verified login email; null for cron callers and unauthenticated requests. */
  email: string | null;
  /** Supabase user id (JWT `sub`); null for cron callers and unauthenticated requests. */
  userId: string | null;
  /** Full display name from the identity provider, or null. */
  fullName: string | null;
  /** First word of the full name, or null - matches the previous UI behavior. */
  firstName: string | null;
};

export async function getVerifiedIdentity(): Promise<VerifiedIdentity> {
  const h = await headers();
  const isDashboardSession = h.get("X-Dashboard-Session") === "1";
  if (!isDashboardSession) {
    return { isDashboardSession: false, email: null, userId: null, fullName: null, firstName: null };
  }
  const email = h.get("X-User-Email");
  const userId = h.get("X-User-Id");
  let fullName: string | null = null;
  const rawName = h.get("X-User-Name");
  if (rawName) {
    try {
      fullName = decodeURIComponent(rawName);
    } catch {
      fullName = null; // malformed encoding - drop the name rather than fail
    }
  }
  const firstName = fullName?.split(" ")[0] || null;
  return { isDashboardSession, email, userId, fullName, firstName };
}
