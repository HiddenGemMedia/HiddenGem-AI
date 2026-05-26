ALTER TABLE ghl_connections
  ADD COLUMN IF NOT EXISTS last_error       TEXT,
  ADD COLUMN IF NOT EXISTS last_checked_at  TIMESTAMPTZ;
