-- Per-site dashboard visibility: hidden sites keep collecting health data but
-- stay off the Site Command grid until unhidden.
alter table managed_sites add column if not exists hidden boolean not null default false;
