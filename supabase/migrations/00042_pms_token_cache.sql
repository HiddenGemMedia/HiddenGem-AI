-- Cross-process OAuth token cache for PMS providers.
--
-- Guesty caps token requests at 5/day per app, and all Guesty clients share
-- one credential set. Each serverless sync run previously re-authenticated
-- (in-memory cache dies with the process), so one 4-hour tick burned the
-- whole daily quota and later ticks failed with 429. Guesty tokens live 24h,
-- so persisting one token serves every tenant and every run.
--
-- cache_key is a SHA-256 of (provider + credentials) - no secrets stored.
create table if not exists pms_token_cache (
  cache_key    text primary key,
  provider     text not null,
  access_token text not null,
  host_idx     int not null default 0,
  expires_at   timestamptz not null,
  updated_at   timestamptz not null default now()
);
