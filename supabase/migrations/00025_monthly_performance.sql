CREATE TABLE IF NOT EXISTS monthly_performance (
  id                          UUID        DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id                   UUID        NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  month_date                  DATE        NOT NULL,
  -- Prior year
  ly_total_booking_revenue    NUMERIC,
  ly_direct_booking_revenue   NUMERIC,
  ly_direct_booking_split_pct NUMERIC,
  -- Current period
  total_booking_revenue       NUMERIC,
  direct_booking_revenue      NUMERIC,
  direct_booking_split_pct    NUMERIC,
  website_traffic             INTEGER,
  -- Ads (total only - no retargeting/discovery breakdown)
  ad_spend                    NUMERIC,
  cost_per_follower           NUMERIC,
  cost_per_lead               NUMERIC,
  cost_per_booking            NUMERIC,
  -- Leads
  new_leads                   INTEGER,
  ttl_leads                   INTEGER,
  lead_growth_pct             NUMERIC,
  -- Followers
  ig_followers                INTEGER,
  fb_followers                INTEGER,
  tiktok_followers            INTEGER,
  ttl_followers               INTEGER,
  follower_growth_pct         NUMERIC,
  -- Views
  ig_views                    INTEGER,
  fb_views                    INTEGER,
  tiktok_views                INTEGER,
  total_views                 INTEGER,
  total_view_growth           NUMERIC,
  -- Notes
  notes                       TEXT,
  synced_at                   TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(tenant_id, month_date)
);

CREATE INDEX IF NOT EXISTS monthly_performance_tenant_month
  ON monthly_performance(tenant_id, month_date DESC);

ALTER TABLE tenants
  ADD COLUMN IF NOT EXISTS performance_sheet_gid TEXT;
