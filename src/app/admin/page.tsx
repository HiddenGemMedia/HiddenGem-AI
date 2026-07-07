import { redirect } from "next/navigation";
import { getVerifiedIdentity } from "@/lib/server-identity";
import { getRole, type AdminRole } from "@/lib/roles";
import ApiAdminView from "@/components/admin/ApiAdminView";

export const metadata = { title: "Admin - HiddenGem AI" };
export const dynamic = "force-dynamic";

export default async function AdminPage() {
  // Only admin-and-up may open /admin. Identity comes from the middleware's
  // verified session headers; roles are managed on the Permissions tab.
  let role: AdminRole | null = null;
  try {
    const { email } = await getVerifiedIdentity();
    role = await getRole(email);
  } catch {
    role = null;
  }
  if (!role) redirect("/");

  return <ApiAdminView role={role} />;
}
