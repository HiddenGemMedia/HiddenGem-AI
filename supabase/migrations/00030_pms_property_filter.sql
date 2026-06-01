-- Optional name filter for PMS properties.
-- When set, only properties whose name contains this string (case-insensitive) are shown.
-- Example: "AL (PP)" for Paradise Pointe to exclude GA/MI/TN listings from other sites.
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS pms_property_filter TEXT;
