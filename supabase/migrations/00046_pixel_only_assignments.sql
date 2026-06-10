-- Allow pixel-only Meta assignments. CAPI sends need only a pixel + the
-- agency token; an ad account is only required for the ads-insights sync.
-- Clients like Stay Saluda run CAPI without a connected ad account.
ALTER TABLE meta_client_assignments ALTER COLUMN ad_account_id DROP NOT NULL;
