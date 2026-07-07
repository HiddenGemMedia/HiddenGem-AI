-- Distinguish real Meta CAPI deliveries from queue-clearing skips.
-- Values: 'sent' | 'skipped_stale' | 'skipped_no_signal'.
-- Historical rows stay NULL (outcome unknowable - capi_sent_at conflated all three).
ALTER TABLE pms_bookings ADD COLUMN IF NOT EXISTS capi_status TEXT;
