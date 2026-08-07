-- Price suggestions (Revenue Intelligence Tier 1): every suggestion is stored
-- with its full inputs so the model can be graded against what later happened
-- (self-calibration once rate calendars sync). Service-role only: RLS enabled
-- with no policies, matching revenue_snapshots.
create table if not exists price_suggestions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  property_id uuid not null,
  target_start date not null,          -- first night (Fri for weekend targets)
  target_end date not null,            -- last night (exclusive checkout basis)
  band jsonb not null,                 -- {p10,p25,p50,p75,p90,max,n,source:"property"|"fleet"}
  pace jsonb not null,                 -- {percentile,onBooksNights,leadDays,history}
  suggestion_low numeric(10,2),        -- null = insufficient history
  suggestion_high numeric(10,2),
  position text not null,              -- 'top_of_band' | 'middle' | 'hold_promo' | 'insufficient'
  confidence text not null,            -- 'high' | 'medium' | 'low'
  reasons jsonb not null default '[]',
  created_at timestamptz not null default now(),
  unique (tenant_id, property_id, target_start)
);
alter table price_suggestions enable row level security;
