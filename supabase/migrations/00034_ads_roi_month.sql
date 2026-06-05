-- Add month column to ads_roi so data accumulates per-month instead of being
-- overwritten on every sync. Month is stored as the first day of the period
-- (e.g. 2026-06-01 for June 2026 data).

ALTER TABLE ads_roi ADD COLUMN IF NOT EXISTS month DATE;

-- Backfill existing rows using their synced_at timestamp
UPDATE ads_roi SET month = DATE_TRUNC('month', synced_at)::date WHERE month IS NULL;

-- Now enforce NOT NULL
ALTER TABLE ads_roi ALTER COLUMN month SET NOT NULL;
ALTER TABLE ads_roi ALTER COLUMN month SET DEFAULT DATE_TRUNC('month', CURRENT_DATE)::date;

-- Unique constraint: one row per tenant × campaign_type × month
ALTER TABLE ads_roi DROP CONSTRAINT IF EXISTS ads_roi_tenant_campaign_unique;
ALTER TABLE ads_roi ADD CONSTRAINT ads_roi_tenant_campaign_month_unique
  UNIQUE (tenant_id, campaign_type, month);
