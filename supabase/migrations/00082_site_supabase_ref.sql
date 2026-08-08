-- Each AI site runs on its own Supabase project (HGM webteam has collaborator
-- access). supabase_ref pairs a managed site with its project; the collector
-- checks all paired projects with one Management API call per sweep.
alter table managed_sites add column if not exists supabase_ref text;
alter table site_health add column if not exists db_status text; -- e.g. ACTIVE_HEALTHY | INACTIVE
