-- SECURITY: lock down the three credential-bearing tables that predate the
-- 00031/00052 deny-all lockdown and still carried the permissive 00010
-- "tenant_isolation" policy. They hold OAuth tokens / API credentials
-- (pms_connections.credentials, meta_connections.access_token,
-- google_drive_connections.access_token/refresh_token) and are read ONLY by
-- server-side code via the service-role key (which bypasses RLS), so denying
-- all direct anon/authenticated access cannot affect the app — it only closes
-- the path where an authenticated session could read credentials directly.
do $$
declare t text;
begin
  foreach t in array array['pms_connections','meta_connections','google_drive_connections']
  loop
    execute format('alter table public.%I enable row level security', t);
    -- Drop the permissive tenant_isolation policy (permissive policies OR
    -- together, so it would otherwise still grant access).
    execute format('drop policy if exists tenant_isolation on public.%I', t);
    execute format('drop policy if exists no_anon_access on public.%I', t);
    execute format('create policy no_anon_access on public.%I for all to anon using (false)', t);
    execute format('drop policy if exists no_auth_direct_access on public.%I', t);
    execute format('create policy no_auth_direct_access on public.%I for all to authenticated using (false)', t);
  end loop;
end $$;
