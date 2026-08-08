-- Display names become the primary domain; the Netlify slug moves to its own
-- column (console deep-links and platform detection need it).
alter table managed_sites add column if not exists slug text;
update managed_sites set slug = name where slug is null;
