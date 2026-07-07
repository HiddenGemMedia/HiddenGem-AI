// Role-based admin permissions.
//
//   owner       - OWNER_EMAIL, hardcoded; cannot be deleted or demoted
//   super_admin - full access: every admin tab, agent access, role management
//   admin       - API Keys and Meta CAPI tabs only
//
// Identity always comes from the verified X-User-Email header set by the
// middleware from the Google/Supabase session - never from user input.
// X-Admin-Secret (when the env var is set) remains a script/back-compat
// bypass with super-level power.
import { getOpsDb } from "@/lib/supabase/ops-service";

export const OWNER_EMAIL = "leshan@hiddengem.media";

export type AdminRole = "owner" | "super_admin" | "admin";

// Short-lived in-memory cache for role lookups. getRole() runs on nearly every
// admin page load and API call, so this saves a DB round-trip per request.
// Scope and staleness:
//  - per server instance; role writes in this instance invalidate immediately
//    (see invalidateRoleCache, called by the roles admin route)
//  - other warm instances may serve a stale role for up to TTL_MS (30s) - a
//    revoked admin can retain access for at most that window
//  - DB errors are never cached, so a transient outage cannot deny (or grant)
//    for longer than the failing request itself
const ROLE_CACHE_TTL_MS = 30_000;
const ROLE_CACHE_MAX_ENTRIES = 500; // safety bound; the team is far smaller
const roleCache = new Map<string, { role: AdminRole | null; cachedAt: number }>();

/** Drop all cached role lookups - call after any user_roles write. */
export function invalidateRoleCache(): void {
  roleCache.clear();
}

export async function getRole(email: string | null | undefined): Promise<AdminRole | null> {
  if (!email) return null;
  const e = email.trim().toLowerCase();
  if (e === OWNER_EMAIL) return "owner";

  const cached = roleCache.get(e);
  if (cached && Date.now() - cached.cachedAt < ROLE_CACHE_TTL_MS) return cached.role;

  const { data, error } = await getOpsDb()
    .from("user_roles")
    .select("role")
    .eq("email", e)
    .maybeSingle();
  const role = (data?.role as AdminRole | undefined) ?? null;
  if (!error) {
    if (roleCache.size >= ROLE_CACHE_MAX_ENTRIES) roleCache.clear();
    roleCache.set(e, { role, cachedAt: Date.now() });
  }
  return role;
}

export function hasAdminSecret(req: Request): boolean {
  const secret = process.env.ADMIN_SECRET;
  return !!secret && req.headers.get("X-Admin-Secret") === secret;
}

export async function roleFromRequest(req: Request): Promise<AdminRole | null> {
  if (req.headers.get("X-Dashboard-Session") !== "1") return null;
  return getRole(req.headers.get("X-User-Email"));
}

/** admin, super_admin, or owner (or the secret bypass). */
export async function isAdminPlus(req: Request): Promise<boolean> {
  if (hasAdminSecret(req)) return true;
  return (await roleFromRequest(req)) != null;
}

/** super_admin or owner (or the secret bypass). */
export async function isSuperPlus(req: Request): Promise<boolean> {
  if (hasAdminSecret(req)) return true;
  const role = await roleFromRequest(req);
  return role === "owner" || role === "super_admin";
}
