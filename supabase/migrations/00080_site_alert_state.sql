-- Site alert dedupe: the condition set we last told the team about, per site.
-- Alerts fire only when the set CHANGES (break or recovery) - never repeats.
alter table managed_sites add column if not exists last_alerted_conditions jsonb not null default '[]';
