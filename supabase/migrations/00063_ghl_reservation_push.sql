-- Push reservation data to GoHighLevel (a WRITE path, mirroring Meta CAPI).
--
-- Per-tenant opt-in + last-push status on ghl_connections, and per-booking
-- dedup markers on pms_bookings (parallel to capi_sent_at / capi_status).
-- All columns are nullable / defaulted so this is a metadata-only change on the
-- large pms_bookings table (no rewrite).

ALTER TABLE ghl_connections
  ADD COLUMN IF NOT EXISTS push_reservations_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS last_push_at    TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_push_error TEXT;

ALTER TABLE pms_bookings
  -- Set only on a SUCCESSFUL contacts/upsert; the dequeue + dedup marker.
  ADD COLUMN IF NOT EXISTS ghl_pushed_at   TIMESTAMPTZ,
  -- 'sent' today; leaves room for future skip/why states like capi_status.
  ADD COLUMN IF NOT EXISTS ghl_push_status TEXT;
