-- Normalize legacy monthly_performance.month_date values to the 1st of the
-- month. The performance sync now writes YYYY-MM-01, so rows synced earlier
-- with a mid-month day (Cohost 2025-02-28, Treetop 2025-08-08, Awayframes
-- 2026-03-05) would otherwise duplicate their month on the next sync.

-- Drop mid-month rows whose month already has another row for the same
-- tenant (e.g. the sync re-ran before this migration was applied).
delete from monthly_performance a
using monthly_performance b
where a.tenant_id = b.tenant_id
  and a.id <> b.id
  and extract(day from a.month_date) <> 1
  and date_trunc('month', a.month_date) = date_trunc('month', b.month_date);

-- Normalize the remaining mid-month rows to the 1st.
update monthly_performance
set month_date = date_trunc('month', month_date)::date
where extract(day from month_date) <> 1;
