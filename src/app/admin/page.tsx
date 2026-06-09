import { redirect } from "next/navigation";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import ApiAdminView from "@/components/admin/ApiAdminView";

export const metadata = { title: "API Keys — HiddenGem Admin" };

export default async function AdminPage() {
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();

  if (!user?.email?.endsWith("@hiddengem.media")) {
    redirect("/");
  }

  return <ApiAdminView />;
}
