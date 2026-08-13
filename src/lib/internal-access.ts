// Internal-only dashboards: fixed allowlists, not admin-managed tables -
// these are internal ops surfaces, not client features. Checked server-side
// (page props) AND in the API routes (X-User-Email is the middleware-verified
// header, so it cannot be forged by the browser).

const LEADERBOARD_EMAILS = new Set([
  "leshan@hiddengem.media",
  "pooja@hiddengem.media",
  "dustin@hiddengem.media",
  "gillian@hiddengem.media",
]);

const TRACKING_EMAILS = new Set([
  "leshan@hiddengem.media",
  "pooja@hiddengem.media",
]);

// Whole-team capacity (/capacity, plan 7a) IS NOT A SET IN THIS FILE ANY MORE.
//
// There used to be a CAPACITY_MANAGEMENT_EMAILS here holding Dustin, Gillian and
// Leshan. It moved to the admin-managed capacity_access table in migration
// 00092 and the decision now lives in src/lib/capacity-access.ts, re-exported at
// the bottom of this file. The Set was left behind for a while as documentation
// and it has been DELETED, deliberately: it was an exported Set of addresses
// sitting one screen above the function that really decides, with no call sites
// anywhere, so `CAPACITY_MANAGEMENT_EMAILS.has(email)` was a line someone could
// write that compiles, type-checks, reads exactly like the live allowlist and
// silently reinstates a hardcoded gate - while the admin screen goes on showing
// a table whose grants and revokes no longer reach that surface. The three
// addresses still exist in two places that are not traps: the seed in
// migration 00092, and SEEDED_TEAM_VIEWERS in src/lib/capacity-access.ts, which
// is documented as never being read to decide anything.
//
// What was worth keeping from the hardcoded version was never the Set, it was
// the property the Set had: it could not fail open. capacity-access.ts keeps
// that property explicitly instead of structurally - it answers "own_week" on a
// missing row, an empty table, a read error, a thrown fetch, an unconfigured
// environment, a read that never answers and any address outside
// @hiddengem.media, and it has no bootstrap branch of the kind agent_access has
// - and it is proved rather than asserted.

function onList(list: Set<string>, email: string | null | undefined): boolean {
  if (!email) return false;
  return list.has(email.trim().toLowerCase());
}

export function canSeeLeaderboard(email: string | null | undefined): boolean {
  return onList(LEADERBOARD_EMAILS, email);
}

export function canSeeTracking(email: string | null | undefined): boolean {
  return onList(TRACKING_EMAILS, email);
}

// canSeeAllCapacity is RE-EXPORTED, not reimplemented, and it is now async.
//
// Re-exporting rather than deleting keeps this import path working for anything
// that still uses it. Re-exporting rather than keeping a synchronous copy here
// is the part that matters: two functions with this name, one returning boolean
// and one returning Promise<boolean>, would let a call site write
// `if (canSeeAllCapacity(email))` against the promise - and a Promise is always
// truthy, so that line grants the whole team to everybody, silently, with no
// error anywhere. There is exactly one function with this name in the codebase.
//
// Both call sites (src/components/capacity/access.ts and
// src/app/api/v1/capacity/sweep/route.ts) await it.
export { canSeeAllCapacity, capacityScopeFor, type CapacityScope } from "./capacity-access";
