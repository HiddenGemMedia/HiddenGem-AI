-- Provenance for backfilled Revenue Intelligence history: rows reconstructed
-- as-of a past Monday (from booked_at timestamps + Meta daily history) are
-- marked so they can always be told apart from rows captured live by the cron.
alter table revenue_snapshots add column if not exists reconstructed boolean not null default false;
