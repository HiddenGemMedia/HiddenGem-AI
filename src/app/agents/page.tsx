import { isOpsGoogleConnected } from "@/lib/google-ops/oauth";
import ChatInterface from "@/components/agents/ChatInterface";

export const dynamic = "force-dynamic";

export default async function AgentsPage() {
  let googleConnected = false;
  try {
    googleConnected = await isOpsGoogleConnected();
  } catch { /* Supabase not configured in dev */ }

  return (
    <div className="h-full flex flex-col">
      <ChatInterface googleConnected={googleConnected} />
    </div>
  );
}
