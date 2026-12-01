-- =====================================================================
-- 0052 — the street is read only through provider_address() (slice 55)
--
-- Apply AFTER the slice-55 build is deployed. That build reads the street
-- through provider_address() (0051); the build before it selects
-- providers.address_line / lat / lng (and `p.*`) directly, and would fail
-- on every supplier page, booking, painel and admin review once this is
-- in. So: 0051, deploy, then this. Rolling the deploy back afterwards
-- needs this undone first (see docs/runbooks.md).
--
-- Before this, the street, latitude and longitude of every published
-- supplier were readable by anyone: by visitors through the 0031 column
-- grant, and by every signed-in user through the table-wide SELECT, so
-- any account could list every supplier's street through PostgREST.
--
-- A column revoke under a table-level grant is a no-op in Postgres, so
-- authenticated loses the table-level SELECT and gets every other column
-- back by name. tests/sql/13_service_areas.sql fails if a column added to
-- providers later is left out of this grant.
-- =====================================================================

revoke select (address_line, lat, lng) on providers from anon;

revoke select on providers from authenticated;
grant select (
  id, owner_id, supplier_type, concurrency_limit, slug, name, description,
  category_id, location_id, phone, whatsapp, email, website, social,
  verification_status, verified_at, verified_by, rejection_reason,
  years_active_declared, is_published, published_at, created_at, updated_at,
  submitted_at, is_demo, address_visibility
) on providers to authenticated;
