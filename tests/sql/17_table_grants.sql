-- =====================================================================
-- Table grants match intent (0062, slice 55c), asked of the catalogue.
--
--   * no table, view or materialized view in public grants TRUNCATE,
--     REFERENCES, TRIGGER or MAINTAIN to anon or authenticated;
--   * anon has no UPDATE or DELETE anywhere, except the named allowlist
--     (empty: no visitor path updates or deletes);
--   * no sequence in public grants UPDATE (setval) to anon or
--     authenticated, and inserts that draw from one still work as both;
--   * a table, sequence and view created AFTER every migration, by the
--     role that runs them, is born the same way.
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

  select string_agg(r || ':' || c.relname, ', ' order by c.relname, r) into v_bad
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   cross join unnest(array['anon', 'authenticated']) r
   where n.nspname = 'public' and c.relkind = 'S'
     and not has_sequence_privilege(r, c.oid, 'USAGE');
  if v_bad is not null then
    raise exception 'FAIL: session roles lost USAGE on a sequence (inserts would fail): %', v_bad;
  end if;
  raise notice 'PASS: no sequence in public can be setval''d by anon or authenticated; USAGE stays';
end $$;

-- An identity column still fills in for both roles.
begin;
set local role anon;
select tests_logout();
insert into events (name, session_id) values ('search_performed', 'g55c-anon');
reset role;
select tests_user('91559000-0000-0000-0000-000000000001', 'cliente@g55c.ao', 'client');
set local role authenticated;
select tests_login_as('91559000-0000-0000-0000-000000000001');
insert into events (name, session_id) values ('search_performed', 'g55c-user');
reset role;
do $$
begin
  if (select count(*) from events where session_id in ('g55c-anon', 'g55c-user') and id is not null) <> 2 then
    raise exception 'FAIL: an insert that draws an identity did not land for anon and authenticated';
  end if;
  raise notice 'PASS: anon and authenticated still insert rows that draw from a sequence';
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
rollback;
