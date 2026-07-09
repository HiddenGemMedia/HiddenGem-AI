-- Allow the PMS providers whose adapters were added in code (factory.ts) but
-- were never added to the DB allowlist: cloudbeds, uplisting, newbook,
-- resnexus, openhotel. Saving any of these connections failed with
--   new row for relation "pms_connections" violates check constraint
--   "pms_connections_provider_check"
-- The list below is the full PMSProvider union in src/lib/pms/adapter.ts.
ALTER TABLE pms_connections
  DROP CONSTRAINT IF EXISTS pms_connections_provider_check;

ALTER TABLE pms_connections
  ADD CONSTRAINT pms_connections_provider_check
  CHECK (provider IN (
    'guesty', 'hostaway', 'lodgify', 'hostfully', 'ownerrez',
    'igms', 'smoobu', 'beds24', 'hospitable',
    'cloudbeds', 'uplisting', 'newbook', 'resnexus', 'openhotel',
    'streamline', 'liverez', 'track', 'custom'
  ));
