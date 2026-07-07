-- Trim the three heavy, unread sub-objects from existing Guesty booking
-- payloads. money (~12.5KB), integration (~0.9KB) and listing (~0.45KB) are
-- ~96% of a Guesty booking's stored JSON, and are consumed ONLY at sync time
-- to derive the total_revenue / platform / property columns - no read path
-- touches them (audited across every consumer; extraction verified
-- byte-identical on 20,588 rows). Matches GUESTY_RAWDATA_DROP_KEYS in
-- src/lib/pms/guesty.ts, which trims new syncs.
--
-- Scoped to Guesty connections; the jsonb has-key guards make it idempotent
-- and a no-op on a fresh replay (empty table).
UPDATE pms_bookings
SET raw_data = raw_data - 'money' - 'integration' - 'listing'
WHERE tenant_id IN (SELECT tenant_id FROM pms_connections WHERE provider = 'guesty')
  AND (raw_data ? 'money' OR raw_data ? 'integration' OR raw_data ? 'listing');
