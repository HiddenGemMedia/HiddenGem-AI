-- Drop the partial unique index (PostgREST can't use partial indexes for ON CONFLICT)
DROP INDEX IF EXISTS client_contacts_ghl_id_idx;

-- Add a proper unique constraint on ghl_contact_id alone.
-- GHL contact IDs are globally unique, and NULL values don't violate UNIQUE constraints in Postgres.
ALTER TABLE client_contacts ADD CONSTRAINT client_contacts_ghl_contact_id_key UNIQUE (ghl_contact_id);
