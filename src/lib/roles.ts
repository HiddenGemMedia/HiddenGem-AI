// Role-based admin permissions.
//
//   owner       - OWNER_EMAIL, hardcoded; cannot be deleted or demoted
//   super_admin - full access: every admin tab, agent access, role management
//   admin       - API Keys, Chat Access and Site Command tabs
//
// Identity always comes from the verified X-User-Email header set by the
// middleware from the Google/Supabase session - never from user input.
// X-Admin-Secret (when the env var is set) remains a script/back-compat
// bypass with super-level power.
import { getOpsDb } from "@/lib/supabase/ops-service";

export const OWNER_EMAIL = "leshan@hiddengem.media";

export type AdminRole = "owner" | "super_admin" | "admin";

// getRole() reads fresh from user_roles on every call (no cache). The table is
// tiny and admin traffic is low, but the effect of a key action must be
// immediate: granting or revoking a role has to take effect on the very next
// request, not up to 30s later on a different warm serverless instance (a
// per-instance cache can't be invalidated across processes). The owner
// short-circuits below without a DB read.

/** No-op, kept for call sites. Role lookups are uncached, so nothing to clear. */
export function invalidateRoleCache(): void {}

export async function getRole(email: string | null | undefined): Promise<AdminRole | null> {
  if (!email) return null;
  const e = email.trim().toLowerCase();
  if (e === OWNER_EMAIL) return "owner";

  const { data } = await getOpsDb()
    .from("user_roles")
    .select("role")
    .eq("email", e)
    .maybeSingle();
  return (data?.role as AdminRole | undefined) ?? null;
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
