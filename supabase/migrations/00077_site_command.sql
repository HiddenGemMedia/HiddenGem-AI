-- Site Command: MainWP-style fleet management for the AI websites.
-- managed_sites auto-syncs from the Netlify API; site_health stores probe
-- snapshots (uptime, deploys, SSL/domain, booking/money/webhook checks).
-- Service-role only: RLS enabled, no policies.
create table if not exists managed_sites (
  id uuid primary key default gen_random_uuid(),
  netlify_site_id text not null unique,
  name text not null,
  url text not null,
  repo_url text,
  is_platform boolean not null default false, -- the dashboard itself / internal tools
  first_seen timestamptz not null default now(),
  last_seen timestamptz not null default now()
);
alter table managed_sites enable row level security;

create table if not exists site_health (
  id uuid primary key default gen_random_uuid(),
  site_id uuid not null references managed_sites(id) on delete cascade,
  checked_at timestamptz not null default now(),
  http_status int,
  latency_ms int,
  deploy_state text,          -- ready | error | building | unknown
  deploy_at timestamptz,
  ssl_days_left int,
  domain_days_left int,
  booking_flow text,          -- ok | broken | not_detected
  money_flow text,            -- ok | broken | not_detected
  stripe_webhook text,        -- verifying | broken | not_detected
  pms_webhook text,           -- verifying | broken | not_detected
  notes jsonb not null default '[]'
);
create index if not exists site_health_site_time on site_health (site_id, checked_at desc);
alter table site_health enable row level security;
