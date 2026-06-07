-- Drop the old auto-named unique constraint on (tenant_id, campaign_type).
-- The month-aware constraint (tenant_id, campaign_type, month) was already
-- created by migration 00034 but this older one was not removed, blocking
-- multi-month upserts.

ALTER TABLE ads_roi DROP CONSTRAINT IF EXISTS ads_roi_tenant_id_campaign_type_key;
