export const dynamic = "force-dynamic";

import ChatInterface from "@/components/chat/ChatInterface";
import { getServiceClient } from "@/lib/supabase/service";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { getRole } from "@/lib/roles";
import { canUseAgents } from "@/lib/agent-access";

export default async function Home({ searchParams }: { searchParams?: Promise<{ auth_error?: string }> }) {
  // Verify auth before fetching tenant list - unauthenticated users must not
  // see internal client names and UUIDs embedded in the page HTML.
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  const isAuthenticated = !!user?.email?.endsWith("@hiddengem.media");

  let clients: { id: string; name: string; slug: string }[] = [];

  if (isAuthenticated) {
    try {
      const db = getServiceClient();
      const { data: tenants } = await db
        .from("tenants")
        .select("id, name, slug")
        .eq("is_active", true)
        .order("name");

      clients = (tenants ?? []).map((t) => ({
        id: t.id,
        name: t.name,
        slug: t.slug,
      }));
    } catch {
      // Supabase not configured yet - render UI without clients
    }
  }
  const userId = isAuthenticated ? (user?.id ?? null) : null;
  const userName = isAuthenticated
    ? ((user?.user_metadata?.full_name ?? user?.user_metadata?.name ?? "") as string).split(" ")[0] || null
    : null;

  // Show Agents/Admin nav links only to users who can actually open them
  let canAgents = false;
  let canAdmin = false;
  if (isAuthenticated) {
    try {
      [canAgents, canAdmin] = await Promise.all([
        canUseAgents(user?.email),
        getRole(user?.email).then((r) => r != null),
      ]);
    } catch { /* default to hidden */ }
  }

  const params = await searchParams;
  const authError = params?.auth_error ?? null;

  return <ChatInterface initialClients={clients} isAuthenticated={isAuthenticated} authError={authError} userId={userId} userName={userName} canAgents={canAgents} canAdmin={canAdmin} />;
}
