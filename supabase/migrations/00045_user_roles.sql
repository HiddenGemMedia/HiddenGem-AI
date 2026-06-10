-- Role-based admin permissions.
--   owner       - leshan@hiddengem.media, hardcoded in code, cannot be deleted or demoted
--   super_admin - full access: every admin tab, agent access, and managing roles
--   admin       - API Keys and Meta CAPI tabs only
-- Only admin-and-up can open /admin at all.
create table if not exists user_roles (
  email      text primary key,
  role       text not null check (role in ('super_admin','admin')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create or replace function update_user_roles_updated_at()
returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end;
$$;

create or replace trigger user_roles_updated_at
  before update on user_roles
  for each row execute function update_user_roles_updated_at();

-- The owner is also seeded as a row for visibility; code treats this email as
-- immutable owner regardless of table contents.
insert into user_roles (email, role)
  values ('leshan@hiddengem.media', 'super_admin')
  on conflict (email) do nothing;
