// eslint-disable-next-line @typescript-eslint/no-explicit-any
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { NET_TIMEOUT, deadlineFetch } from "@/lib/net/timeout";

// Untyped service client for ops_* tables (added in migration 00038).
// Uses `any` generics so TypeScript doesn't complain about tables not yet
// in the auto-generated Database type. Re-run `supabase gen types` after
// applying the migration to get full type safety here.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyClient = SupabaseClient<any, any, any>;

let _opsClient: AnyClient | null = null;

export function getOpsDb(): AnyClient {
  if (!_opsClient) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    _opsClient = createClient<any, any, any>(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!,
      {
        auth: { persistSession: false },
        // A DB call that never answers would otherwise hold the request open
        // until the platform killed it. See src/lib/net/timeout.ts.
        global: { fetch: deadlineFetch(NET_TIMEOUT.bulk) },
      }
    );
  }
  return _opsClient;
}
