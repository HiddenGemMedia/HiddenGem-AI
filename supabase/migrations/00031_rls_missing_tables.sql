-- ─────────────────────────────────────────────────────────────────────────────
-- 00031 · Enable RLS on tables added after the initial policy migration (00010)
--
-- Why: Supabase flagged rls_disabled_in_public and sensitive_columns_exposed for
-- every table created after migration 00010.  All application API routes use the
-- service-role key which bypasses RLS, so enabling RLS here only blocks direct
-- anon/authenticated PostgREST access — exactly what we want.
-- ─────────────────────────────────────────────────────────────────────────────

-- ── Tables added in migrations 00014–00030 ────────────────────────────────────

ALTER TABLE IF EXISTS client_memories           ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS meta_agency_tokens        ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS ghl_connections           ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS monthly_performance       ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS email_campaigns           ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS client_contacts           ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS meta_client_assignments   ENABLE ROW LEVEL SECURITY;

-- ── Older tables not covered by 00010 ────────────────────────────────────────

ALTER TABLE IF EXISTS agency_users              ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS client_users              ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS client_notes              ENABLE ROW LEVEL SECURITY;

-- ── Deny all direct PostgREST access via anon / authenticated role ────────────
-- Service-role key bypasses RLS entirely — no policies needed for app routes.
-- These policies prevent direct API access using the publishable anon key.

CREATE POLICY "no_anon_access" ON client_memories         FOR ALL TO anon USING (false);
CREATE POLICY "no_anon_access" ON meta_agency_tokens      FOR ALL TO anon USING (false);
CREATE POLICY "no_anon_access" ON ghl_connections         FOR ALL TO anon USING (false);
CREATE POLICY "no_anon_access" ON monthly_performance     FOR ALL TO anon USING (false);
CREATE POLICY "no_anon_access" ON email_campaigns         FOR ALL TO anon USING (false);
CREATE POLICY "no_anon_access" ON client_contacts         FOR ALL TO anon USING (false);
CREATE POLICY "no_anon_access" ON meta_client_assignments FOR ALL TO anon USING (false);
CREATE POLICY "no_anon_access" ON agency_users            FOR ALL TO anon USING (false);
CREATE POLICY "no_anon_access" ON client_users            FOR ALL TO anon USING (false);
CREATE POLICY "no_anon_access" ON client_notes            FOR ALL TO anon USING (false);

-- Deny authenticated (JWT) access too — all real access goes through service role
CREATE POLICY "no_auth_direct_access" ON client_memories         FOR ALL TO authenticated USING (false);
CREATE POLICY "no_auth_direct_access" ON meta_agency_tokens      FOR ALL TO authenticated USING (false);
CREATE POLICY "no_auth_direct_access" ON ghl_connections         FOR ALL TO authenticated USING (false);
CREATE POLICY "no_auth_direct_access" ON monthly_performance     FOR ALL TO authenticated USING (false);
CREATE POLICY "no_auth_direct_access" ON email_campaigns         FOR ALL TO authenticated USING (false);
CREATE POLICY "no_auth_direct_access" ON client_contacts         FOR ALL TO authenticated USING (false);
CREATE POLICY "no_auth_direct_access" ON meta_client_assignments FOR ALL TO authenticated USING (false);
CREATE POLICY "no_auth_direct_access" ON agency_users            FOR ALL TO authenticated USING (false);
CREATE POLICY "no_auth_direct_access" ON client_users            FOR ALL TO authenticated USING (false);
CREATE POLICY "no_auth_direct_access" ON client_notes            FOR ALL TO authenticated USING (false);
