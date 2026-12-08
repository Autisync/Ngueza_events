-- =====================================================================
-- Administrators' user list, user page and roles (0060, slice 40c).
--
-- Per role: a visitor, a client, a supplier, an administrator whose
-- session has not passed a second factor (aal1), and one whose session
-- has (aal2).
--
--   * nobody but an administrator lists accounts or reads one; a visitor
--     cannot even call the functions;
--   * the list searches email, name and phone (two characters at least),
--     filters by role and status, and pages by keyset with no row lost
--     or repeated, ties on created_at included;
--   * one account comes with its last sign-in, counts and suppliers;
--   * admin_set_role() refuses a non-administrator, an aal1 session,
--     the caller's own role, a change that is not to or from 'admin',
--     a suspended account becoming an administrator, admin -> provider
--     without a supplier, an unchanged role, an unknown role or account;
--   * an allowed change is recorded in audit_log under the caller, and
--     ends every session of the account;
--   * a plain UPDATE cannot step around it: a signed-in user, an
--     administrator included, cannot change a role to or from 'admin'
--     directly; other role changes and the service role are unaffected;
--   * nor can DELETE then INSERT of a profile, or TRUNCATE: no signed-in
--     role holds those grants on profiles any more;
--   * suspending or reactivating an administrator's account directly (a
--     role change in all but name since 0059) needs an aal2 session and
--     another administrator's account, and is recorded under the caller.
--
-- The last-administrator races need two sessions at once:
-- tests/concurrency-admins.sh.
--
-- Runs seedless, as the real anon and authenticated roles, in one
-- transaction.
-- =====================================================================
\set ON_ERROR_STOP on
begin;

select tests_user('91840000-0000-0000-0000-000000000001', 'cliente@g40c.ao',   'client');
select tests_user('91840000-0000-0000-0000-000000000002', 'telefone@g40c.ao',  'client');
select tests_user('91840000-0000-0000-0000-000000000003', 'negocio@g40c.ao',   'provider');
select tests_user('91840000-0000-0000-0000-000000000004', 'suspenso@g40c.ao',  'client');
select tests_user('91840000-0000-0000-0000-000000000005', 'semnegocio@g40c.ao', 'client');
select tests_user('91840000-0000-0000-0000-000000000009', 'admin@g40c.ao',     'admin');
select tests_user('91840000-0000-0000-0000-000000000008', 'admin2@g40c.ao',    'admin');

update profiles set full_name = 'Ana Zeferino' where id = '91840000-0000-0000-0000-000000000001';
update profiles set phone = '+244918404321'    where id = '91840000-0000-0000-0000-000000000002';
update profiles set status = 'suspended'       where id = '91840000-0000-0000-0000-000000000004';
update auth.users set last_sign_in_at = now() - interval '2 hours'
 where id = '91840000-0000-0000-0000-000000000001';
select tests_provider('91840000-0000-0000-0000-000000000003', 'service', 'g40c');

-- Sessions: the administrator on aal1 and on aal2, and two of the client's,
-- which a role change must end.
select tests_session('91840000-0000-0000-0009-000000000001', '91840000-0000-0000-0000-000000000009', interval '5 minutes');
select tests_session('91840000-0000-0000-0009-000000000002', '91840000-0000-0000-0000-000000000009', interval '1 minute');
update auth.sessions set aal = 'aal2' where id = '91840000-0000-0000-0009-000000000002';
select tests_session('91840000-0000-0000-0001-000000000001', '91840000-0000-0000-0000-000000000001', interval '1 hour');
select tests_session('91840000-0000-0000-0001-000000000002', '91840000-0000-0000-0000-000000000001', interval '1 day');
select tests_session('91840000-0000-0000-0008-000000000001', '91840000-0000-0000-0000-000000000008', interval '1 minute');

-- Asserts that p_sql raises with this SQLSTATE and, when given, names
-- this constraint. Runs as whoever is current.
create or replace function pg_temp.refused(p_sql text, p_state text, p_constraint text default null)
returns text language plpgsql as $$
declare v_state text; v_constraint text;
begin
  begin
    execute p_sql;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_constraint = constraint_name;
    if v_state <> p_state or (p_constraint is not null and v_constraint is distinct from p_constraint) then
      raise exception 'FAIL: % raised % (%), expected % (%)', p_sql, v_state, v_constraint, p_state, p_constraint;
    end if;
    return v_state;
  end;
  raise exception 'FAIL: % was not refused', p_sql;
end $$;
grant execute on function pg_temp.refused(text, text, text) to anon, authenticated;

-- ---- 1. the grants ---------------------------------------------------------
do $$
declare v_bad text;
begin
  select string_agg(f, ', ') into v_bad
    from unnest(array['admin_users(text, text, text, timestamptz, uuid, integer)', 'admin_user(uuid)',
                      'admin_set_role(uuid, text)']) f
   where has_function_privilege('anon', f, 'execute')
      or not has_function_privilege('authenticated', f, 'execute');
  if v_bad is not null then raise exception 'FAIL: wrong grants on %', v_bad; end if;
  if has_function_privilege('authenticated', 'profiles_guard_admin_role()', 'execute') then
    raise exception 'FAIL: a signed-in user can call the role guard trigger function';
  end if;
  select string_agg(r || ' ' || priv, ', ') into v_bad
    from unnest(array['anon', 'authenticated']) r, unnest(array['insert', 'delete', 'truncate']) priv
   where has_table_privilege(r, 'profiles', priv);
  if v_bad is not null then raise exception 'FAIL: profiles grants %', v_bad; end if;
  raise notice 'PASS: the admin user functions are callable by signed-in users only, and check for themselves';
end $$;

-- ---- 2. a visitor --------------------------------------------------------------
set role anon;
select tests_logout();
do $$
begin
  perform pg_temp.refused($q$select * from admin_users()$q$, '42501');
  perform pg_temp.refused($q$select * from admin_user('91840000-0000-0000-0000-000000000001')$q$, '42501');
  perform pg_temp.refused($q$select admin_set_role('91840000-0000-0000-0000-000000000001', 'admin')$q$, '42501');
  raise notice 'PASS: a visitor lists, reads and changes no account';
end $$;
reset role;

-- ---- 3. a client and a supplier ------------------------------------------------
set role authenticated;
select tests_login_on('91840000-0000-0000-0000-000000000001', '91840000-0000-0000-0001-000000000001', 'aal2');
do $$
begin
  perform pg_temp.refused($q$select * from admin_users()$q$, '42501');
  perform pg_temp.refused($q$select * from admin_user('91840000-0000-0000-0000-000000000002')$q$, '42501');
  perform pg_temp.refused($q$select admin_set_role('91840000-0000-0000-0000-000000000001', 'admin')$q$,
                          '42501', 'admin_set_role_admin');
  perform pg_temp.refused($q$update profiles set role = 'admin' where id = '91840000-0000-0000-0000-000000000001'$q$,
                          '42501');
  perform pg_temp.refused($q$delete from profiles where id = '91840000-0000-0000-0000-000000000001'$q$, '42501');
  perform pg_temp.refused($q$insert into profiles (id, email, role) values ('91840000-0000-0000-0000-0000000000f1', 'x@g40c.ao', 'admin')$q$,
                          '42501');
  raise notice 'PASS: a client, even on an aal2 session, lists nothing and makes nobody an administrator';
end $$;

select tests_login_on('91840000-0000-0000-0000-000000000003', '91840000-0000-0000-0003-000000000001', 'aal2');
do $$
begin
  perform pg_temp.refused($q$select * from admin_users()$q$, '42501');
  perform pg_temp.refused($q$select * from admin_user('91840000-0000-0000-0000-000000000003')$q$, '42501');
  perform pg_temp.refused($q$select admin_set_role('91840000-0000-0000-0000-000000000003', 'admin')$q$,
                          '42501', 'admin_set_role_admin');
  raise notice 'PASS: a supplier lists nothing and makes nobody an administrator';
end $$;
reset role;

-- ---- 4. an administrator on an aal1 session -----------------------------------
set role authenticated;
select tests_login_on('91840000-0000-0000-0000-000000000009', '91840000-0000-0000-0009-000000000001');
do $$
declare v_n int;
begin
  select count(*) into v_n from admin_users('@g40c.ao');
  if v_n <> 7 then raise exception 'FAIL: an aal1 administrator listed % of 7 accounts', v_n; end if;
  if not exists (select 1 from admin_user('91840000-0000-0000-0000-000000000001')) then
    raise exception 'FAIL: an aal1 administrator could not read an account';
  end if;
  perform pg_temp.refused($q$select admin_set_role('91840000-0000-0000-0000-000000000001', 'admin')$q$,
                          '42501', 'admin_set_role_aal2');
  perform pg_temp.refused($q$select admin_set_role('91840000-0000-0000-0000-000000000008', 'client')$q$,
                          '42501', 'admin_set_role_aal2');
  -- Nor around the function: suspending another administrator takes
  -- their powers (0059), so it needs aal2 too ...
  perform pg_temp.refused($q$update profiles set status = 'suspended' where id = '91840000-0000-0000-0000-000000000008'$q$,
                          '42501', 'admin_status_aal2');
  perform pg_temp.refused($q$update profiles set status = 'suspended' where role = 'admin'$q$,
                          '42501', 'admin_status_aal2');
  perform pg_temp.refused($q$update profiles set status = 'deleted' where id = '91840000-0000-0000-0000-000000000009'$q$,
                          '42501', 'admin_status_aal2');
  -- ... and a profile is neither deleted nor inserted again with a new role.
  perform pg_temp.refused($q$delete from profiles where id = '91840000-0000-0000-0000-000000000001'$q$, '42501');
  perform pg_temp.refused($q$delete from profiles where role = 'admin'$q$, '42501');
  perform pg_temp.refused($q$insert into profiles (id, email, role) values ('91840000-0000-0000-0000-0000000000f1', 'x@g40c.ao', 'admin')$q$,
                          '42501');
  perform pg_temp.refused($q$truncate profiles cascade$q$, '42501');
  -- A client's account is still suspended and reactivated on aal1.
  update profiles set status = 'suspended' where id = '91840000-0000-0000-0000-000000000002';
  update profiles set status = 'active' where id = '91840000-0000-0000-0000-000000000002';
  raise notice 'PASS: an administrator on aal1 lists and reads accounts but changes no role, directly or not';
end $$;
reset role;
do $$ begin
  if (select count(*) from profiles where email::text like '%@g40c.ao') <> 7
     or (select count(*) from profiles where email::text like '%@g40c.ao' and role = 'admin' and status = 'active') <> 2 then
    raise exception 'FAIL: a refused delete, insert or suspension changed an account';
  end if;
end $$;
set role authenticated;
select tests_login_on('91840000-0000-0000-0000-000000000009', '91840000-0000-0000-0009-000000000001');
-- A token with no aal claim at all is not aal2 either.
select tests_login_as('91840000-0000-0000-0000-000000000009');
do $$ begin
  perform pg_temp.refused($q$select admin_set_role('91840000-0000-0000-0000-000000000001', 'admin')$q$,
                          '42501', 'admin_set_role_aal2');
  raise notice 'PASS: claims without aal change no role';
end $$;
reset role;

-- ---- 5. an administrator on aal2: the list ----------------------------------
set role authenticated;
select tests_login_on('91840000-0000-0000-0000-000000000009', '91840000-0000-0000-0009-000000000002', 'aal2');
do $$
declare
  v_n int; v_ids uuid[]; v_seen uuid[] := '{}';
  v_c timestamptz; v_id uuid; v_last record; v_pages int := 0;
begin
  -- Search: email, name, phone digits; under two characters, ignored.
  if (select array_agg(email order by email) from admin_users('CLIENTE@G40C')) <> array['cliente@g40c.ao'] then
    raise exception 'FAIL: search by email is not a case-insensitive substring match';
  end if;
  if (select array_agg(email) from admin_users('ana zefer')) <> array['cliente@g40c.ao'] then
    raise exception 'FAIL: search by name found the wrong accounts';
  end if;
  if (select array_agg(email) from admin_users('918 404 321')) <> array['telefone@g40c.ao'] then
    raise exception 'FAIL: search by phone digits found the wrong accounts';
  end if;
  if (select count(*) from admin_users('a')) < 7 then
    raise exception 'FAIL: a one-character search was not ignored';
  end if;
  if exists (select 1 from admin_users('_%')) is distinct from exists (select 1 from profiles where email::text like '%\_\%%') then
    raise exception 'FAIL: LIKE wildcards in a search are not taken literally';
  end if;

  -- Filters.
  if (select array_agg(email order by email collate "C") from admin_users('@g40c.ao', 'admin'))
       <> array['admin2@g40c.ao', 'admin@g40c.ao'] then
    raise exception 'FAIL: the role filter';
  end if;
  if (select array_agg(email) from admin_users('@g40c.ao', null, 'suspended')) <> array['suspenso@g40c.ao'] then
    raise exception 'FAIL: the status filter';
  end if;
  if (select last_sign_in_at from admin_users('cliente@g40c')) is null then
    raise exception 'FAIL: the list has no last sign-in';
  end if;

  -- Keyset pages of two: every account once, in the order of one big page.
  -- All seven were created in this transaction, so created_at ties and
  -- the id decides.
  select array_agg(id order by created_at desc, id desc) into v_ids from admin_users('@g40c.ao');
  loop
    v_n := 0;
    for v_last in select * from admin_users('@g40c.ao', null, null, v_c, v_id, 2) loop
      v_seen := v_seen || v_last.id;
      v_n := v_n + 1;
    end loop;
    exit when v_n = 0 or v_pages > 10;
    v_pages := v_pages + 1;
    v_c := v_last.created_at;
    v_id := v_last.id;
  end loop;
  if v_seen <> v_ids or v_pages <> 4 then
    raise exception 'FAIL: keyset pages gave % in % pages, expected %', v_seen, v_pages, v_ids;
  end if;
  perform pg_temp.refused($q$select * from admin_users(null, null, null, now(), null)$q$, '22023');

  -- At most 100 a page, whatever is asked.
  select count(*) into v_n from admin_users(null, null, null, null, null, 100000);
  if v_n > 100 then raise exception 'FAIL: a page of % rows', v_n; end if;
  raise notice 'PASS: the list searches, filters and pages by keyset without losing or repeating a row';
end $$;

-- ---- 6. ...one account ----------------------------------------------------------
do $$
declare r record;
begin
  select * into r from admin_user('91840000-0000-0000-0000-000000000003');
  if r.suppliers_owned <> 1 or jsonb_array_length(r.suppliers) <> 1
     or r.suppliers -> 0 ->> 'slug' <> 't-g40c-service' or r.bookings_as_client <> 0 or r.reviews_written <> 0 then
    raise exception 'FAIL: the supplier''s account reads %', row_to_json(r);
  end if;
  select * into r from admin_user('91840000-0000-0000-0000-000000000001');
  if r.full_name <> 'Ana Zeferino' or r.last_sign_in_at is null or r.suppliers <> '[]'::jsonb then
    raise exception 'FAIL: the client''s account reads %', row_to_json(r);
  end if;
  if exists (select 1 from admin_user('91840000-0000-0000-0000-0000000000ff')) then
    raise exception 'FAIL: an account that does not exist has a row';
  end if;
  raise notice 'PASS: one account comes with its last sign-in, counts and suppliers';
end $$;

-- ---- 7. ...the guards -------------------------------------------------------------
do $$
begin
  perform pg_temp.refused($q$select admin_set_role('91840000-0000-0000-0000-000000000009', 'client')$q$,
                          '23514', 'admin_set_role_self');
  perform pg_temp.refused($q$select admin_set_role('91840000-0000-0000-0000-000000000009', 'admin')$q$,
                          '23514', 'admin_set_role_unchanged');
  perform pg_temp.refused($q$select admin_set_role('91840000-0000-0000-0000-000000000001', 'provider')$q$,
                          '23514', 'admin_set_role_transition');
  perform pg_temp.refused($q$select admin_set_role('91840000-0000-0000-0000-000000000003', 'client')$q$,
                          '23514', 'admin_set_role_transition');
  perform pg_temp.refused($q$select admin_set_role('91840000-0000-0000-0000-000000000004', 'admin')$q$,
                          '23514', 'admin_set_role_inactive');
  perform pg_temp.refused($q$select admin_set_role('91840000-0000-0000-0000-000000000001', 'client')$q$,
                          '23514', 'admin_set_role_unchanged');
  perform pg_temp.refused($q$select admin_set_role('91840000-0000-0000-0000-0000000000ff', 'admin')$q$,
                          'P0002', 'admin_set_role_target');
  perform pg_temp.refused($q$select admin_set_role('91840000-0000-0000-0000-000000000001', 'root')$q$,
                          '22023', 'admin_set_role_role');
  perform pg_temp.refused($q$select admin_set_role('91840000-0000-0000-0000-000000000001', null)$q$,
                          '22023', 'admin_set_role_role');
  -- Even an administrator on aal2 cannot step around the function.
  perform pg_temp.refused($q$update profiles set role = 'admin' where id = '91840000-0000-0000-0000-000000000001'$q$,
                          '42501');
  perform pg_temp.refused($q$update profiles set role = 'client' where id = '91840000-0000-0000-0000-000000000008'$q$,
                          '42501');
  perform pg_temp.refused($q$delete from profiles where id = '91840000-0000-0000-0000-000000000001'$q$, '42501');
  perform pg_temp.refused($q$insert into profiles (id, email, role) values ('91840000-0000-0000-0000-0000000000f1', 'x@g40c.ao', 'admin')$q$,
                          '42501');
  perform pg_temp.refused($q$update profiles set status = 'suspended' where id = '91840000-0000-0000-0000-000000000009'$q$,
                          '23514', 'admin_status_self');
  if (select role from profiles where id = '91840000-0000-0000-0000-000000000004') <> 'client'
     or (select role from profiles where id = '91840000-0000-0000-0000-000000000008') <> 'admin' then
    raise exception 'FAIL: a refused change changed a role';
  end if;
  raise notice 'PASS: own role, non-admin changes, suspended accounts, unknown roles, direct UPDATEs and DELETE + INSERT are refused';
end $$;

-- ---- 7b. ...an administrator's account, suspended and reactivated ----------------
-- On aal2, another administrator's account may be suspended and lifted
-- again, as any account's; each change is in audit_log under the caller.
do $$
declare v_n int;
begin
  select count(*) into v_n from audit_log
   where target_id = '91840000-0000-0000-0000-000000000008' and after ? 'status'
     and actor_id = '91840000-0000-0000-0000-000000000009';
  update profiles set status = 'suspended' where id = '91840000-0000-0000-0000-000000000008';
  if (select status from profiles where id = '91840000-0000-0000-0000-000000000008') <> 'suspended' then
    raise exception 'FAIL: an aal2 administrator could not suspend another administrator';
  end if;
  update profiles set status = 'active' where id = '91840000-0000-0000-0000-000000000008';
  if (select count(*) from audit_log
       where target_id = '91840000-0000-0000-0000-000000000008' and after ? 'status'
         and actor_id = '91840000-0000-0000-0000-000000000009') <> v_n + 2 then
    raise exception 'FAIL: suspending and reactivating an administrator was not recorded twice under the caller';
  end if;
  raise notice 'PASS: on aal2 another administrator''s account is suspended and reactivated, on the record';
end $$;

-- ---- 8. ...allowed changes ----------------------------------------------------------
do $$
declare v_audit record; v_n int;
begin
  select count(*) into v_n from audit_log
   where target_id = '91840000-0000-0000-0000-000000000001' and after ? 'role';

  -- client -> admin
  perform admin_set_role('91840000-0000-0000-0000-000000000001', 'admin');
  if (select role from profiles where id = '91840000-0000-0000-0000-000000000001') <> 'admin' then
    raise exception 'FAIL: client -> admin did not happen';
  end if;
  select * into v_audit from audit_log
   where target_type = 'profile' and target_id = '91840000-0000-0000-0000-000000000001' and after ? 'role'
   order by id desc limit 1;
  if v_audit.actor_id is distinct from '91840000-0000-0000-0000-000000000009'
     or v_audit.before <> '{"role": "client"}' or v_audit.after <> '{"role": "admin"}' then
    raise exception 'FAIL: the promotion was recorded as %', row_to_json(v_audit);
  end if;
  if (select count(*) from audit_log
       where target_id = '91840000-0000-0000-0000-000000000001' and after ? 'role') <> v_n + 1 then
    raise exception 'FAIL: one promotion wrote other than one audit row';
  end if;

  -- provider -> admin, then admin -> provider (they own a supplier)
  perform admin_set_role('91840000-0000-0000-0000-000000000003', 'admin');
  perform admin_set_role('91840000-0000-0000-0000-000000000003', 'provider');
  if (select role from profiles where id = '91840000-0000-0000-0000-000000000003') <> 'provider' then
    raise exception 'FAIL: admin -> provider for a supplier''s owner did not happen';
  end if;

  -- admin -> provider without a supplier: refused; admin -> client: allowed
  perform admin_set_role('91840000-0000-0000-0000-000000000005', 'admin');
  perform pg_temp.refused($q$select admin_set_role('91840000-0000-0000-0000-000000000005', 'provider')$q$,
                          '23514', 'admin_set_role_no_supplier');
  perform admin_set_role('91840000-0000-0000-0000-000000000005', 'client');
  if (select role from profiles where id = '91840000-0000-0000-0000-000000000005') <> 'client' then
    raise exception 'FAIL: admin -> client did not happen';
  end if;

  -- The new administrator from above, demoted again; the other one, too.
  perform admin_set_role('91840000-0000-0000-0000-000000000001', 'client');
  perform admin_set_role('91840000-0000-0000-0000-000000000008', 'client');
  raise notice 'PASS: allowed changes happen, and are recorded once, under the caller';
end $$;

-- The sessions are Supabase's; only the owner of the functions reads them.
reset role;
do $$ begin
  -- Promoted (and demoted again): every session gone, with its refresh token.
  if exists (select 1 from auth.sessions where user_id = '91840000-0000-0000-0000-000000000001')
     or exists (select 1 from auth.refresh_tokens where session_id in ('91840000-0000-0000-0001-000000000001',
                                                                         '91840000-0000-0000-0001-000000000002')) then
    raise exception 'FAIL: an account whose role changed kept a session';
  end if;
  if exists (select 1 from auth.sessions where user_id = '91840000-0000-0000-0000-000000000008') then
    raise exception 'FAIL: the demoted administrator kept a session';
  end if;
  if not exists (select 1 from auth.sessions where id = '91840000-0000-0000-0009-000000000002') then
    raise exception 'FAIL: changing someone else''s role ended the caller''s session';
  end if;
  raise notice 'PASS: a role change ends every session of the account, and only of that account';
end $$;
set role authenticated;
select tests_login_on('91840000-0000-0000-0000-000000000009', '91840000-0000-0000-0009-000000000002', 'aal2');

-- ---- 9. ...the last administrator ----------------------------------------------------
-- Only this administrator is left among the fixtures (the database may
-- hold others from earlier files): their own role is refused as their own,
-- and the count check stands behind it. The race between two
-- administrators is tests/concurrency-admins.sh.
do $$
begin
  perform pg_temp.refused($q$select admin_set_role('91840000-0000-0000-0000-000000000009', 'client')$q$,
                          '23514', 'admin_set_role_self');
  if (select role from profiles where id = '91840000-0000-0000-0000-000000000009') <> 'admin' then
    raise exception 'FAIL: the administrator lost their role';
  end if;
  raise notice 'PASS: an administrator cannot demote themselves';
end $$;

-- A suspended administrator is no administrator: no list, no role change.
reset role;
update profiles set role = 'admin' where id = '91840000-0000-0000-0000-000000000008';
update profiles set status = 'suspended' where id = '91840000-0000-0000-0000-000000000008';
select tests_session('91840000-0000-0000-0008-000000000002', '91840000-0000-0000-0000-000000000008', interval '1 minute');
set role authenticated;
select tests_login_on('91840000-0000-0000-0000-000000000008', '91840000-0000-0000-0008-000000000002', 'aal2');
do $$ begin
  perform pg_temp.refused($q$select * from admin_users()$q$, '42501');
  perform pg_temp.refused($q$select admin_set_role('91840000-0000-0000-0000-000000000001', 'admin')$q$,
                          '42501', 'admin_set_role_admin');
  raise notice 'PASS: a suspended administrator lists nothing and changes no role';
end $$;
reset role;

-- ---- 10. who else may change a role --------------------------------------------------
-- The guard is for signed-in users. A server path (the service role)
-- acting for an administrator is held only by 0017's profiles_guard_role,
-- as before.
select tests_login_as('91840000-0000-0000-0000-000000000009');
set role service_role;
update profiles set role = 'admin' where id = '91840000-0000-0000-0000-000000000005';
reset role;
do $$ begin
  if (select role from profiles where id = '91840000-0000-0000-0000-000000000005') <> 'admin' then
    raise exception 'FAIL: the service role could not change a role';
  end if; end $$;
-- A client registering a business still becomes a supplier themselves (0017).
select tests_user('91840000-0000-0000-0000-000000000006', 'novonegocio@g40c.ao', 'client');
select tests_provider('91840000-0000-0000-0000-000000000006', 'venue', 'g40c2');
set role authenticated;
select tests_login_as('91840000-0000-0000-0000-000000000006');
update profiles set role = 'provider' where id = '91840000-0000-0000-0000-000000000006';
reset role;
do $$ begin
  if (select role from profiles where id = '91840000-0000-0000-0000-000000000006') <> 'provider' then
    raise exception 'FAIL: a client registering a business no longer becomes a supplier';
  end if;
  raise notice 'PASS: the service role and self-service onboarding keep changing roles that do not involve admin';
end $$;

rollback;
