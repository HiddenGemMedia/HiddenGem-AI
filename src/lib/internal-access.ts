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

// Whole-team capacity (/capacity, plan 7a): Dustin the CEO, Gillian the operations
// manager, and me as the owner. Everyone else sees their own week only. Hardcoded
// because it is three people and it must fail CLOSED: a table lookup that errored
// would still have to return something, and returning "allowed" on a database blip
// would hand every account manager's numbers to anyone with a login. A Set read in
// process cannot have that failure mode. Deliberately NOT the four-person
// LEADERBOARD_EMAILS list above; Pooja is not management for capacity.
export const CAPACITY_MANAGEMENT_EMAILS = new Set([
  "dustin@hiddengem.media",
  "gillian@hiddengem.media",
  "leshan@hiddengem.media",
]);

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

export function canSeeAllCapacity(email: string | null | undefined): boolean {
  return onList(CAPACITY_MANAGEMENT_EMAILS, email);
}
