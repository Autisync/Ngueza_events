-- =====================================================================
-- 0062 — table grants match intent (slice 55c)
--
-- Supabase sets default privileges in schema public, for role postgres
-- (our migration runner) and for supabase_admin: every table is born with
-- arwdDxtm (SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER,
-- MAINTAIN) for anon, authenticated and service_role, and every sequence
-- with rwU for anon and authenticated. 0012's narrower defaults sit on
-- top of that and remove nothing. Checked read-only on live, 8 Dec 2026:
-- anon could TRUNCATE 43 tables and UPDATE 24, authenticated could
-- TRUNCATE 46.
--
-- TRUNCATE skips row-level security. Nothing reaches it through PostgREST
-- today, but grants are the second wall, and they should say what 0012
-- meant: visitors read and insert, signed-in users read and write under
-- RLS, and nobody but the owner and service_role empties a table.
--
-- Every sweeping statement here is "on all tables/sequences in schema
-- public", never a list, so it is right whatever tables exist when it
-- runs. "All tables" includes views, materialized views and partitioned
-- and foreign tables.
--
-- service_role and the owner keep everything. authenticated keeps SELECT,
-- INSERT, UPDATE and DELETE as they are (RLS and the column grants from
-- 0052 and 0058 govern those), with two narrow exceptions, both writes no
-- user path makes:
--   * views that run as their owner (no security_invoker: legal_current,
--     provider_health today) lose INSERT, UPDATE and DELETE for anon and
--     authenticated. Such a view skips the base table's RLS, so if it were
--     ever auto-updatable a signed-in user could write through it
--     unchecked (section 2b);
--   * newsletter_consent_events, the consent ledger, loses INSERT for anon
--     and authenticated, and its "with check (true)" insert policy goes.
--     Only lib/newsletter.ts writes it, as service_role (section 2c).
--
-- Nothing run as anon or authenticated needs what is removed (checked
-- for slice 55c, see spec/slices/55c-table-grants.md):
--   * no LOCK TABLE runs as anon. lib/taxonomy.ts takes SHARE mode as an
--     administrator (authenticated), which needs UPDATE, DELETE, TRUNCATE
--     or MAINTAIN; authenticated keeps table-level UPDATE and DELETE on
--     providers, services and quote_requests;
--   * no materialized view exists, so nothing refreshes one;
--   * no session role creates a trigger or a foreign key. Foreign-key
--     checks run as the table owner and need no REFERENCES from the caller;
--   * no anon path updates, deletes, locks rows (FOR UPDATE / FOR SHARE)
--     or uses ON CONFLICT DO UPDATE. The three anon writes are INSERTs
--     into events, newsletter_subscribers and support_requests, and their
--     triggers only set updated_at on the new row or are SECURITY DEFINER.
--
-- Reversible by re-granting in a new migration, but only the table and
-- privilege a broken path needs: the spec explains why a sweeping
-- "grant ... on all tables" would give more than existed before 0062.
-- =====================================================================

-- ---- 1. nobody but the owner and service_role empties, references, ----
--         triggers or maintains a table
revoke truncate, references, trigger on all tables in schema public from anon, authenticated;

-- MAINTAIN exists from Postgres 17 (live and CI run 17).
do $$
begin
  if current_setting('server_version_num')::int >= 170000 then
    execute 'revoke maintain on all tables in schema public from anon, authenticated';
  end if;
end $$;

-- ---- 2. visitors read and insert only (0012's intent) -----------------
-- No exceptions. Every UPDATE or DELETE policy in public is either for
-- authenticated or for PUBLIC with a condition anon can never meet
-- (auth.uid(), is_admin(), owns_provider(), owns_quote_request(), or an
-- owner check on a parent row), and no asVisitor path updates or deletes.
-- tests/sql/20_table_grants.sql keeps that allowlist, empty.
revoke update, delete on all tables in schema public from anon;

-- ---- 2b. nobody writes through a view that runs as its owner ----------
-- Such a view reads and writes the base table with the owner's rights, so
-- the caller's RLS never applies. None is meant to be written; the
-- security_invoker views (written, where written, under the caller's RLS)
-- keep their grants. Every such view in public is found here, whatever
-- exists when this runs. tests/sql/20_table_grants.sql holds new ones to
-- the same rule, because a new view is still born with the default ACL's
-- writes (a default ACL cannot tell a view from a table).
do $$
declare v regclass;
begin
  for v in
    select c.oid::regclass
      from pg_class c
     where c.relnamespace = 'public'::regnamespace and c.relkind = 'v'
       and not exists (select 1 from unnest(coalesce(c.reloptions, '{}')) o
                        where lower(o) in ('security_invoker=true', 'security_invoker=on',
                                           'security_invoker=1', 'security_invoker=yes'))
  loop
    execute format('revoke insert, update, delete on %s from anon, authenticated', v);
  end loop;
end $$;

-- ---- 2c. the consent ledger is written by the server only -------------
-- 0011 let anyone insert into newsletter_consent_events ("with check
-- (true)"), so a visitor could forge a consent record. lib/newsletter.ts
-- recordConsent() writes it as service_role, which bypasses RLS and keeps
-- its grants; no visitor or user path writes it.
revoke insert on newsletter_consent_events from anon, authenticated;
drop policy if exists newsletter_consent_insert on newsletter_consent_events;

-- ---- 3. sequences: no setval for session roles ------------------------
-- UPDATE on a sequence allows setval(). USAGE (nextval, which identity and
-- serial defaults call) and SELECT stay.
revoke update on all sequences in schema public from anon, authenticated;

-- ---- 4. tables created from now on are born correct -------------------
-- A default ACL revoke only subtracts from the entry of the role it names
-- (here the current role, the migration runner: postgres on live), in
-- schema public. That is where Supabase's grant to anon and authenticated
-- sits, so the subtraction leaves anon=ar and authenticated=arwd for new
-- tables. tests/sql/20_table_grants.sql creates a table after every
-- migration and checks what it is born with.
alter default privileges in schema public
  revoke truncate, references, trigger on tables from anon, authenticated;
alter default privileges in schema public
  revoke update, delete on tables from anon;
alter default privileges in schema public
  revoke update on sequences from anon, authenticated;

do $$
begin
  if current_setting('server_version_num')::int >= 170000 then
    execute 'alter default privileges in schema public revoke maintain on tables from anon, authenticated';
  end if;
end $$;

-- supabase_admin's own default entry matters only for tables supabase_admin
-- itself creates in public; our migrations never do. On live the runner
-- (postgres) is not a member of supabase_admin, so this is refused there
-- and only noted. Locally there is no such role.
do $$
begin
  alter default privileges for role supabase_admin in schema public
    revoke truncate, references, trigger on tables from anon, authenticated;
  alter default privileges for role supabase_admin in schema public
    revoke update, delete on tables from anon;
  alter default privileges for role supabase_admin in schema public
    revoke update on sequences from anon, authenticated;
  if current_setting('server_version_num')::int >= 170000 then
    execute 'alter default privileges for role supabase_admin in schema public revoke maintain on tables from anon, authenticated';
  end if;
exception
  when insufficient_privilege then
    raise notice '0062: supabase_admin''s default privileges left as they are (the migration role is not a member of supabase_admin)';
  when undefined_object then
    raise notice '0062: no supabase_admin role here; nothing to change for it';
end $$;
