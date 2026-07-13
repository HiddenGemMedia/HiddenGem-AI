// Internal-only dashboards (Leaderboard + Tracking): a fixed allowlist, not an
// admin-managed table - these are internal ops surfaces, not client features.
// Checked server-side (page props) AND in the API routes (X-User-Email is the
// middleware-verified header, so it cannot be forged by the browser).
const INTERNAL_DASHBOARD_EMAILS = new Set([
  "leshan@hiddengem.media",
  "pooja@hiddengem.media",
]);

export function canSeeInternalDashboards(email: string | null | undefined): boolean {
  if (!email) return false;
  return INTERNAL_DASHBOARD_EMAILS.has(email.trim().toLowerCase());
}
