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
