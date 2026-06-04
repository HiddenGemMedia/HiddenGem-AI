-- Store an explicit list of property IDs to include in the dashboard.
-- When set (non-null, non-empty), only these properties are shown.
-- When null/empty, the old pms_property_filter text match is used as fallback,
-- and if that's also null, all properties are shown.
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS pms_included_property_ids TEXT[];
