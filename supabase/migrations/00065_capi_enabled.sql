-- Per-client on/off switch for Meta CAPI sends.
-- Deliberately a NEW column: the existing is_active flag is shared with the
-- ads-insights sync, ROI generator, campaigns and performance routes, so it
-- must NOT double as the CAPI toggle (disabling it would kill all of those).
-- DEFAULT true = zero behavior change for existing configured clients.
alter table meta_client_assignments
  add column if not exists capi_enabled boolean not null default true;
