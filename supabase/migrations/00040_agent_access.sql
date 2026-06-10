-- Who may use the Operations Agent (Jarvis) at /agents.
-- Managed from the admin page. Semantics:
--   * table empty            → open to all @hiddengem.media users (bootstrap)
--   * table has any rows      → strict allowlist: only emails with allowed = true
create table if not exists agent_access (
  email      text primary key,
  allowed    boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create or replace function update_agent_access_updated_at()
returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end;
$$;

create or replace trigger agent_access_updated_at
  before update on agent_access
  for each row execute function update_agent_access_updated_at();

-- Seed the owner so enabling the allowlist never locks the admin out.
insert into agent_access (email, allowed)
  values ('leshan@hiddengem.media', true)
  on conflict (email) do nothing;
