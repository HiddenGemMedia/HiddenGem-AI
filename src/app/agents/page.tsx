import { isOpsGoogleConnected, getOpsAuthUrl } from "@/lib/google-ops/oauth";
import OpsWorkspace from "@/components/agents/OpsWorkspace";

export const dynamic = "force-dynamic";

export default async function AgentsPage() {
  let googleConnected = false;
  let googleAuthUrl = "";
  try {
    googleConnected = await isOpsGoogleConnected();
    if (!googleConnected) googleAuthUrl = getOpsAuthUrl();
  } catch { /* Supabase / Google not configured in dev */ }

  return <OpsWorkspace googleConnected={googleConnected} googleAuthUrl={googleAuthUrl} />;
}
