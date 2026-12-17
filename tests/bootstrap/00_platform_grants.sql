-- =====================================================================
-- Test-only: the grants a Supabase project carries before any
-- migration of ours runs (slice 55c).
--
-- On Supabase the platform owns default privileges in schema public, for
-- role postgres (our migration runner) and for supabase_admin:
--
--   tables     arwdDxtm  to anon, authenticated, service_role
--   sequences  rwU       to anon, authenticated (all to service_role)
--   functions  X         to anon, authenticated, service_role
--
-- So every table our migrations create is born with SELECT, INSERT,
-- UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER and MAINTAIN for visitors
-- and users, whatever 0012 says. Plain Postgres has none of that, which is
-- why the local and CI databases did not show what live has. This file
-- puts the same defaults on the role that runs the migrations here, so
-- CI meets the drift live has and 0062 has something to remove.
--
-- It does not reproduce supabase_admin's entry: that role does not exist
-- locally, and our migrations never run as it.
--
-- NEVER applied to a real environment. Run it first, before the auth shim
-- and the migrations, as the role that will run the migrations.
-- =====================================================================

-- The platform roles exist before any migration on Supabase. 0012 creates
-- them only "if not exists", with the same attributes.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    create role service_role nologin noinherit bypassrls;
  end if;
end $$;

alter default privileges in schema public
  grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public
  grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema public
  grant execute on functions to anon, authenticated, service_role;
