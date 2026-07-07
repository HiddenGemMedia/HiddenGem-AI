-- Allow 'hospitable' as a PMS provider (Hospitable Public API v2).
ALTER TABLE pms_connections
  DROP CONSTRAINT IF EXISTS pms_connections_provider_check;

ALTER TABLE pms_connections
  ADD CONSTRAINT pms_connections_provider_check
  CHECK (provider IN (
    'guesty', 'hostaway', 'lodgify', 'ownerrez',
    'hostfully', 'hospitable', 'igms', 'smoobu', 'beds24',
    'streamline', 'liverez', 'track', 'custom'
  ));
