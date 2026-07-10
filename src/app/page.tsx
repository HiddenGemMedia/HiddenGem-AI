export const dynamic = "force-dynamic";

import ChatInterface, { type Client } from "@/components/chat/ChatInterface";
import { getServiceClient } from "@/lib/supabase/service";
import { getVerifiedIdentity } from "@/lib/server-identity";
import { getRole } from "@/lib/roles";
import { canUseAgents } from "@/lib/agent-access";
import { canUseChat } from "@/lib/chat-access";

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

  // Admin-managed chat allowlist (Chat Access tab). The API routes enforce
  // this too - the page just gives blocked users a clear explanation instead
  // of a chat UI whose every request would 403.
  if (isAuthenticated && !canChat) {
    return (
      <main className="flex min-h-screen items-center justify-center p-6">
        <div className="w-full max-w-md rounded-2xl border border-[rgba(211,223,244,0.92)] bg-white p-8 text-center shadow-[0_4px_24px_rgba(15,23,42,0.06)]">
          <h1 className="text-[18px] font-semibold tracking-[-0.03em] text-slate-900">Chat access is turned off for your account</h1>
          <p className="mt-2 text-[13px] leading-relaxed text-slate-500">
            You&apos;re signed in as <span className="font-medium text-slate-700">{email}</span>. An admin can
            turn chat back on from the Admin page under <span className="font-medium">Chat Access</span>.
          </p>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2 text-[13px] font-semibold">
            {canAgents && <a href="/agents" className="rounded-xl bg-[#2f66e5] px-4 py-2.5 text-white transition-colors hover:bg-[#1f54cf]">Operations Agent</a>}
            {canAdmin && <a href="/admin" className="rounded-xl border border-[rgba(211,223,244,0.92)] bg-white px-4 py-2.5 text-slate-600 transition-colors hover:bg-slate-50">Admin</a>}
            <a href="/auth/login" className="rounded-xl border border-[rgba(211,223,244,0.92)] bg-white px-4 py-2.5 text-slate-600 transition-colors hover:bg-slate-50">Switch account</a>
          </div>
        </div>
      </main>
    );
  }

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
    />
  );
}
