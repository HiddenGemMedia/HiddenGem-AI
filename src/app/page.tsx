export const dynamic = "force-dynamic";

import ChatInterface, { type Client } from "@/components/chat/ChatInterface";
import { getServiceClient } from "@/lib/supabase/service";
import { getVerifiedIdentity } from "@/lib/server-identity";
import { getRole } from "@/lib/roles";
import { canUseAgents } from "@/lib/agent-access";
import { canUseChat } from "@/lib/chat-access";
import { canSeeLeaderboard, canSeeTracking } from "@/lib/internal-access";

// Every field of ChatInterface's Client type - the client list rendered from
// this page must carry the same fields the /api/v1/clients endpoint returns,
// so dashboards (e.g. email, which reads email_sheet_client) work on first
// render without a follow-up fetch.
const CLIENT_FIELDS =
  "id, name, slug, account_manager, marketing_assistant, email_sheet_client, performance_sheet_gid";

async function fetchActiveClients(): Promise<Client[]> {
  try {
    const db = getServiceClient();
    const { data: tenants } = await db
      .from("tenants")
      .select(CLIENT_FIELDS)
      .eq("is_active", true)
      .order("name");
    return tenants ?? [];
  } catch {
    // Supabase not configured yet - render UI without clients
    return [];
  }
}

export default async function Home({ searchParams }: { searchParams?: Promise<{ auth_error?: string }> }) {
  // Identity was already verified by the middleware (JWT signature + expiry);
  // it strips and re-sets these headers, so they cannot be forged. Verify the
  // domain before fetching the tenant list - unauthenticated users must not
  // see internal client names and UUIDs embedded in the page HTML.
  const { email: verifiedEmail, userId, firstName } = await getVerifiedIdentity();
  // Dev-only bypass: set NEXT_PUBLIC_DEV_BYPASS_EMAIL in .env.local to skip Google auth locally.
  const email = process.env.NEXT_PUBLIC_DEV_BYPASS_EMAIL || verifiedEmail;
  const isAuthenticated = !!email?.endsWith("@hiddengem.media");

  let clients: Client[] = [];
  let canAgents = false;
  let canAdmin = false;
  let canChat = true;

  if (isAuthenticated) {
    // Independent lookups - run them in one parallel wave. Each falls back to
    // its safe default on failure (empty list / hidden nav links). canChat
    // fails OPEN - a DB blip must never lock the whole team out of the chat.
    [clients, canAgents, canAdmin, canChat] = await Promise.all([
      fetchActiveClients(),
      canUseAgents(email).catch(() => false),
      getRole(email).then((r) => r != null).catch(() => false),
      canUseChat(email).catch(() => true),
    ]);
  }

  // Internal-only dashboards - fixed per-dashboard allowlists, no DB hit
  const canLeaderboard = isAuthenticated && canSeeLeaderboard(email);
  const canTracking = isAuthenticated && canSeeTracking(email);

  const params = await searchParams;
  const authError = params?.auth_error ?? null;

  return (
    <ChatInterface
      initialClients={clients}
      isAuthenticated={isAuthenticated}
      authError={authError}
      userId={isAuthenticated ? userId : null}
      userName={isAuthenticated ? firstName : null}
      canAgents={canAgents}
      canAdmin={canAdmin}
      canChat={canChat}
      canLeaderboard={canLeaderboard}
      canTracking={canTracking}
    />
  );
}
