-- Bring stored PMS bookings in line with the team's "PMS Reporting" sheet.
--
-- APPLY BY HAND. Netlify's build is just `npm run build`; nothing runs the
-- files in this directory. Paste this into the Supabase SQL editor for the
-- hiddengem project. Every statement is idempotent, so a re-run is harmless.
--
-- WHY
-- The sheet (Google Sheet "PMS Reporting", owner Makenna Moran, 27 Aug 2026,
-- https://docs.google.com/spreadsheets/d/1QKJ25NKCJK07d8Bu1EvQD5ccqQWqPmbsze3U9vDlTBg)
-- is how account managers pull direct revenue per client by hand, and the
-- dashboards must produce the same numbers. Three stored-data gaps stood
-- between the two, all Uplisting except the last:
--
--   1. Uplisting sends needs_check_in and needs_check_out as booking statuses.
--      The adapter had no mapping for them, so they were stored verbatim and
--      never matched the REVENUE_STATUSES allowlist that every revenue reader
--      uses. Live counts today: 6 and 347 rows. The sheet counts both.
--   2. The sheet reports Uplisting on Gross Revenue. The adapter preferred
--      total_payout (the host-side figure after channel fees), so stored
--      total_revenue sat below the sheet on every row. gross_revenue is in
--      the stored payload on 907 of 907 rows, so it can be recomputed here
--      without a resync.
--   3. upsert_pms_derived_metrics (00053) only counted status = 'confirmed',
--      so checked_in / checked_out / closed / booked / reserved stays never
--      reached the derived occupancy, ADR, RevPAR and revenue metrics. It
--      also counted owner stays as occupied, revenue-earning nights, and let
--      negative refund rows subtract from revenue.
--
-- The adapter changes shipped alongside this file (src/lib/pms/uplisting.ts)
-- fix new rows; this file fixes the rows already stored.

-- ---------------------------------------------------------------------------
-- 1. Fold the two unmapped Uplisting statuses into the canonical set.
--    A guest who still needs to check in holds a confirmed booking; one who
--    still needs to check out is in the house. Mirrors the adapter's new
--    STATUS_MAP entries.
-- ---------------------------------------------------------------------------
UPDATE pms_bookings SET status = 'confirmed'  WHERE status = 'needs_check_in';
UPDATE pms_bookings SET status = 'checked_in' WHERE status = 'needs_check_out';

-- ---------------------------------------------------------------------------
-- 2. Recompute Uplisting total_revenue from the stored payload's gross_revenue.
--    Only rows whose payload carries a numeric gross_revenue and whose stored
--    value differs are touched, so this is safe to re-run and leaves the other
--    providers alone. Scoped through pms_connections because pms_bookings has
--    no provider column of its own.
-- ---------------------------------------------------------------------------
--    total_revenue is NUMERIC(10,2), so both the assignment and the "already
--    equal" test round to 2 places; without that, any payload value with more
--    decimals would be rewritten on every re-run. The CASE keeps the cast
--    behind the numeric check whatever order the planner evaluates predicates.
--    Scoping by tenant is exact today: the two Uplisting tenants (Parker
--    Reserve, StayLuxe) hold no other connection, and the gross_revenue key
--    only exists on Uplisting payloads.
UPDATE pms_bookings b
SET    total_revenue = ROUND((b.raw_data->>'gross_revenue')::numeric, 2)
FROM   pms_connections c
WHERE  c.tenant_id = b.tenant_id
  AND  c.provider  = 'uplisting'
  AND  b.raw_data->>'gross_revenue' ~ '^-?[0-9]+(\.[0-9]+)?$'
  AND  b.total_revenue IS DISTINCT FROM (
         CASE WHEN b.raw_data->>'gross_revenue' ~ '^-?[0-9]+(\.[0-9]+)?$'
              THEN ROUND((b.raw_data->>'gross_revenue')::numeric, 2)
         END);

-- ---------------------------------------------------------------------------
-- 3. Derived daily metrics: count every real-stay status, not just 'confirmed';
--    leave owner stays out; floor refunds at zero.
--    Body copied from 00053_derived_metrics_property_filter.sql with three
--    changes to the booking predicate and the revenue expression:
--      a. status IN (...) mirrors REVENUE_STATUSES in src/lib/pms/statuses.ts
--         and must be kept in step with it.
--      b. Owner stays and owner blocks are excluded. They are not guest
--         bookings, so they must not count as occupied nights or as revenue
--         (owner stays are excluded from every figure). The NOT IN list
--         mirrors OWNER_EXACT in src/lib/meta/direct-booking-platforms.ts:
--         lowercase the label, strip everything but letters and digits, then
--         compare exactly, which is what classifyChannel() does in TS.
--      c. GREATEST(total_revenue, 0) mirrors clampBookingRevenue(): refund and
--         adjustment rows sync under real-stay statuses with a negative
--         total_revenue and would otherwise subtract from ADR and revenue.
--
--    What this function does NOT do: split direct from OTA. The adr, revpar
--    and total_revenue rows it writes are ALL guest channels on a stay-date
--    basis. Option taken: keep them all-channel here and say so at the one
--    team-facing reader (src/lib/anthropic/tools/get-performance.ts), rather
--    than compute direct-only variants in the sync path. Nothing on a
--    dashboard reads these rows any more; the dashboards and Jarvis' own
--    occupancy / revenue_summary tools compute live from pms_bookings with
--    isDirectPlatform, and that is where the sheet's direct figure comes
--    from. The OTA rule is fragment- and word-based (OTA_FRAGMENTS, OTA_WORDS)
--    and duplicating it into SQL would give it a second home to drift in.
--    Note: performance_metrics rows already written for past dates are only
--    corrected when this function is re-run for those (tenant, date) pairs;
--    the PMS sync re-runs it for the last 90 days on every cycle.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION upsert_pms_derived_metrics(p_tenant_id UUID, p_date DATE)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
AS $$
DECLARE
  v_included     TEXT[];     -- pms_properties.id values stored as text (00033)
  v_props        INTEGER;
  v_booked_units NUMERIC;   -- occupied units on p_date
  v_daily_rev    NUMERIC;   -- revenue attributed to p_date (pro-rated per night)
  v_occ          NUMERIC;
  v_adr          NUMERIC;
  v_revpar       NUMERIC;
BEGIN
  SELECT pms_included_property_ids INTO v_included
  FROM tenants WHERE id = p_tenant_id;

  -- Empty array means "no filter", same as null (matches resolvePropertyIds)
  IF v_included IS NOT NULL AND cardinality(v_included) = 0 THEN
    v_included := NULL;
  END IF;

  -- Compare as text: the column is TEXT[] while pms_properties.id is UUID
  SELECT GREATEST(COUNT(*), 1) INTO v_props
  FROM pms_properties
  WHERE tenant_id = p_tenant_id
    AND (v_included IS NULL OR id::TEXT = ANY(v_included));

  -- Count occupied units and attribute nightly revenue for this specific day.
  -- Each booking contributes total_revenue / nights to each day it covers.
  -- Status list mirrors REVENUE_STATUSES, the owner list mirrors OWNER_EXACT,
  -- and GREATEST(.., 0) mirrors clampBookingRevenue (see the section header).
  -- GREATEST ignores NULL, so a NULL total_revenue contributes 0, the same as
  -- clampBookingRevenue(null) in TS.
  SELECT
    COALESCE(COUNT(*), 0),
    COALESCE(SUM(
      GREATEST(total_revenue::NUMERIC, 0) / GREATEST((check_out - check_in)::NUMERIC, 1)
    ), 0)
  INTO v_booked_units, v_daily_rev
  FROM pms_bookings
  WHERE tenant_id = p_tenant_id
    AND status IN ('confirmed', 'checked_in', 'checked_out', 'closed', 'booked', 'reserved')
    AND lower(regexp_replace(COALESCE(platform, ''), '[^a-zA-Z0-9]', '', 'g'))
        NOT IN ('owner', 'ownerguest', 'ownerblock', 'ownerstay', 'ownerstays')
    AND check_in  <= p_date
    AND check_out  > p_date
    AND (v_included IS NULL OR property_id::TEXT = ANY(v_included));

  v_occ    := ROUND(v_booked_units / v_props * 100, 2);
  v_adr    := CASE WHEN v_booked_units > 0
                THEN ROUND(v_daily_rev / v_booked_units, 2)
                ELSE 0
              END;
  v_revpar := ROUND(v_daily_rev / v_props, 2);

  INSERT INTO performance_metrics(tenant_id, metric_date, metric_type, metric_value, source)
  VALUES
    (p_tenant_id, p_date, 'occupancy_rate', v_occ,       'pms_derived'),
    (p_tenant_id, p_date, 'adr',            v_adr,       'pms_derived'),
    (p_tenant_id, p_date, 'revpar',         v_revpar,    'pms_derived'),
    (p_tenant_id, p_date, 'total_revenue',  v_daily_rev, 'pms_derived')
  ON CONFLICT (tenant_id, metric_date, metric_type, dimensions)
  DO UPDATE SET metric_value = EXCLUDED.metric_value;
END;
$$;
