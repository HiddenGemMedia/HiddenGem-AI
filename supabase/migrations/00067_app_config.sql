-- Server-side key/value config that is read at runtime but never shipped to the
-- browser or committed as content. One row per setting. Values can be large
-- (multi-KB), which is why this is a table and not an environment variable
-- (Netlify serverless functions share a small env budget).
--
-- Read path: service-role only (bypasses RLS). RLS is left deny-all so anon /
-- authenticated clients can never read these values from the browser.

create table if not exists app_config (
  key        text primary key,
  value      text not null default '',
  updated_at timestamptz not null default now()
);

alter table app_config enable row level security;

-- No policies => anon / authenticated are denied. The service role bypasses RLS.
revoke all on app_config from anon, authenticated;

-- keep updated_at fresh on writes
create or replace function set_app_config_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end $$;

drop trigger if exists trg_app_config_updated_at on app_config;
create trigger trg_app_config_updated_at
  before update on app_config
  for each row execute function set_app_config_updated_at();
