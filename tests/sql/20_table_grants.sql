-- =====================================================================
-- Table grants match intent (0062, slice 55c), asked of the catalogue.
--
--   * no table, view or materialized view in public grants TRUNCATE,
--     REFERENCES, TRIGGER or MAINTAIN to anon or authenticated;
--   * anon has no UPDATE or DELETE anywhere, except the named allowlist
--     (empty: no visitor path updates or deletes);
--   * no view that runs as its owner (no security_invoker) can be
--     written by anon or authenticated: it would skip the base table's RLS;
--   * the tables only the server writes (the consent ledger, audit and
--     outbox tables) take no INSERT from anon or authenticated;
--   * no sequence in public grants UPDATE (setval) to anon or
--     authenticated, and inserts that draw from one still work as both;
--   * a table, sequence and view created AFTER every migration, by the
--     role that runs them, is born the same way;
--   * the tables listed in section 5 carry exactly the grants listed
--     (0077 onwards: a new table names its grants here).
--
-- The database these run on is built with Supabase's platform defaults
-- (tests/bootstrap/00_platform_grants.sql), so without 0062 every one of
-- these fails, as it would on live.
-- =====================================================================
\set ON_ERROR_STOP on

-- The privileges no session role may hold on a relation. MAINTAIN exists
-- from Postgres 17.
create temp table g55c_forbidden on commit preserve rows as
select p from unnest(array['TRUNCATE', 'REFERENCES', 'TRIGGER']
                     || case when current_setting('server_version_num')::int >= 170000
                             then array['MAINTAIN'] else '{}'::text[] end) p;

-- Tables on which anon may UPDATE or DELETE, each with its reason. Add a
-- row only with a policy that grants anon (or PUBLIC) the command AND a
-- real visitor path that uses it.
create temp table g55c_anon_write_allowlist (relname name primary key, reason text not null)
  on commit preserve rows;

-- Views that run as their owner (no security_invoker) and that anon or
-- authenticated can write. Such a view reads and writes the base table
-- with the owner's rights, so the caller's RLS never applies. A function,
-- so section 4 can show it catches a view created after every migration.
create function pg_temp.g55c_definer_view_writes() returns text
language sql stable as $f$
  select string_agg(r || ':' || c.relname || ':' || p, ', ' order by c.relname, r, p)
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   cross join unnest(array['anon', 'authenticated']) r
   cross join unnest(array['INSERT', 'UPDATE', 'DELETE']) p
   where n.nspname = 'public' and c.relkind = 'v'
     and not exists (select 1 from unnest(coalesce(c.reloptions, '{}')) o
                      where lower(o) in ('security_invoker=true', 'security_invoker=on',
                                         'security_invoker=1', 'security_invoker=yes'))
     and (has_table_privilege(r, c.oid, p)
          or (p in ('INSERT', 'UPDATE') and has_any_column_privilege(r, c.oid, p)))
$f$;

-- Tables only the server writes (service_role, or SECURITY DEFINER code).
-- A session role with INSERT on one could forge a record, held off by RLS
-- alone, or not at all where a policy says "with check (true)", as the
-- consent ledger's did before 0062.
create temp table g55c_server_only_insert (relname name primary key, reason text not null)
  on commit preserve rows;
insert into g55c_server_only_insert values
  ('newsletter_consent_events', 'proof of consent; lib/newsletter.ts recordConsent() writes it as service_role'),
  ('audit_log',                 'written by SECURITY DEFINER triggers'),
  ('booking_events',            'written by SECURITY DEFINER triggers'),
  ('job_runs',                  'written by the cron routes as service_role'),
  ('notification_outbox',       'written by SECURITY DEFINER triggers and service_role'),
  ('payment_events',            'webhook ledger, server-side only (no policy at all)'),
  ('rate_limit_hits',           'written by a SECURITY DEFINER function (0036)'),
  ('session_activity',          'written only by session_check(), SECURITY DEFINER (0059)'),
  ('legal_documents',           'published only through publish_legal_document(), SECURITY DEFINER (0061)'),
  ('reports',                   'filed only through file_report() and confirm_report(), SECURITY DEFINER (0063)'),
  ('report_confirmations',      'visitors'' pending reports, through request_report_confirmation() as service_role (0063)'),
  ('age_confirmations',         'the 18+ statement, through accept_signup_terms() (SECURITY DEFINER) or the email sign-up as service_role (0065)'),
  ('content_hides',             'written only by resolve_report() and restore_content(), SECURITY DEFINER (0066)');

-- ---- 1. no TRUNCATE, REFERENCES, TRIGGER or MAINTAIN for session roles ----
do $$
declare v_bad text;
begin
  select string_agg(r || ':' || c.relname || ':' || f.p, ', ' order by c.relname, r, f.p) into v_bad
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   cross join unnest(array['anon', 'authenticated']) r
   cross join g55c_forbidden f
   where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f')
     and (has_table_privilege(r, c.oid, f.p)
          -- REFERENCES can also be granted per column
          or (f.p = 'REFERENCES' and has_any_column_privilege(r, c.oid, 'REFERENCES')));
  if v_bad is not null then
    raise exception 'FAIL: session roles hold privileges only the owner and service_role should: %', v_bad;
  end if;
  raise notice 'PASS: no table or view in public is truncatable, referenceable, triggerable or maintainable by anon or authenticated';
end $$;

-- ---- 2. visitors read and insert only -------------------------------------
do $$
declare v_bad text;
begin
  select string_agg(c.relname || ':' || p, ', ' order by c.relname, p) into v_bad
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   cross join unnest(array['UPDATE', 'DELETE']) p
   where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f')
     and c.relname not in (select relname from g55c_anon_write_allowlist)
     and (has_table_privilege('anon', c.oid, p)
          or (p = 'UPDATE' and has_any_column_privilege('anon', c.oid, 'UPDATE')));
  if v_bad is not null then
    raise exception 'FAIL: anon can update or delete (0012: visitors read and insert only): %', v_bad;
  end if;
  raise notice 'PASS: anon has no UPDATE or DELETE on any table or view in public (allowlist: %)',
    coalesce((select string_agg(relname, ', ') from g55c_anon_write_allowlist), 'empty');
end $$;

-- The allowlist must not go stale: each entry is a real table with a
-- policy that lets anon or PUBLIC update or delete.
do $$
declare v_bad text;
begin
  select string_agg(a.relname, ', ') into v_bad
    from g55c_anon_write_allowlist a
   where not exists (select 1 from pg_policies p
                      where p.schemaname = 'public' and p.tablename = a.relname
                        and p.cmd in ('UPDATE', 'DELETE', 'ALL')
                        and p.roles && array['anon', 'public']::name[]);
  if v_bad is not null then
    raise exception 'FAIL: allowlisted for anon writes but no policy lets anon write: %', v_bad;
  end if;
  raise notice 'PASS: every anon-write exception has a policy behind it';
end $$;

-- ---- 2b. no writes through a view that skips RLS -------------------------
do $$
declare v_bad text := pg_temp.g55c_definer_view_writes();
begin
  if v_bad is not null then
    raise exception 'FAIL: a view that runs as its owner (no security_invoker) is writable by a session role, skipping RLS (set security_invoker, or revoke insert, update, delete): %', v_bad;
  end if;
  raise notice 'PASS: no view that runs as its owner can be written by anon or authenticated';
end $$;

-- ---- 2c. tables only the server writes ------------------------------------
do $$
declare v_bad text;
begin
  select string_agg(r || ':' || s.relname, ', ' order by s.relname, r) into v_bad
    from g55c_server_only_insert s
   cross join unnest(array['anon', 'authenticated']) r
   where has_table_privilege(r, ('public.' || quote_ident(s.relname))::regclass, 'INSERT')
      or has_any_column_privilege(r, ('public.' || quote_ident(s.relname))::regclass, 'INSERT');
  if v_bad is not null then
    raise exception 'FAIL: a session role can insert into a table only the server writes: %', v_bad;
  end if;

  select string_agg(p.tablename || ':' || p.policyname, ', ') into v_bad
    from pg_policies p
   where p.schemaname = 'public' and p.cmd in ('INSERT', 'ALL')
     and p.tablename = 'newsletter_consent_events';
  if v_bad is not null then
    raise exception 'FAIL: the consent ledger has an insert policy again: %', v_bad;
  end if;
  raise notice 'PASS: anon and authenticated insert into none of the server-only tables (%)',
    (select string_agg(relname, ', ' order by relname) from g55c_server_only_insert);
end $$;

-- ---- 3. sequences: usage, not setval ---------------------------------------
do $$
declare v_bad text;
begin
  select string_agg(r || ':' || c.relname, ', ' order by c.relname, r) into v_bad
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   cross join unnest(array['anon', 'authenticated']) r
   where n.nspname = 'public' and c.relkind = 'S'
     and has_sequence_privilege(r, c.oid, 'UPDATE');
  if v_bad is not null then
    raise exception 'FAIL: session roles can setval a sequence: %', v_bad;
  end if;

  -- USAGE is required only where the role inserts: a sequence that backs
  -- a serial or identity column of a table the role can INSERT into. A
  -- sequence of a server-only table (audit_log_id_seq) may lose USAGE.
  select string_agg(r || ':' || c.relname, ', ' order by c.relname, r) into v_bad
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    join pg_depend d on d.classid = 'pg_class'::regclass and d.objid = c.oid
                    and d.refclassid = 'pg_class'::regclass and d.deptype in ('a', 'i')
   cross join unnest(array['anon', 'authenticated']) r
   where n.nspname = 'public' and c.relkind = 'S'
     and (has_table_privilege(r, d.refobjid, 'INSERT')
          or has_column_privilege(r, d.refobjid, d.refobjsubid::smallint, 'INSERT'))
     and not has_sequence_privilege(r, c.oid, 'USAGE');
  if v_bad is not null then
    raise exception 'FAIL: session roles lost USAGE on a sequence (inserts would fail): %', v_bad;
  end if;
  raise notice 'PASS: no sequence in public can be setval''d by anon or authenticated; USAGE stays where they insert';
end $$;

-- An identity column still fills in. Since 0081 (slice e11) no table a
-- visitor inserts into draws from one (events is the server's), so this
-- is the one event an account still writes, for its own booking; the
-- serial probe below covers anon.
begin;
select tests_user('91559000-0000-0000-0000-000000000001', 'cliente@g55c.ao', 'client');
select tests_user('91559000-0000-0000-0000-000000000002', 'dono@g55c.ao', 'provider');
do $$
declare
  v_p uuid := tests_provider('91559000-0000-0000-0000-000000000002', 'venue', 'g55c');
  v_b uuid;
begin
  insert into bookings (provider_id, client_id, resource_id, status, starts_at, ends_at)
  select v_p, '91559000-0000-0000-0000-000000000001', r.id, 'requested', now() + interval '30 days', now() + interval '30 days 6 hours'
    from resources r where r.provider_id = v_p limit 1
  returning id into v_b;
  perform set_config('tests.g55c_p', v_p::text, true);
  perform set_config('tests.g55c_b', v_b::text, true);
end $$;
set local role authenticated;
select tests_login_as('91559000-0000-0000-0000-000000000001');
insert into events (name, session_id, profile_id, provider_id, props)
values ('booking_requested', 'g55c-user', auth.uid(), current_setting('tests.g55c_p')::uuid,
        jsonb_build_object('booking_id', current_setting('tests.g55c_b')));
reset role;
do $$
begin
  if (select count(*) from events where session_id = 'g55c-user' and id is not null) <> 1 then
    raise exception 'FAIL: an insert that draws an identity did not land for authenticated';
  end if;
  raise notice 'PASS: authenticated still inserts rows that draw from a sequence';
end $$;

-- A plain serial default calls nextval() as the caller, which needs USAGE.
create table g55c_serial_probe (id serial primary key, note text);
grant select, insert on g55c_serial_probe to anon;
set local role anon;
insert into g55c_serial_probe (note) values ('visitor');
reset role;
do $$
begin
  if (select count(*) from g55c_serial_probe) <> 1 then
    raise exception 'FAIL: anon could not insert through a serial default';
  end if;
  raise notice 'PASS: a serial default still works for anon';
end $$;
rollback;

-- ---- 4. what a table created after every migration is born with -----------
-- Created by the role that ran the migrations (this session's), as a new
-- migration would be, then rolled back.
begin;
create table g55c_born (id bigserial primary key, note text);
create view g55c_born_view with (security_invoker = true) as select id, note from g55c_born;
create materialized view g55c_born_mv as select id from g55c_born;
do $$
declare v_bad text;
begin
  select string_agg(r || ':' || c.relname || ':' || f.p, ', ' order by c.relname, r, f.p) into v_bad
    from pg_class c
   cross join unnest(array['anon', 'authenticated']) r
   cross join g55c_forbidden f
   where c.relname in ('g55c_born', 'g55c_born_view', 'g55c_born_mv')
     and has_table_privilege(r, c.oid, f.p);
  if v_bad is not null then
    raise exception 'FAIL: a table created after 0062 is born with: %', v_bad;
  end if;

  select string_agg(c.relname || ':' || p, ', ') into v_bad
    from pg_class c cross join unnest(array['UPDATE', 'DELETE']) p
   where c.relname in ('g55c_born', 'g55c_born_view', 'g55c_born_mv')
     and has_table_privilege('anon', c.oid, p);
  if v_bad is not null then
    raise exception 'FAIL: a table created after 0062 lets anon %', v_bad;
  end if;

  if has_sequence_privilege('anon', 'g55c_born_id_seq', 'UPDATE')
     or has_sequence_privilege('authenticated', 'g55c_born_id_seq', 'UPDATE') then
    raise exception 'FAIL: a sequence created after 0062 can be setval''d by a session role';
  end if;

  -- What it should still get: 0012's intent.
  -- (A comma list in has_table_privilege means "any of", so one per call.)
  if not (has_table_privilege('anon', 'g55c_born', 'SELECT') and has_table_privilege('anon', 'g55c_born', 'INSERT')
          and has_table_privilege('authenticated', 'g55c_born', 'SELECT')
          and has_table_privilege('authenticated', 'g55c_born', 'INSERT')
          and has_table_privilege('authenticated', 'g55c_born', 'UPDATE')
          and has_table_privilege('authenticated', 'g55c_born', 'DELETE')
          and has_table_privilege('service_role', 'g55c_born', 'TRUNCATE')
          and has_sequence_privilege('anon', 'g55c_born_id_seq', 'USAGE')
          and has_sequence_privilege('authenticated', 'g55c_born_id_seq', 'USAGE')) then
    raise exception 'FAIL: a table created after 0062 lost what 0012 grants (anon SELECT/INSERT, authenticated DML, service_role all, sequence USAGE)';
  end if;
  raise notice 'PASS: a table, view, materialized view and sequence created after every migration are born without the forbidden grants';
end $$;

-- A view that runs as its owner is still born with the default ACL's
-- writes (a default ACL cannot tell a view from a table). Section 2b is
-- what stops one being merged: show it catches this one.
create view g55c_born_definer_view as select id, note from g55c_born;
revoke select on g55c_born_definer_view from anon, authenticated;
do $$
begin
  if coalesce(pg_temp.g55c_definer_view_writes(), '') not like '%g55c_born_definer_view%' then
    raise exception 'FAIL: section 2b does not catch a writable view that runs as its owner';
  end if;
  raise notice 'PASS: a writable view that runs as its owner, created after every migration, is caught';
end $$;
rollback;

-- ---- 5. tables whose grants are listed one by one ----------------------------
-- A new table states what each session role may do on it, and this list
-- holds it to that, exactly: no more (a forgotten default grant) and no
-- less (a revoke too wide for the screens that use it). RLS narrows the
-- rows on top. anon and authenticated, SELECT/INSERT/UPDATE/DELETE.
create temp table g55c_listed (relname name primary key, grants text not null, reason text not null)
  on commit preserve rows;
insert into g55c_listed values
  ('provider_working_hours',
   'anon:SELECT,authenticated:DELETE,authenticated:INSERT,authenticated:SELECT,authenticated:UPDATE',
   'opening hours (0077, slice 59a): public read for public parceiros; the owner and administrators write'),
  ('provider_time_off',
   'authenticated:DELETE,authenticated:INSERT,authenticated:SELECT,authenticated:UPDATE',
   'time off (0077, slice 59a): the owner and administrators only; no visitor grant at all'),
  ('booking_addresses',
   'authenticated:INSERT,authenticated:SELECT',
   'the client''s address for a home service (0079, slice 59c): the client writes it once and reads their own; '
   'no UPDATE or DELETE for anyone signed in; the parceiro reads it through booking_service_address(); no visitor grant');

do $$
declare v_bad text;
begin
  select string_agg(l.relname || ' has ' || coalesce(g.got, 'nothing') || ', not ' || l.grants, '; ') into v_bad
    from g55c_listed l
    left join lateral (
      select string_agg(r || ':' || p, ',' order by r, p) as got
        from unnest(array['anon', 'authenticated']) r
       cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE']) p
       where has_table_privilege(r, ('public.' || quote_ident(l.relname))::regclass, p)
          or (p <> 'DELETE' and has_any_column_privilege(r, ('public.' || quote_ident(l.relname))::regclass, p))
    ) g on true
   where g.got is distinct from l.grants;
  if v_bad is not null then
    raise exception 'FAIL: a listed table''s grants differ from its list: %', v_bad;
  end if;
  raise notice 'PASS: the listed tables carry exactly their grants (%)',
    (select string_agg(relname, ', ' order by relname) from g55c_listed);
end $$;
