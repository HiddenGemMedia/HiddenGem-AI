-- Repair out-of-band schema drift so a fresh migration replay (supabase db
-- reset / bootstrapping a new environment) works.
--
-- ads_roi was created in prod via the dashboard SQL editor - no migration
-- creates it, yet 00034/00035 ALTER it, so replay used to fail at 00034.
-- Replay ordering: 00034 runs before this file, so 00034 is wrapped in a
-- to_regclass('public.ads_roi') guard that makes it a no-op when the table
-- does not exist yet; this migration then creates the table directly in its
-- FINAL prod shape (month column, default, NOT NULL, and the
-- (tenant_id, campaign_type, month) unique constraint that 00034 would have
-- added). On prod, where ads_roi already exists, every statement here is a
-- guarded no-op. The RLS lockdown is repeated here because 00052 also runs
-- before this file and its to_regclass guard skips ads_roi on a fresh replay.
--
-- client_performance_metrics (the other out-of-band table found by the
-- audit) still exists in prod with stale rows but has NO readers or writers
-- in the codebase - intentionally not recreated for fresh replays. Export
-- and drop it in a future migration once confirmed nothing external writes
-- it; 00052 guards either state with to_regclass.

-- Column order, types, defaults, and constraint names match prod exactly
-- (introspected 2026-06-11). The sync upserts with
-- onConflict: "tenant_id,campaign_type,month" (sync-ads-roi/route.ts).
CREATE TABLE IF NOT EXISTS ads_roi (
  id                           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                    UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  campaign_type                TEXT NOT NULL,
  spend                        NUMERIC,
  impressions                  BIGINT,
  website_visits               INTEGER,
  followers_leads              INTEGER,
  cost_per_follower_lead       NUMERIC,
  fb_bookings                  INTEGER,
  fb_ads_revenue               NUMERIC,
  fb_roas                      NUMERIC,
  ig_bio_leads                 INTEGER,
  email_bookings               INTEGER,
  avg_booking_value            NUMERIC,
  cost_per_booking             NUMERIC,
  pct_booking_value_spend      NUMERIC,
  ad_revenue                   NUMERIC,
  roas                         NUMERIC,
  blended_roas                 NUMERIC,
  total_direct_booking_revenue NUMERIC,
  recommended_action           TEXT,
  synced_at                    TIMESTAMPTZ DEFAULT now(),
  month                        DATE NOT NULL DEFAULT DATE_TRUNC('month', CURRENT_DATE)::date,
  CONSTRAINT ads_roi_tenant_campaign_month_unique UNIQUE (tenant_id, campaign_type, month)
);

-- Mirror the 00052 lockdown (idempotent on prod, where 00052 already applied
-- it; effective on fresh replays, where 00052 ran before the table existed).
ALTER TABLE ads_roi ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'ads_roi' AND policyname = 'no_anon_access'
  ) THEN
    CREATE POLICY no_anon_access ON ads_roi FOR ALL TO anon USING (false);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'ads_roi' AND policyname = 'no_auth_direct_access'
  ) THEN
    CREATE POLICY no_auth_direct_access ON ads_roi FOR ALL TO authenticated USING (false);
  END IF;
END $$;

REVOKE ALL ON ads_roi FROM anon, authenticated;
