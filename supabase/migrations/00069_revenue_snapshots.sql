-- Revenue Signal: weekly per-tenant snapshots of PMS + Meta health, so the
-- platform can reason week-over-week (compression, pickup, cost trends) instead
-- of only ever seeing "right now". One row per tenant per week; re-runs upsert.
--
-- Read path: service-role only. RLS deny-all like our other internal tables.

create table if not exists revenue_snapshots (
  id                 uuid primary key default gen_random_uuid(),
  tenant_id          uuid not null references tenants(id) on delete cascade,
  week_start         date not null,

  -- PMS: forward windows (direct-revenue rules identical to revenue intelligence)
  occ_0_30           numeric(5,1),
  occ_31_60          numeric(5,1),
  occ_61_90          numeric(5,1),
  open_nights_0_30   integer,
  open_nights_31_60  integer,
  open_nights_61_90  integer,

  -- PMS: rate of fill + lead-time mix (both need pms_bookings.booked_at)
  pickup_bookings_7d integer,
  pickup_nights_7d   integer,
  lead_share_0_30    numeric(5,1),
  lead_share_31_60   numeric(5,1),
  lead_share_61_90   numeric(5,1),

  -- PMS: pricing + mix
  realized_adr       numeric(10,2),
  avg_booking_value  numeric(10,2),
  direct_share_pct   numeric(5,1),
  alos               numeric(5,1),
  cancellations_fwd  integer,

  -- Meta: last 7 days
  meta_spend_7d      numeric(12,2),
  meta_purchases_7d  integer,
  cpb                numeric(10,2),
  cpb_pct_abv        numeric(6,2),  -- the governing metric: CPB as % of avg booking value
  meta_cpm_7d        numeric(8,2),
  meta_ctr_7d        numeric(6,3),
  meta_frequency_7d  numeric(6,2),  -- impressions / reach

  created_at         timestamptz not null default now(),
  constraint revenue_snapshots_tenant_week_key unique (tenant_id, week_start)
);

create index if not exists revenue_snapshots_tenant_week
  on revenue_snapshots (tenant_id, week_start desc);

alter table revenue_snapshots enable row level security;
revoke all on revenue_snapshots from anon, authenticated;

-- Booking creation date: the basis of lead time and pickup. Populated by the
-- PMS syncs going forward (via extractGuestData, the same normalizer CAPI uses)
-- and by the one-time admin backfill route for existing rows.
alter table pms_bookings add column if not exists booked_at timestamptz;

create index if not exists pms_bookings_tenant_booked_at
  on pms_bookings (tenant_id, booked_at desc)
  where booked_at is not null;
