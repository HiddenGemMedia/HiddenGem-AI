-- Who may use the per-client AI chat at the root page (/).
-- Managed from the admin page (Chat Access tab). Same semantics as
-- agent_access (Jarvis):
--   * table empty         → open to all @hiddengem.media users (bootstrap)
--   * table has any rows  → strict allowlist: only emails with allowed = true
create table if not exists chat_access (
  email      text primary key,
  allowed    boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create or replace function update_chat_access_updated_at()
returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end;
$$;

create or replace trigger chat_access_updated_at
  before update on chat_access
  for each row execute function update_chat_access_updated_at();

-- Seed the owner so enabling the allowlist never locks the admin out.
insert into chat_access (email, allowed)
  values ('leshan@hiddengem.media', true)
  on conflict (email) do nothing;

-- Deny-all RLS for anon/authenticated (all app access is via the service
-- role, which bypasses RLS). 00052's default-privileges revoke already
-- covers new tables; this is the explicit belt-and-suspenders lockdown.
alter table chat_access enable row level security;
drop policy if exists no_anon_access on chat_access;
create policy no_anon_access on chat_access for all to anon using (false);
drop policy if exists no_auth_direct_access on chat_access;
create policy no_auth_direct_access on chat_access for all to authenticated using (false);
revoke all on chat_access from anon, authenticated;
