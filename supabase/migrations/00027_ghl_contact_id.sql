ALTER TABLE client_contacts ADD COLUMN IF NOT EXISTS ghl_contact_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS client_contacts_ghl_id_idx ON client_contacts(tenant_id, ghl_contact_id) WHERE ghl_contact_id IS NOT NULL;
