import { getVerifiedIdentity } from "@/lib/server-identity";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { canSeeAllCapacity, isInternalAddress } from "@/lib/capacity-access";

// The access decision for every /capacity surface, in one place.
//
// This is the verbatim gate that shipped in src/app/capacity/page.tsx, lifted
// out because /capacity/[person] and the self-report server action now have to
// make the identical decision, and three copies of a security check drift. The
// reasoning below is the original file's and is unchanged.
//
// ── THIS ROUTE DOES NOT TRUST X-User-Email ON ITS OWN, and that is deliberate.
//
// The header is only as good as the middleware that strips and re-sets it, and
// the middleware does not run on every URL that reaches this route. Its matcher
// (middleware.ts) excludes static assets with
//   .*\.(?:svg|png|jpg|ico)
// which is not anchored to the end of the path, so ANY path containing one of
// those strings skips the middleware entirely and arrives with whatever
// X-Dashboard-Session and X-User-Email the caller typed. Compiled with Next's
// own getMiddlewareMatchers: /capacity runs the middleware, /capacity/dustin
// runs it, /capacity/dustin.svg does NOT.
//
// THAT IS NO LONGER HYPOTHETICAL. The /capacity/[person] segment this file was
// written in anticipation of now exists, so /capacity/anyone.svg is a live URL
// that reaches a real page component with attacker-supplied identity headers
// and no middleware in front of it. Anchoring the matcher with `$` in
// middleware.ts remains the right fix at the other end and is not this file's
// to make. This gate is what makes it not matter: identity is resolved from the
// SESSION COOKIE, verified in this process, and the middleware header is
// required only to AGREE with it. The cookie is the thing an attacker cannot
// forge; the header is the thing that tells us the middleware actually ran.
//
// Every branch fails CLOSED. There is no path through this file that returns an
// identity because something threw.

export type CapacityViewer = {
  email: string;
  /** Whether this person sees the whole team, per plan 7a. Seeded as Dustin,
   *  Gillian and me and now an admin-managed toggle (capacity_access, migration
   *  00092), read through src/lib/capacity-access.ts.
   *
   *  IT IS A DATABASE LOOKUP NOW, and this comment used to say the opposite -
   *  "never a database lookup", on the grounds that a table read that errored
   *  would still have to return something and returning "allowed" on a blip
   *  hands every account manager's numbers to anyone with a login. That reason
   *  was right and it did not require a hardcoded Set; it required a read that
   *  cannot answer "allowed" when it does not know. capacityScopeFor is that
   *  read: a missing row, an empty table, an error, a throw and a read that
   *  never answers all come back "own_week", and it does not reject, so the
   *  catch below cannot be the thing standing between a blip and a
   *  disclosure. */
  isManagement: boolean;
};

type SessionClaims = { sub?: string; email?: string };

async function verifiedSessionEmail(): Promise<string | null> {
  try {
    const supabase = await createSupabaseServerClient();
    // The same cryptographic check the middleware makes: signature and expiry
    // against the project's JWKS. Not getUser(), which is a network round trip
    // to the Auth server on every render.
    const { data, error } = await supabase.auth.getClaims();
    if (error) return null;
    const claims = (data?.claims ?? null) as SessionClaims | null;
    const email = claims?.email;
    return email ? email.trim().toLowerCase() : null;
  } catch {
    return null; // any verification failure is "not signed in"
  }
}

// Local development only. middleware.ts grants a fake session when
// NEXT_PUBLIC_DEV_BYPASS_EMAIL is set AND NODE_ENV is development, and there is
// no Supabase cookie behind that grant, so without this carve-out every local
// load of /capacity would redirect to "/". Both conditions are the middleware's
// own, and NODE_ENV is "production" in a Netlify build, so a deployed bundle
// cannot take this branch even if the NEXT_PUBLIC_ value were baked into it.
function devBypassEmail(): string | null {
  if (process.env.NODE_ENV !== "development") return null;
  const raw = process.env.NEXT_PUBLIC_DEV_BYPASS_EMAIL;
  return raw ? raw.trim().toLowerCase() : null;
}

/**
 * Resolve who is asking, or null if that cannot be established with certainty.
 *
 * Null means "send this request off the route". The caller decides whether that
 * is redirect("/") for a page or a 401 for an action; this function never
 * redirects, because redirect() throws its own control-flow error and it must
 * not be caught by the try blocks above it.
 */
export async function resolveCapacityViewer(): Promise<CapacityViewer | null> {
  const devEmail = devBypassEmail();
  const sessionEmail = devEmail ?? (await verifiedSessionEmail());

  // No verified session (signed out, expired, or a cron caller) never has
  // capacity. This is also what a request that skipped the middleware gets,
  // however many identity headers it arrived carrying.
  if (!sessionEmail) return null;

  if (!devEmail) {
    // The middleware sets X-User-Email from the same JWT, so on any request it
    // actually handled these two agree. A missing or different header means the
    // middleware did not run on this URL: the request is served by nobody's
    // rules, so it is not served at all. This is the check that closes
    // /capacity/anyone.svg.
    let headerEmail: string | null = null;
    try {
      const identity = await getVerifiedIdentity();
      headerEmail = identity.email;
    } catch {
      headerEmail = null;
    }
    if (!headerEmail || headerEmail.trim().toLowerCase() !== sessionEmail) return null;
  }

  // /capacity is an internal ops surface, and client logins are real Supabase
  // sessions that clear the middleware. The domain check is what keeps a client
  // off it entirely, matching plan 7a: "everyone else with a hiddengem.media
  // login". The same predicate now also sits inside canSeeAllCapacity, so this
  // line is no longer the only thing standing between a mistyped grant and the
  // team view - it is the one that keeps a client off the page at all, which is
  // a wider question than management.
  if (!isInternalAddress(sessionEmail)) return null;

  let isManagement = false;
  try {
    // Awaited. The predicate reads capacity_access now, and forgetting the
    // await here would test a Promise for truthiness, which is always true and
    // would make everyone management. It is caught anyway, though
    // capacityScopeFor is documented not to reject: the catch is the second
    // defence, not the first.
    isManagement = await canSeeAllCapacity(sessionEmail);
  } catch {
    isManagement = false; // fails CLOSED: undetermined is not management
  }

  return { email: sessionEmail, isManagement };
}
