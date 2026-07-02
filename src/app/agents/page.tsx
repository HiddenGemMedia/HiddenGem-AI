import { redirect } from "next/navigation";
import { isOpsGoogleConnected, getOpsAuthUrl } from "@/lib/google-ops/oauth";
import { getVerifiedIdentity } from "@/lib/server-identity";
import { canUseAgents } from "@/lib/agent-access";
import OpsWorkspace from "@/components/agents/OpsWorkspace";

export const dynamic = "force-dynamic";

export default async function AgentsPage() {
  // Access control - only users granted from the admin page may use agents.
  // Identity comes from the middleware's verified session headers. The two
  // lookups are independent, so they run in parallel; each failure falls back
  // to its own safe default (no access / not connected) without affecting the
  // other, matching the previous sequential behavior.
  const { email: userEmail, firstName: userName } = await getVerifiedIdentity();
  // No verified email (signed out, or cron caller) - never has agent access.
  if (!userEmail) redirect("/");
  const [allowedResult, connectedResult] = await Promise.allSettled([
    canUseAgents(userEmail),
    isOpsGoogleConnected(userEmail),
  ]);
  const allowed = allowedResult.status === "fulfilled" ? allowedResult.value : false;
  if (!allowed) redirect("/");

  // Google connections are per-user: each person links their own account.
  const googleConnected = connectedResult.status === "fulfilled" ? connectedResult.value : false;
  let googleAuthUrl = "";
  try {
    // Only offer the Connect button when the OAuth app is actually configured -
    // otherwise Google rejects with "Missing required parameter: client_id".
    const oauthConfigured =
      !!process.env.GOOGLE_CLIENT_ID &&
      !process.env.GOOGLE_CLIENT_ID.startsWith("your-") &&
      !!process.env.GOOGLE_CLIENT_SECRET;
    if (!googleConnected && oauthConfigured) googleAuthUrl = getOpsAuthUrl(userEmail);
  } catch { /* Google OAuth not configured in dev */ }

  return <OpsWorkspace googleConnected={googleConnected} googleAuthUrl={googleAuthUrl} userName={userName} />;
}
