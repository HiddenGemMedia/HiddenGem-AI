// eslint-disable-next-line @typescript-eslint/no-explicit-any
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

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
      { auth: { persistSession: false } }
    );
  }
  return _opsClient;
}
