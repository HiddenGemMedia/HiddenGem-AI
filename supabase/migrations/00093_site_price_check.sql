-- Site Command: can this site actually quote a price, not just answer.
--
-- WHY
-- The action probe POSTs junk at a site's quote route and calls the booking
-- flow healthy when the route rejects it with a 4xx, on the reasoning that a
-- route which validates its input is alive. That is true about the ROUTE and
-- says nothing about the PMS behind it. staysaluda.com answers
--   400 {"error":"listingId, checkIn, checkOut are required"}
-- to a junk POST whether Guesty is healthy or completely dead, and that site
-- has no listings API, so on 30 Aug 2026 its whole booking verdict rested on
-- that one meaningless 400.
--
-- Meanwhile guests picking real dates were being shown "these dates look open,
-- but we can't price them online right now". Site Command was green the whole
-- time and could not have been anything else.
--
-- These three columns let the collector ask the question a guest asks.

-- The seeded request. Opt-in per site, because a quote is a REAL call against
-- the client's own PMS account, and because it cannot be guessed: every
-- template generation expects a different body, and listing ids are not
-- public. A site with no fixture reports not_configured and never alerts.
--
-- Shape:
--   {
--     "path": "/api/guesty/quote",
--     "label": "Mountain Moonlight",
--     "body": {
--       "listingId": "<a real listing id>",
--       "checkIn":  "{{checkIn}}",
--       "checkOut": "{{checkOut}}",
--       "guestsCount": 2
--     }
--   }
-- The two placeholders are substituted at probe time with a date 30 days out
-- and 3 nights later.
alter table managed_sites add column if not exists quote_probe jsonb;

comment on column managed_sites.quote_probe is
  'Seeded quote request for the priceability probe. NULL = never checked (not_configured), which is reported as a gap, not as healthy. See src/lib/sites/collector.ts.';

-- priced | unpriced | not_configured | not_checked
--   priced          a real total came back for real dates
--   unpriced        the route answered and produced no price. THE ONLY STATE
--                   THAT ALERTS, and only on two consecutive checks
--   not_configured  no fixture seeded: nobody has ever asked
--   not_checked     a fixture exists, but the site was not serving, so the
--                   outage is the story. Kept apart from not_configured
--                   because "no way to check" and "chose not to check" are
--                   different facts.
alter table site_health add column if not exists price_check text;

-- The plain sentence shown on the dashboard, posted to Chat and handed to
-- Jarvis. It names the dates that were asked for, which is why it lives here
-- and never inside the alert's condition set: those dates move every day, and
-- a condition string that changes daily would re-alert the same unchanged
-- break once a day forever.
alter table site_health add column if not exists price_detail text;

create index if not exists site_health_price_check_idx
  on site_health (site_id, checked_at desc)
  where price_check = 'unpriced';

-- ── Seed: staysaluda.com ────────────────────────────────────────────────────
-- The site this was built for. Listing 6887a11247e07b000f50d650 is
-- "NC SMR (5) Mountain Moonlight" in pms_properties, and it was verified by
-- hand on 31 Aug 2026 to return a real quote (893.20 USD for 3 nights, 30 days
-- out) through https://staysaluda.com/api/guesty/quote.
--
-- Any real, bookable listing on the site works here. If this one is ever
-- delisted the probe will read unpriced and alert, which is a false alarm with
-- an obvious fix: point the fixture at another listing. That is the right way
-- round - a fixture that has gone stale should be loud, not silent.
update managed_sites
set quote_probe = jsonb_build_object(
  'path',  '/api/guesty/quote',
  'label', 'Mountain Moonlight',
  'body',  jsonb_build_object(
    'listingId',   '6887a11247e07b000f50d650',
    'checkIn',     '{{checkIn}}',
    'checkOut',    '{{checkOut}}',
    'guestsCount', 2
  )
)
where url = 'https://staysaluda.com';
