-- Store the Meta Pixel ID per client (needed for CAPI)
ALTER TABLE meta_client_assignments ADD COLUMN IF NOT EXISTS pixel_id TEXT;
ALTER TABLE meta_client_assignments ADD COLUMN IF NOT EXISTS capi_last_sent_at TIMESTAMPTZ;

-- Track which bookings have been sent to CAPI (prevents duplicates)
ALTER TABLE pms_bookings ADD COLUMN IF NOT EXISTS capi_sent_at TIMESTAMPTZ;
