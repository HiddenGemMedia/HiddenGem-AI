import { createBrowserClient } from "@supabase/ssr";
import type { Database } from "@/types/database";
import { NET_TIMEOUT, deadlineFetch } from "@/lib/net/timeout";

export function getSupabaseBrowserClient() {
  return createBrowserClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { global: { fetch: deadlineFetch(NET_TIMEOUT.bulk) } }
  );
}
