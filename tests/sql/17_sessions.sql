-- =====================================================================
-- Sessions (0059, slice 40b).
--
--   * a visitor can call none of the session functions and read no
--     activity;
--   * a user sees and ends only their own sessions; someone else's is
--     'missing' to them and survives every attempt;
--   * ending a session kills its refresh tokens (the cascade Supabase has);
--   * session_check() enforces the limits: 14 days idle / 30 days in all
--     for a regular account, 30 minutes / 12 hours for an administrator,
--     and Supabase's own not_after; a session past them is deleted;
--   * activity is written at most once a minute per session;
--   * my_sessions() leaves out sessions past their limits;
--   * an administrator lists and ends anyone's sessions, recorded in
--     audit_log; nobody else can;
--   * a role change, a suspension or a deletion ends every session of the
--     account, except a client becoming a supplier by registering one;
--   * the scheduled sweep ends sessions past their limits that the app
--     never sees, and only the service role may run it;
--   * nobody but an administrator changes an account's status or
--     verified flags, so a suspension stays in force; a suspended
--     administrator is not is_admin().
--
-- Runs seedless, as the real anon and authenticated roles, in one
-- transaction (now() is fixed throughout; ages are set relative to it).
-- =====================================================================
\set ON_ERROR_STOP on
begin;

select tests_user('91740000-0000-0000-0000-000000000001', 'eu@g40b.ao',       'client');
select tests_user('91740000-0000-0000-0000-000000000002', 'outro@g40b.ao',    'client');
select tests_user('91740000-0000-0000-0000-000000000003', 'negocio@g40b.ao',  'client');
select tests_user('91740000-0000-0000-0000-000000000004', 'suspenso@g40b.ao', 'client');
select tests_user('91740000-0000-0000-0000-000000000009', 'admin@g40b.ao',    'admin');
select tests_user('91740000-0000-0000-0000-000000000008', 'admin2@g40b.ao',   'admin');

-- Me: three devices. The other user: one. The administrator: one.
select tests_session('91740000-0000-0000-0001-000000000001', '91740000-0000-0000-0000-000000000001', interval '2 days',
                     'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36', '102.218.10.20');
select tests_session('91740000-0000-0000-0001-000000000002', '91740000-0000-0000-0000-000000000001', interval '1 day');
select tests_session('91740000-0000-0000-0001-000000000003', '91740000-0000-0000-0000-000000000001', interval '3 hours');
select tests_session('91740000-0000-0000-0002-000000000001', '91740000-0000-0000-0000-000000000002', interval '1 hour');
select tests_session('91740000-0000-0000-0009-000000000001', '91740000-0000-0000-0000-000000000009', interval '5 minutes');

-- ---- 1. the grants ---------------------------------------------------------
do $$
declare v_bad text;
begin
  select string_agg(f, ', ') into v_bad
    from unnest(array['session_check(uuid)', 'my_sessions()', 'end_my_session(uuid)',
                      'end_my_other_sessions(uuid)', 'admin_user_sessions(uuid)',
                      'admin_end_user_sessions(uuid)', 'sessions_of(uuid)',
                      'session_policy(boolean)', 'current_session_id()',
                      'sweep_ended_sessions()',
                      'session_state(timestamptz, timestamptz, timestamptz, boolean)']) f
   where has_function_privilege('anon', f, 'execute');
  if v_bad is not null then raise exception 'FAIL: anon can execute %', v_bad; end if;

  if has_function_privilege('authenticated', 'sessions_of(uuid)', 'execute') then
    raise exception 'FAIL: authenticated can call sessions_of() and list anyone''s sessions';
  end if;
  if has_function_privilege('authenticated', 'sweep_ended_sessions()', 'execute') then
    raise exception 'FAIL: authenticated can run the session sweep';
  end if;
  if not has_function_privilege('service_role', 'sweep_ended_sessions()', 'execute') then
    raise exception 'FAIL: the scheduled job (service role) cannot run the session sweep';
  end if;
  if not has_function_privilege('authenticated', 'my_sessions()', 'execute')
     or not has_function_privilege('authenticated', 'session_check(uuid)', 'execute') then
    raise exception 'FAIL: authenticated lost a session function the app calls';
  end if;

  if has_table_privilege('anon', 'session_activity', 'select') then
    raise exception 'FAIL: anon can read session_activity';
  end if;
  if has_table_privilege('authenticated', 'session_activity', 'insert')
     or has_table_privilege('authenticated', 'session_activity', 'update')
     or has_table_privilege('authenticated', 'session_activity', 'delete') then
    raise exception 'FAIL: authenticated can write session_activity directly';
  end if;
  raise notice 'PASS: a visitor can call no session function; activity is written only through session_check()';
end $$;

-- ---- 2. a visitor ------------------------------------------------------------
set role anon;
select tests_logout();
do $$
begin
  begin
    perform session_check('91740000-0000-0000-0001-000000000001');
    raise exception 'FAIL: a visitor called session_check()';
  exception when insufficient_privilege then null;
  end;
  begin
    perform * from my_sessions();
    raise exception 'FAIL: a visitor called my_sessions()';
  exception when insufficient_privilege then null;
  end;
  begin
    perform end_my_other_sessions('91740000-0000-0000-0001-000000000001');
    raise exception 'FAIL: a visitor called end_my_other_sessions()';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from session_activity;
    raise exception 'FAIL: a visitor read session_activity';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS: a visitor reaches no session and no activity';
end $$;
reset role;

-- The other user uses the app once, so they have an activity row that the
-- RLS check in section 3 could fail to hide.
set role authenticated;
select tests_login_on('91740000-0000-0000-0000-000000000002', '91740000-0000-0000-0002-000000000001');
select session_check('91740000-0000-0000-0002-000000000001');
do $$ begin
  if (select count(*) from session_activity where user_id = '91740000-0000-0000-0000-000000000002') <> 1 then
    raise exception 'FAIL: the other user cannot read their own activity row';
  end if; end $$;
reset role;

-- ---- 3. me, on my first device ----------------------------------------------
set role authenticated;
select tests_login_on('91740000-0000-0000-0000-000000000001', '91740000-0000-0000-0001-000000000001');
do $$
declare v_rows int; v_current uuid; v_n int;
begin
  if session_check('91740000-0000-0000-0001-000000000001') <> 'ok' then
    raise exception 'FAIL: my live session is not ok';
  end if;
  if not exists (select 1 from session_activity where session_id = '91740000-0000-0000-0001-000000000001') then
    raise exception 'FAIL: session_check() recorded no activity';
  end if;

  select count(*), max(id::text) filter (where is_current)::uuid into v_rows, v_current from my_sessions();
  if v_rows <> 3 or v_current is distinct from '91740000-0000-0000-0001-000000000001' then
    raise exception 'FAIL: my_sessions() gave % rows, current %', v_rows, v_current;
  end if;
  if (select count(*) from my_sessions() where is_current) <> 1 then
    raise exception 'FAIL: more than one session marked current';
  end if;
  if exists (select 1 from my_sessions() where id = '91740000-0000-0000-0002-000000000001') then
    raise exception 'FAIL: my_sessions() listed someone else''s session';
  end if;
  if (select ip from my_sessions() where is_current) <> '102.218.10.20' then
    raise exception 'FAIL: my_sessions() lost the address';
  end if;

  -- Someone else's session: missing to me, and untouched.
  if session_check('91740000-0000-0000-0002-000000000001') <> 'missing' then
    raise exception 'FAIL: session_check() answered for someone else''s session';
  end if;
  if end_my_session('91740000-0000-0000-0002-000000000001') then
    raise exception 'FAIL: end_my_session() ended someone else''s session';
  end if;

  -- One of mine.
  if not end_my_session('91740000-0000-0000-0001-000000000002') then
    raise exception 'FAIL: end_my_session() did not end my own session';
  end if;
  if end_my_session('91740000-0000-0000-0001-000000000002') then
    raise exception 'FAIL: end_my_session() said it ended a session twice';
  end if;

  -- The rest but this one.
  v_n := end_my_other_sessions('91740000-0000-0000-0001-000000000001');
  if v_n <> 1 then raise exception 'FAIL: end_my_other_sessions() ended %, expected 1', v_n; end if;
  if (select count(*) from my_sessions()) <> 1 then
    raise exception 'FAIL: end_my_other_sessions() did not keep exactly this session';
  end if;

  begin
    perform end_my_other_sessions(null);
    raise exception 'FAIL: end_my_other_sessions(null) did not refuse';
  exception when invalid_parameter_value then null;
  end;

  -- Activity: my rows only, never written directly.
  if (select count(*) from session_activity where user_id = '91740000-0000-0000-0000-000000000002') <> 0
     or exists (select 1 from session_activity where user_id <> '91740000-0000-0000-0000-000000000001') then
    raise exception 'FAIL: I can read someone else''s activity';
  end if;
  begin
    insert into session_activity (session_id, user_id) values (gen_random_uuid(), '91740000-0000-0000-0000-000000000001');
    raise exception 'FAIL: I inserted activity directly';
  exception when insufficient_privilege then null;
  end;
  begin
    update session_activity set last_seen_at = now() + interval '1 year';
    raise exception 'FAIL: I updated activity directly';
  exception when insufficient_privilege then null;
  end;

  -- Not an administrator.
  begin
    perform * from admin_user_sessions('91740000-0000-0000-0000-000000000002');
    raise exception 'FAIL: a user listed another account''s sessions';
  exception when insufficient_privilege then null;
  end;
  begin
    perform admin_end_user_sessions('91740000-0000-0000-0000-000000000002');
    raise exception 'FAIL: a user ended another account''s sessions';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS: a user sees and ends their own sessions, and nobody else''s';
end $$;
reset role;

do $$
begin
  if not exists (select 1 from auth.sessions where id = '91740000-0000-0000-0002-000000000001') then
    raise exception 'FAIL: the other user''s session did not survive';
  end if;
  if exists (select 1 from auth.sessions where id in ('91740000-0000-0000-0001-000000000002', '91740000-0000-0000-0001-000000000003'))
     or exists (select 1 from auth.refresh_tokens where session_id in ('91740000-0000-0000-0001-000000000002', '91740000-0000-0000-0001-000000000003')) then
    raise exception 'FAIL: an ended session, or its refresh token, is still there';
  end if;
  if exists (select 1 from session_activity where session_id in ('91740000-0000-0000-0001-000000000002', '91740000-0000-0000-0001-000000000003')) then
    raise exception 'FAIL: an ended session kept its activity row';
  end if;
  raise notice 'PASS: an ended session takes its refresh tokens with it; the other user''s session survived';
end $$;

-- ---- 4. activity is written at most once a minute -------------------------
set role authenticated;
select tests_login_on('91740000-0000-0000-0000-000000000001', '91740000-0000-0000-0001-000000000001');
select session_check('91740000-0000-0000-0001-000000000001');
reset role;
update session_activity set last_seen_at = now() - interval '30 seconds'
 where session_id = '91740000-0000-0000-0001-000000000001';
set role authenticated;
select session_check('91740000-0000-0000-0001-000000000001');
reset role;
do $$
begin
  if (select last_seen_at from session_activity where session_id = '91740000-0000-0000-0001-000000000001')
     <> now() - interval '30 seconds' then
    raise exception 'FAIL: activity was written again within the minute';
  end if;
end $$;
update session_activity set last_seen_at = now() - interval '61 seconds'
 where session_id = '91740000-0000-0000-0001-000000000001';
set role authenticated;
select session_check('91740000-0000-0000-0001-000000000001');
reset role;
do $$
begin
  if (select last_seen_at from session_activity where session_id = '91740000-0000-0000-0001-000000000001') <> now() then
    raise exception 'FAIL: activity older than a minute was not refreshed';
  end if;
  raise notice 'PASS: activity is written at most once a minute per session';
end $$;

-- The sweep inside session_check() drops activity of sessions that ended
-- elsewhere, and never that of the caller's other live sessions.
select tests_session('91740000-0000-0000-0001-000000000041', '91740000-0000-0000-0000-000000000001', interval '1 day');
select tests_session('91740000-0000-0000-0001-000000000042', '91740000-0000-0000-0000-000000000001', interval '1 day');
insert into session_activity (session_id, user_id, last_seen_at) values
  ('91740000-0000-0000-0001-000000000041', '91740000-0000-0000-0000-000000000001', now() - interval '2 hours'),
  ('91740000-0000-0000-0001-000000000042', '91740000-0000-0000-0000-000000000001', now() - interval '2 hours');
delete from auth.sessions where id = '91740000-0000-0000-0001-000000000042';
update session_activity set last_seen_at = now() - interval '61 seconds'
 where session_id = '91740000-0000-0000-0001-000000000001';
set role authenticated;
select tests_login_on('91740000-0000-0000-0000-000000000001', '91740000-0000-0000-0001-000000000001');
select session_check('91740000-0000-0000-0001-000000000001');
reset role;
do $$
begin
  if (select last_seen_at from session_activity where session_id = '91740000-0000-0000-0001-000000000041')
     is distinct from now() - interval '2 hours' then
    raise exception 'FAIL: session_check() touched the activity of my other live session';
  end if;
  if exists (select 1 from session_activity where session_id = '91740000-0000-0000-0001-000000000042') then
    raise exception 'FAIL: session_check() kept the activity of a session that ended elsewhere';
  end if;
  raise notice 'PASS: the activity sweep drops ended sessions and keeps live ones';
end $$;
delete from auth.sessions where id = '91740000-0000-0000-0001-000000000041';
delete from session_activity where session_id = '91740000-0000-0000-0001-000000000041';

-- ---- 5. the limits ---------------------------------------------------------
-- A regular account: 14 days idle, 30 days in all.
select tests_session('91740000-0000-0000-0001-000000000011', '91740000-0000-0000-0000-000000000001', interval '20 days');
select tests_session('91740000-0000-0000-0001-000000000012', '91740000-0000-0000-0000-000000000001', interval '20 days');
select tests_session('91740000-0000-0000-0001-000000000013', '91740000-0000-0000-0000-000000000001', interval '31 days');
select tests_session('91740000-0000-0000-0001-000000000014', '91740000-0000-0000-0000-000000000001', interval '1 hour');
update auth.sessions set not_after = now() - interval '1 second' where id = '91740000-0000-0000-0001-000000000014';
insert into session_activity (session_id, user_id, last_seen_at) values
  ('91740000-0000-0000-0001-000000000011', '91740000-0000-0000-0000-000000000001', now() - interval '15 days'),
  ('91740000-0000-0000-0001-000000000012', '91740000-0000-0000-0000-000000000001', now() - interval '13 days'),
  ('91740000-0000-0000-0001-000000000013', '91740000-0000-0000-0000-000000000001', now() - interval '1 minute');
-- An administrator: 30 minutes idle, 12 hours in all.
select tests_session('91740000-0000-0000-0009-000000000011', '91740000-0000-0000-0000-000000000009', interval '1 hour');
select tests_session('91740000-0000-0000-0009-000000000012', '91740000-0000-0000-0000-000000000009', interval '11 hours');
select tests_session('91740000-0000-0000-0009-000000000013', '91740000-0000-0000-0000-000000000009', interval '13 hours');
insert into session_activity (session_id, user_id, last_seen_at) values
  ('91740000-0000-0000-0009-000000000011', '91740000-0000-0000-0000-000000000009', now() - interval '31 minutes'),
  ('91740000-0000-0000-0009-000000000012', '91740000-0000-0000-0000-000000000009', now() - interval '29 minutes'),
  ('91740000-0000-0000-0009-000000000013', '91740000-0000-0000-0000-000000000009', now() - interval '1 minute');

set role authenticated;
select tests_login_on('91740000-0000-0000-0000-000000000001', '91740000-0000-0000-0001-000000000001');
do $$
begin
  -- my_sessions() already leaves out the ones past their limits.
  if exists (select 1 from my_sessions() where id in ('91740000-0000-0000-0001-000000000011',
                                                      '91740000-0000-0000-0001-000000000013',
                                                      '91740000-0000-0000-0001-000000000014')) then
    raise exception 'FAIL: my_sessions() lists a session past its limits';
  end if;
  if not exists (select 1 from my_sessions() where id = '91740000-0000-0000-0001-000000000012') then
    raise exception 'FAIL: my_sessions() left out a session inside its limits';
  end if;
end $$;
select tests_login_on('91740000-0000-0000-0000-000000000001', '91740000-0000-0000-0001-000000000011');
do $$ begin
  if session_check('91740000-0000-0000-0001-000000000011') <> 'idle' then
    raise exception 'FAIL: a user session idle for 15 days was not idle';
  end if; end $$;
select tests_login_on('91740000-0000-0000-0000-000000000001', '91740000-0000-0000-0001-000000000012');
do $$ begin
  if session_check('91740000-0000-0000-0001-000000000012') <> 'ok' then
    raise exception 'FAIL: a user session idle for 13 days was cut';
  end if; end $$;
select tests_login_on('91740000-0000-0000-0000-000000000001', '91740000-0000-0000-0001-000000000013');
do $$ begin
  if session_check('91740000-0000-0000-0001-000000000013') <> 'expired' then
    raise exception 'FAIL: a user session 31 days old, active a minute ago, was not expired';
  end if; end $$;
select tests_login_on('91740000-0000-0000-0000-000000000001', '91740000-0000-0000-0001-000000000014');
do $$ begin
  if session_check('91740000-0000-0000-0001-000000000014') <> 'expired' then
    raise exception 'FAIL: a session past Supabase''s not_after was not expired';
  end if; end $$;
select tests_login_on('91740000-0000-0000-0000-000000000009', '91740000-0000-0000-0009-000000000011');
do $$ begin
  if session_check('91740000-0000-0000-0009-000000000011') <> 'idle' then
    raise exception 'FAIL: an admin session idle for 31 minutes was not idle';
  end if; end $$;
select tests_login_on('91740000-0000-0000-0000-000000000009', '91740000-0000-0000-0009-000000000012');
do $$ begin
  if session_check('91740000-0000-0000-0009-000000000012') <> 'ok' then
    raise exception 'FAIL: an admin session 11 hours old, idle 29 minutes, was cut';
  end if; end $$;
select tests_login_on('91740000-0000-0000-0000-000000000009', '91740000-0000-0000-0009-000000000013');
do $$ begin
  if session_check('91740000-0000-0000-0009-000000000013') <> 'expired' then
    raise exception 'FAIL: an admin session 13 hours old was not expired';
  end if; end $$;
reset role;

do $$
begin
  if exists (select 1 from auth.sessions where id in ('91740000-0000-0000-0001-000000000011', '91740000-0000-0000-0001-000000000013',
                                                      '91740000-0000-0000-0001-000000000014', '91740000-0000-0000-0009-000000000011',
                                                      '91740000-0000-0000-0009-000000000013'))
     or exists (select 1 from auth.refresh_tokens where session_id in ('91740000-0000-0000-0001-000000000011', '91740000-0000-0000-0009-000000000013')) then
    raise exception 'FAIL: a session past its limits, or its refresh token, was not deleted';
  end if;
  if not exists (select 1 from auth.sessions where id = '91740000-0000-0000-0001-000000000012')
     or not exists (select 1 from auth.sessions where id = '91740000-0000-0000-0009-000000000012') then
    raise exception 'FAIL: a session inside its limits was deleted';
  end if;
  raise notice 'PASS: limits hold: 14 d idle / 30 d for a user, 30 min / 12 h for an admin, and not_after; past them the session is deleted';
end $$;

-- ---- 5b. the scheduled sweep -----------------------------------------------
-- Sessions the app never sees (used only against Supabase's API): the
-- sweep judges them by the same rule and ends those past their limits.
select tests_session('91740000-0000-0000-0001-000000000051', '91740000-0000-0000-0000-000000000001', interval '20 days');  -- no activity: idle since sign-in
select tests_session('91740000-0000-0000-0001-000000000052', '91740000-0000-0000-0000-000000000001', interval '20 days');  -- active 2 days ago
select tests_session('91740000-0000-0000-0001-000000000053', '91740000-0000-0000-0000-000000000001', interval '31 days');  -- active, too old
select tests_session('91740000-0000-0000-0009-000000000051', '91740000-0000-0000-0000-000000000009', interval '2 hours'); -- admin, no activity
select tests_session('91740000-0000-0000-0009-000000000052', '91740000-0000-0000-0000-000000000009', interval '2 hours'); -- admin, active 10 min ago
insert into session_activity (session_id, user_id, last_seen_at) values
  ('91740000-0000-0000-0001-000000000052', '91740000-0000-0000-0000-000000000001', now() - interval '2 days'),
  ('91740000-0000-0000-0001-000000000053', '91740000-0000-0000-0000-000000000001', now() - interval '1 hour'),
  ('91740000-0000-0000-0009-000000000052', '91740000-0000-0000-0000-000000000009', now() - interval '10 minutes'),
  -- an orphan: its session ended elsewhere
  ('91740000-0000-0000-0001-000000000059', '91740000-0000-0000-0000-000000000001', now() - interval '1 hour');

set role authenticated;
select tests_login_on('91740000-0000-0000-0000-000000000009', '91740000-0000-0000-0009-000000000052');
do $$ begin
  begin
    perform sweep_ended_sessions();
    raise exception 'FAIL: a signed-in user (an administrator, even) ran the sweep';
  exception when insufficient_privilege then null;
  end; end $$;
reset role;

set role service_role;
select tests_logout();
do $$
declare v_n int;
begin
  v_n := sweep_ended_sessions();
  if v_n <> 3 then raise exception 'FAIL: the sweep ended % sessions, expected 3', v_n; end if;
end $$;
reset role;
do $$
begin
  if exists (select 1 from auth.sessions where id in ('91740000-0000-0000-0001-000000000051',
                                                      '91740000-0000-0000-0001-000000000053',
                                                      '91740000-0000-0000-0009-000000000051'))
     or exists (select 1 from auth.refresh_tokens where session_id = '91740000-0000-0000-0009-000000000051') then
    raise exception 'FAIL: the sweep left a session past its limits, or its refresh token';
  end if;
  if not exists (select 1 from auth.sessions where id = '91740000-0000-0000-0001-000000000052')
     or not exists (select 1 from auth.sessions where id = '91740000-0000-0000-0009-000000000052')
     or not exists (select 1 from auth.sessions where id = '91740000-0000-0000-0009-000000000001') then
    raise exception 'FAIL: the sweep ended a session inside its limits';
  end if;
  if exists (select 1 from session_activity where session_id in ('91740000-0000-0000-0001-000000000059',
                                                                 '91740000-0000-0000-0001-000000000053')) then
    raise exception 'FAIL: the sweep kept activity of an ended session';
  end if;
  raise notice 'PASS: the sweep ends sessions past their limits the app never saw, and only the service role runs it';
end $$;
delete from auth.sessions where id in ('91740000-0000-0000-0001-000000000052', '91740000-0000-0000-0009-000000000052');
delete from session_activity where session_id in ('91740000-0000-0000-0001-000000000052', '91740000-0000-0000-0009-000000000052');

-- ---- 6. an administrator ----------------------------------------------------
set role authenticated;
select tests_login_on('91740000-0000-0000-0000-000000000009', '91740000-0000-0000-0009-000000000001');
do $$
declare v_n int;
begin
  if (select count(*) from admin_user_sessions('91740000-0000-0000-0000-000000000002')) <> 1
     or exists (select 1 from admin_user_sessions('91740000-0000-0000-0000-000000000002') where is_current) then
    raise exception 'FAIL: admin_user_sessions() did not list the other user''s one session, not current';
  end if;
  if not exists (select 1 from admin_user_sessions('91740000-0000-0000-0000-000000000009')
                  where id = '91740000-0000-0000-0009-000000000001' and is_current) then
    raise exception 'FAIL: admin_user_sessions() of themselves did not mark their own session current';
  end if;
  if (select count(*) from audit_log
       where target_type = 'profile' and target_id = '91740000-0000-0000-0000-000000000002'
         and actor_id = '91740000-0000-0000-0000-000000000009' and note = 'sessions_viewed') < 1 then
    raise exception 'FAIL: looking at someone''s sessions was not recorded in audit_log';
  end if;
  if exists (select 1 from audit_log
              where target_id = '91740000-0000-0000-0000-000000000009' and note = 'sessions_viewed') then
    raise exception 'FAIL: an administrator''s own list was recorded as viewing someone''s sessions';
  end if;
  v_n := admin_end_user_sessions('91740000-0000-0000-0000-000000000002');
  if v_n <> 1 then raise exception 'FAIL: admin_end_user_sessions() ended %, expected 1', v_n; end if;
  if exists (select 1 from admin_user_sessions('91740000-0000-0000-0000-000000000002')) then
    raise exception 'FAIL: the other user still has a session';
  end if;
  if not exists (select 1 from audit_log
                  where target_type = 'profile' and target_id = '91740000-0000-0000-0000-000000000002'
                    and actor_id = '91740000-0000-0000-0000-000000000009' and note = 'sessions_ended'
                    and before = '{"sessions": 1}'::jsonb) then
    raise exception 'FAIL: ending someone''s sessions was not recorded in audit_log';
  end if;
  raise notice 'PASS: an administrator lists and ends anyone''s sessions, and it is recorded';
end $$;
reset role;

-- ---- 7. sensitive changes end every session ---------------------------------
select tests_session('91740000-0000-0000-0004-000000000001', '91740000-0000-0000-0000-000000000004', interval '1 hour');
select tests_session('91740000-0000-0000-0004-000000000002', '91740000-0000-0000-0000-000000000004', interval '2 hours');
select tests_session('91740000-0000-0000-0002-000000000011', '91740000-0000-0000-0000-000000000002', interval '1 hour');
select tests_session('91740000-0000-0000-0003-000000000001', '91740000-0000-0000-0000-000000000003', interval '1 hour');
select tests_session('91740000-0000-0000-0001-000000000021', '91740000-0000-0000-0000-000000000001', interval '1 hour');
select tests_provider('91740000-0000-0000-0000-000000000003', 'service', 'g40b');

-- A client registers a business and becomes a supplier themselves.
set role authenticated;
select tests_login_on('91740000-0000-0000-0000-000000000003', '91740000-0000-0000-0003-000000000001');
update profiles set role = 'provider' where id = '91740000-0000-0000-0000-000000000003';
-- A change that is not sensitive.
select tests_login_on('91740000-0000-0000-0000-000000000001', '91740000-0000-0000-0001-000000000001');
update profiles set full_name = 'Eu Mesmo' where id = '91740000-0000-0000-0000-000000000001';
-- An administrator suspends one account and changes another's role.
select tests_login_on('91740000-0000-0000-0000-000000000009', '91740000-0000-0000-0009-000000000001');
update profiles set status = 'suspended' where id = '91740000-0000-0000-0000-000000000004';
update profiles set role = 'provider' where id = '91740000-0000-0000-0000-000000000002';
reset role;

do $$
begin
  if (select role from profiles where id = '91740000-0000-0000-0000-000000000003') <> 'provider' then
    raise exception 'FAIL: fixture: the self-service promotion did not happen';
  end if;
  if not exists (select 1 from auth.sessions where id = '91740000-0000-0000-0003-000000000001') then
    raise exception 'FAIL: registering a business signed the new supplier out';
  end if;
  if not exists (select 1 from auth.sessions where id = '91740000-0000-0000-0001-000000000021') then
    raise exception 'FAIL: changing a name ended a session';
  end if;
  if exists (select 1 from auth.sessions where user_id = '91740000-0000-0000-0000-000000000004')
     or exists (select 1 from auth.refresh_tokens where session_id in ('91740000-0000-0000-0004-000000000001', '91740000-0000-0000-0004-000000000002')) then
    raise exception 'FAIL: a suspended account kept a session';
  end if;
  if exists (select 1 from auth.sessions where user_id = '91740000-0000-0000-0000-000000000002') then
    raise exception 'FAIL: an account whose role an administrator changed kept a session';
  end if;
  raise notice 'PASS: a role change or a suspension ends every session; registering a business and editing a name do not';
end $$;

-- Deletion.
select tests_session('91740000-0000-0000-0001-000000000031', '91740000-0000-0000-0000-000000000001', interval '1 hour');
set role authenticated;
select tests_login_on('91740000-0000-0000-0000-000000000009', '91740000-0000-0000-0009-000000000001');
update profiles set status = 'deleted' where id = '91740000-0000-0000-0000-000000000001';
reset role;
do $$
begin
  if exists (select 1 from auth.sessions where user_id = '91740000-0000-0000-0000-000000000001') then
    raise exception 'FAIL: a deleted account kept a session';
  end if;
  if exists (select 1 from session_activity where user_id = '91740000-0000-0000-0000-000000000001') then
    raise exception 'FAIL: a deleted account kept activity rows';
  end if;
  raise notice 'PASS: deleting an account ends its sessions and drops its activity';
end $$;

-- ---- 8. a suspension stays in force -----------------------------------------
-- User 4 was suspended in section 7. They sign in again (GoTrue would let
-- them) and try to lift it themselves.
select tests_session('91740000-0000-0000-0004-000000000011', '91740000-0000-0000-0000-000000000004', interval '1 minute');
set role authenticated;
select tests_login_on('91740000-0000-0000-0000-000000000004', '91740000-0000-0000-0004-000000000011');
do $$
begin
  begin
    update profiles set status = 'active' where id = '91740000-0000-0000-0000-000000000004';
    raise exception 'FAIL: a suspended user lifted their own suspension';
  exception when insufficient_privilege then null;
  end;
  begin
    update profiles set email_verified = not email_verified where id = '91740000-0000-0000-0000-000000000004';
    raise exception 'FAIL: a user changed their own email verification';
  exception when insufficient_privilege then null;
  end;
  begin
    update profiles set phone_verified = not phone_verified where id = '91740000-0000-0000-0000-000000000004';
    raise exception 'FAIL: a user changed their own phone verification';
  exception when insufficient_privilege then null;
  end;
  begin
    update profiles set deleted_at = now() where id = '91740000-0000-0000-0000-000000000004';
    raise exception 'FAIL: a user set their own deleted_at';
  exception when insufficient_privilege then null;
  end;
  -- What a person may edit, they still can.
  update profiles set full_name = 'Ainda Eu' where id = '91740000-0000-0000-0000-000000000004';
  if not found then raise exception 'FAIL: a user can no longer edit their own name'; end if;
end $$;
reset role;

-- A second administrator, suspended by the first, loses the powers; the
-- first may also lift a suspension. Suspending an administrator needs a
-- session that has passed a second factor since 0060.
select tests_session('91740000-0000-0000-0008-000000000001', '91740000-0000-0000-0000-000000000008', interval '1 minute');
set role authenticated;
select tests_login_on('91740000-0000-0000-0000-000000000009', '91740000-0000-0000-0009-000000000001', 'aal2');
update profiles set status = 'suspended' where id = '91740000-0000-0000-0000-000000000008';
update profiles set status = 'active' where id = '91740000-0000-0000-0000-000000000004';
reset role;
select tests_session('91740000-0000-0000-0008-000000000002', '91740000-0000-0000-0000-000000000008', interval '1 minute');
set role authenticated;
select tests_login_on('91740000-0000-0000-0000-000000000008', '91740000-0000-0000-0008-000000000002');
do $$
begin
  if is_admin() then
    raise exception 'FAIL: a suspended administrator is still is_admin()';
  end if;
  begin
    perform * from admin_user_sessions('91740000-0000-0000-0000-000000000003');
    raise exception 'FAIL: a suspended administrator listed someone''s sessions';
  exception when insufficient_privilege then null;
  end;
  begin
    update profiles set status = 'active' where id = '91740000-0000-0000-0000-000000000008';
    raise exception 'FAIL: a suspended administrator lifted their own suspension';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;
do $$
begin
  if (select status from profiles where id = '91740000-0000-0000-0000-000000000004') <> 'active' then
    raise exception 'FAIL: an administrator could not lift a suspension';
  end if;
  if exists (select 1 from auth.sessions where id = '91740000-0000-0000-0008-000000000001') then
    raise exception 'FAIL: suspending an administrator left them a session';
  end if;
  raise notice 'PASS: only an administrator changes status or verification; a suspended administrator has no powers';
end $$;

rollback;
