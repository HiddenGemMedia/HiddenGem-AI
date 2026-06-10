import { redirect } from "next/navigation";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { getRole, type AdminRole } from "@/lib/roles";
import ApiAdminView from "@/components/admin/ApiAdminView";

export const metadata = { title: "Admin - HiddenGem AI" };
export const dynamic = "force-dynamic";

export default async function AdminPage() {
  // Only admin-and-up may open /admin. Identity comes from the verified
  // Google/Supabase session; roles are managed on the Permissions tab.
  let role: AdminRole | null = null;
  try {
    const supabase = await createSupabaseServerClient();
    const { data: { user } } = await supabase.auth.getUser();
    role = await getRole(user?.email);
  } catch {
    role = null;
  }
  if (!role) redirect("/");

  return <ApiAdminView role={role} />;
}
