-- Meta click identifiers, captured in the browser and held until a booking
-- shows up that they belong to.
--
-- WHY
-- Measured 1 Sep 2026: of 83,274 recent bookings across the 21 CAPI-enabled
-- clients, ZERO carried an fbclid, _fbc or _fbp. Every Purchase event we send
-- is therefore matched on hashed identity alone - Meta guessing that our guest
-- and its user are the same person. fbc is the only DETERMINISTIC link between
-- a specific ad click and a specific booking, and we had none of them.
--
-- The click id lives in a browser. The booking arrives through the PMS days
-- later carrying an email and a phone. Something has to hold the first until
-- the second turns up, and this is it.
--
-- ── WHY ITS OWN TABLE AND NOT A COLUMN ON client_contacts ─────────────────
-- client_contacts is CRM data, mirrored from GoHighLevel, and a contact there
-- is a person somebody in the business knows about. Most people who click an
-- ad and fill in a form are not in it yet, so writing click ids there would
-- mean inventing contact rows - with a required name we do not have - for
-- every anonymous form fill. That pollutes a client-facing table with tracking
-- rows to solve a joining problem. This table is tracking data, it is joined
-- on demand, and it can be truncated without losing anything a client sees.
-- ── ONE IDENTITY KEY, NOT TWO PARTIAL ONES ───────────────────────────────
-- The first cut of this table had two PARTIAL unique indexes, one on
-- (tenant_id, email) where email is not null and one on the phone. That does
-- not work, and it fails at write time rather than at migration time:
-- ON CONFLICT can only infer a partial index when the statement repeats the
-- index predicate, which PostgREST never emits. Verified against this database
-- on 1 Sep 2026 - the upsert returned
--   42P10: there is no unique or exclusion constraint matching the ON CONFLICT
--          specification
-- so every single capture would have been refused.
--
-- match_key collapses the two into one plain unique: the email when there is
-- one, otherwise the phone with a prefix so a phone can never collide with an
-- address. email and phone are still stored and indexed separately, because
-- the CAPI sync looks people up by either.
drop table if exists meta_click_ids;

create table meta_click_ids (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references tenants(id) on delete cascade,
  -- Lowercased at write time. Either may be absent, but never both: a click id
  -- attached to nobody can never be matched to a booking.
  email         text,
  phone         text,
  -- email, else 'p:<digits>'. One row per person per tenant.
  match_key     text not null,
  -- Meta's own formats: fb.<subdomain index>.<creation ms>.<id>
  fbc           text,
  fbp           text,
  -- When the CLICK happened, not when the row was written. Meta's default
  -- window is 7-day click, so this decides whether the id can still attribute
  -- anything by the time a booking arrives.
  captured_at   timestamptz not null default now(),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  constraint meta_click_ids_has_identifier check (email is not null or phone is not null),
  constraint meta_click_ids_has_click check (fbc is not null or fbp is not null),
  constraint meta_click_ids_tenant_key unique (tenant_id, match_key)
);

-- Lookup paths for the sync: by email, and by phone.
create index if not exists meta_click_ids_tenant_email_idx
  on meta_click_ids (tenant_id, email) where email is not null;
create index if not exists meta_click_ids_tenant_phone_idx
  on meta_click_ids (tenant_id, phone) where phone is not null;
create index if not exists meta_click_ids_tenant_captured_idx
  on meta_click_ids (tenant_id, captured_at desc);

comment on table meta_click_ids is
  'Meta click identifiers captured browser-side on client websites, held until a PMS booking matches by email or phone. Tracking data, not CRM data. See src/lib/meta/click-ids.ts and /api/v1/public/attribution.';

alter table meta_click_ids enable row level security;
-- No policies: reached only by the service role (the ingest route and the CAPI
-- sync). RLS on with no policy means anon and authenticated see nothing, which
-- is the intent - this is never read from a browser.
