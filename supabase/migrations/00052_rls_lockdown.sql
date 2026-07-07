-- SECURITY: every table created after migration 00031 was missed by the
-- hand-maintained RLS allowlist, leaving them fully readable (and writable)
-- with the public anon key that ships in every browser bundle - including
-- live Google OAuth tokens (ops_google_tokens), Guesty bearer tokens
-- (pms_token_cache), and the access-control tables themselves (user_roles,
-- agent_access). All app access goes through the service role, which
-- bypasses RLS - so deny-all policies for anon/authenticated are safe.

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'ops_tasks',
    'ops_sessions',
    'ops_messages',
    'ops_memories',
    'ops_google_tokens',
    'ops_scheduled_tasks',
    'ops_scheduled_runs',
    'ops_approvals',
    'pms_token_cache',
    'user_roles',
    'agent_access',
    'ads_roi',
    'client_performance_metrics'
  ] LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
      EXECUTE format('DROP POLICY IF EXISTS no_anon_access ON public.%I', t);
      EXECUTE format('CREATE POLICY no_anon_access ON public.%I FOR ALL TO anon USING (false)', t);
      EXECUTE format('DROP POLICY IF EXISTS no_auth_direct_access ON public.%I', t);
      EXECUTE format('CREATE POLICY no_auth_direct_access ON public.%I FOR ALL TO authenticated USING (false)', t);
      -- Belt and suspenders: drop the PostgREST grants entirely
      EXECUTE format('REVOKE ALL ON public.%I FROM anon, authenticated', t);
    END IF;
  END LOOP;
END $$;

-- Default-deny going forward: tables created later are NOT auto-granted to
-- anon/authenticated, so a forgotten RLS migration no longer means a leak.
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated;

-- ── Unrelated index hygiene (from the same audit) ───────────────────────────
-- CAPI hot paths on the 470MB bookings table: the pending scan
-- (capi_sent_at IS NULL within the send window) and the per-run count
-- (eq capi_sent_at) had no index.
CREATE INDEX IF NOT EXISTS pms_bookings_capi_pending_idx
  ON pms_bookings (tenant_id, check_in DESC) WHERE capi_sent_at IS NULL;
CREATE INDEX IF NOT EXISTS pms_bookings_capi_sent_idx
  ON pms_bookings (tenant_id, capi_sent_at) WHERE capi_sent_at IS NOT NULL;
