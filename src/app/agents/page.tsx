import { redirect } from "next/navigation";
import { isOpsGoogleConnected, getOpsAuthUrl } from "@/lib/google-ops/oauth";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { canUseAgents } from "@/lib/agent-access";
import OpsWorkspace from "@/components/agents/OpsWorkspace";

export const dynamic = "force-dynamic";

export default async function AgentsPage() {
  // Access control - only users granted from the admin page may use agents.
  let allowed = false;
  let userName: string | null = null;
  try {
    const supabase = await createSupabaseServerClient();
    const { data: { user } } = await supabase.auth.getUser();
    allowed = await canUseAgents(user?.email);
    userName = ((user?.user_metadata?.full_name ?? user?.user_metadata?.name ?? "") as string).split(" ")[0] || null;
  } catch {
    allowed = false;
  }
  if (!allowed) redirect("/");

  let googleConnected = false;
  let googleAuthUrl = "";
  try {
    googleConnected = await isOpsGoogleConnected();
    // Only offer the Connect button when the OAuth app is actually configured -
    // otherwise Google rejects with "Missing required parameter: client_id".
    const oauthConfigured =
      !!process.env.GOOGLE_CLIENT_ID &&
      !process.env.GOOGLE_CLIENT_ID.startsWith("your-") &&
      !!process.env.GOOGLE_CLIENT_SECRET;
    if (!googleConnected && oauthConfigured) googleAuthUrl = getOpsAuthUrl();
  } catch { /* Supabase / Google not configured in dev */ }

  return <OpsWorkspace googleConnected={googleConnected} googleAuthUrl={googleAuthUrl} userName={userName} />;
}
