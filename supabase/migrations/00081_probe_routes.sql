-- Per-site API route discovery cache: which routes the health probes found
-- for each flow (listings/action/money/webhooks). Refreshed automatically
-- when a cached route vanishes or daily for flows with no route yet.
alter table managed_sites add column if not exists probe_routes jsonb not null default '{}';
