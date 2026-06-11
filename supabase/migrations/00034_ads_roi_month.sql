-- Add month column to ads_roi so data accumulates per-month instead of being
-- overwritten on every sync. Month is stored as the first day of the period
-- (e.g. 2026-06-01 for June 2026 data).

-- Guarded for fresh replays: ads_roi was created out-of-band in prod, so no
-- earlier migration creates it. When the table does not exist yet this file
-- is a no-op and 00056_schema_replay_repair.sql creates the full final shape
-- (month column + unique constraint included).
DO $$
BEGIN
  IF to_regclass('public.ads_roi') IS NULL THEN
    RETURN;
  END IF;

  ALTER TABLE ads_roi ADD COLUMN IF NOT EXISTS month DATE;

  -- Backfill existing rows using their synced_at timestamp
  UPDATE ads_roi SET month = DATE_TRUNC('month', synced_at)::date WHERE month IS NULL;

  -- Now enforce NOT NULL
  ALTER TABLE ads_roi ALTER COLUMN month SET NOT NULL;
  ALTER TABLE ads_roi ALTER COLUMN month SET DEFAULT DATE_TRUNC('month', CURRENT_DATE)::date;

  -- Unique constraint: one row per tenant x campaign_type x month
  ALTER TABLE ads_roi DROP CONSTRAINT IF EXISTS ads_roi_tenant_campaign_unique;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'ads_roi_tenant_campaign_month_unique'
      AND conrelid = 'public.ads_roi'::regclass
  ) THEN
    ALTER TABLE ads_roi ADD CONSTRAINT ads_roi_tenant_campaign_month_unique
      UNIQUE (tenant_id, campaign_type, month);
  END IF;
END $$;
