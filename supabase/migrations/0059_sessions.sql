-- =====================================================================
-- 0059 — sessions: see and end your devices, time limits, sign-out on
--        sensitive changes (slice 40b)
--
-- Supabase Auth keeps one row per signed-in device in auth.sessions, and
-- deleting that row kills its refresh tokens (refresh_tokens.session_id
-- cascades). Until now the app never looked at it: an access token was
-- trusted for its whole hour, and a session lived as long as its refresh
-- token kept being used. This migration lets the app
--
--   1. confirm, on every signed-in request, that the token's session still
--      exists and is inside its time limits (session_check), and end it
--      when it is not;
--   2. record app-side activity, because the idle limit cannot use
--      auth.sessions.refreshed_at: the app refreshes a token BEFORE it
--      checks the session (proxy.ts), so a refresh would always look like
--      fresh activity (session_activity);
--   3. let a person list and end their own sessions, and nobody else's
--      (my_sessions, end_my_session, end_my_other_sessions);
--   4. let an administrator list and end anyone's, recorded in audit_log
--      (admin_user_sessions, admin_end_user_sessions; the screen is slice
--      40c);
--   5. end every session of an account whose role changes, or which is
--      suspended or deleted (profiles_end_sessions).
--
-- Limits (owner's decision, slice 40b): a regular account is signed out
-- after 14 days without activity and 30 days after signing in; an
-- administrator after 30 minutes and 12 hours. session_policy() is where
-- the database keeps those numbers; lib/session-policy.ts keeps the same
-- ones for the screens, and tests/integration/sessions.test.ts fails if
-- they disagree.
--
-- Additive: no table or function the running build uses changes. Apply it
-- BEFORE the slice-40b build deploys, which calls these functions.
--
-- auth.sessions belongs to Supabase Auth; nothing here creates or alters
-- it. The functions below are SECURITY DEFINER and owned by postgres,
-- which reads and deletes it on live.
-- =====================================================================

-- ---- 1. the limits ----------------------------------------------------------
create or replace function session_policy(p_is_admin boolean)
returns table (idle_seconds integer, absolute_seconds integer, touch_every_seconds integer)
language sql immutable set search_path = public as $$
  select case when p_is_admin then 30 * 60        else 14 * 24 * 60 * 60 end,
         case when p_is_admin then 12 * 60 * 60   else 30 * 24 * 60 * 60 end,
         60;
$$;

comment on function session_policy(boolean) is
  'Session limits in seconds: idle, absolute, and how often activity is written. '
  'Mirrored by lib/session-policy.ts; tests/integration/sessions.test.ts checks they agree.';

revoke all on function session_policy(boolean) from public, anon;
grant execute on function session_policy(boolean) to authenticated, service_role;

-- The session the caller's access token belongs to. Supabase puts it in
-- the JWT as session_id; lib/db.ts asRole() forwards it in the claims.
create or replace function current_session_id()
returns uuid language sql stable set search_path = public as $$
  select nullif(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'session_id', '')::uuid;
$$;

revoke all on function current_session_id() from public, anon;
grant execute on function current_session_id() to authenticated, service_role;

-- ---- 2. activity ------------------------------------------------------------
-- One row per session, written at most once a minute by session_check().
-- No foreign key to auth.sessions: that table is Supabase's, and a
-- reference from here would need a privilege on it that is not ours to
-- rely on. Rows of sessions that ended elsewhere (Supabase's own logout)
-- are swept by session_check() and by the functions that end sessions.
create table session_activity (
  session_id   uuid primary key,
  user_id      uuid not null references profiles (id) on delete cascade,
  last_seen_at timestamptz not null default now()
);

create index session_activity_user_idx on session_activity (user_id);

comment on table session_activity is
  'When each auth session was last used in the app, for the idle limit (0059). '
  'Written only by session_check(); the owner may read their own rows.';

alter table session_activity enable row level security;

create policy session_activity_owner_read on session_activity
  for select using (user_id = (select auth.uid()));

revoke all on session_activity from anon;
revoke insert, update, delete, truncate on session_activity from authenticated;

-- Sessions that exist today have no activity yet. Without this, every one
-- older than the idle limit would end the moment the new build checks it,
-- however recently it was used. Until now a token refresh was the only
-- sign of use, so that is what each session starts from.
insert into session_activity (session_id, user_id, last_seen_at)
select s.id, s.user_id,
       greatest(s.created_at, s.updated_at, s.refreshed_at at time zone 'UTC')
  from auth.sessions s
  join profiles p on p.id = s.user_id
 where s.created_at is not null
on conflict (session_id) do nothing;

-- ---- 3. is this session still good? -----------------------------------------
-- Called once per signed-in request (lib/auth.ts currentUser, memoised per
-- request). Answers 'ok', or why not:
--   'missing'  no such session for the caller: ended, signed out, or not theirs;
--   'expired'  past Supabase's own not_after, or the absolute limit;
--   'idle'     no activity for longer than the idle limit.
-- An expired or idle session is deleted here, which also kills its refresh
-- tokens, so the next refresh fails too. Someone else's session is never
-- touched: it is simply 'missing' to the caller.
create or replace function session_check(p_session_id uuid)
returns text
language plpgsql volatile security definer set search_path = public as $$
declare
  v_uid     uuid := auth.uid();
  v_created timestamptz;
  v_not_after timestamptz;
  v_seen    timestamptz;
  v_pol     record;
  v_verdict text;
begin
  if v_uid is null or p_session_id is null then
    return 'missing';
  end if;

  select s.created_at, s.not_after into v_created, v_not_after
    from auth.sessions s
   where s.id = p_session_id and s.user_id = v_uid;
  if not found then
    delete from session_activity where session_id = p_session_id and user_id = v_uid;
    return 'missing';
  end if;

  select a.last_seen_at into v_seen from session_activity a where a.session_id = p_session_id;
  select * into v_pol
    from session_policy(coalesce((select role = 'admin' from profiles where id = v_uid), false));

  v_verdict := case
    -- Supabase always sets created_at; without it no limit can be judged,
    -- so fail closed.
    when v_created is null then 'expired'
    when v_not_after is not null and now() >= v_not_after then 'expired'
    when now() - v_created > make_interval(secs => v_pol.absolute_seconds) then 'expired'
    when now() - greatest(v_created, v_seen) > make_interval(secs => v_pol.idle_seconds) then 'idle'
    else 'ok'
  end;

  if v_verdict <> 'ok' then
    delete from auth.sessions where id = p_session_id and user_id = v_uid;
    delete from session_activity where session_id = p_session_id;
    return v_verdict;
  end if;

  -- At most one write per session per touch_every_seconds: a page with
  -- many requests must not turn every one into a row update.
  if v_seen is null or now() - v_seen >= make_interval(secs => v_pol.touch_every_seconds) then
    -- An auth user without a profile yet (0015 creates it) has nothing to
    -- record against; the check itself still answers.
    insert into session_activity (session_id, user_id, last_seen_at)
    select p_session_id, v_uid, now()
     where exists (select 1 from profiles where id = v_uid)
    on conflict (session_id) do update set last_seen_at = excluded.last_seen_at
      where session_activity.last_seen_at < excluded.last_seen_at
                                            - make_interval(secs => v_pol.touch_every_seconds);
    -- Sweep this person's rows for sessions Supabase ended on its own.
    delete from session_activity a
     where a.user_id = v_uid
       and not exists (select 1 from auth.sessions s where s.id = a.session_id);
  end if;
  return 'ok';
end $$;

comment on function session_check(uuid) is
  'Whether the caller''s session is alive and inside its limits: ok, missing, expired or idle. '
  'Ends it when not, and records activity at most once a minute (0059).';

revoke all on function session_check(uuid) from public, anon;
grant execute on function session_check(uuid) to authenticated, service_role;

-- ---- 4. listing sessions ----------------------------------------------------
-- The live sessions of one account, newest activity first. Sessions past
-- their limits are left out: they end the next time they are used.
-- Internal: callable by no end-user role; my_sessions() and
-- admin_user_sessions() decide whose rows a caller may see.
create or replace function sessions_of(p_user uuid)
returns table (id uuid, created_at timestamptz, last_active_at timestamptz,
               user_agent text, ip text, aal text, is_current boolean)
language sql stable security definer set search_path = public as $$
  with pol as (
    select * from session_policy(coalesce((select role = 'admin' from profiles where id = p_user), false))
  ), s as (
    select s.id, s.created_at, s.not_after, s.user_agent, host(s.ip) as ip, s.aal::text as aal,
           greatest(s.created_at, a.last_seen_at) as last_active_at
      from auth.sessions s
      left join session_activity a on a.session_id = s.id
     where s.user_id = p_user and s.created_at is not null
  )
  select s.id, s.created_at, s.last_active_at, s.user_agent, s.ip, s.aal,
         coalesce(s.id = current_session_id(), false)
    from s, pol
   where (s.not_after is null or now() < s.not_after)
     and now() - s.created_at <= make_interval(secs => pol.absolute_seconds)
     and now() - s.last_active_at <= make_interval(secs => pol.idle_seconds)
   order by s.last_active_at desc, s.id desc
   -- Bounded: thirty days of sign-ins cannot make an unbounded page.
   limit 100;
$$;

revoke all on function sessions_of(uuid) from public, anon, authenticated;
grant execute on function sessions_of(uuid) to service_role;

create or replace function my_sessions()
returns table (id uuid, created_at timestamptz, last_active_at timestamptz,
               user_agent text, ip text, aal text, is_current boolean)
language sql stable security definer set search_path = public as $$
  select * from sessions_of(auth.uid()) where auth.uid() is not null;
$$;

comment on function my_sessions() is
  'The caller''s own live sessions, with device, address and activity; is_current marks '
  'the one their token belongs to (0059).';

revoke all on function my_sessions() from public, anon;
grant execute on function my_sessions() to authenticated, service_role;

-- ---- 5. ending your own -----------------------------------------------------
create or replace function end_my_session(p_session_id uuid)
returns boolean
language plpgsql volatile security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_n   integer;
begin
  if v_uid is null then
    return false;
  end if;
  delete from auth.sessions where id = p_session_id and user_id = v_uid;
  get diagnostics v_n = row_count;
  delete from session_activity where session_id = p_session_id and user_id = v_uid;
  return v_n > 0;
end $$;

comment on function end_my_session(uuid) is
  'Ends one of the caller''s own sessions; false when it is not theirs or already over (0059).';

revoke all on function end_my_session(uuid) from public, anon;
grant execute on function end_my_session(uuid) to authenticated, service_role;

-- Every session of the caller but p_current: "end all other sessions", and
-- what a password change does. Returns how many ended.
create or replace function end_my_other_sessions(p_current uuid)
returns integer
language plpgsql volatile security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_n   integer;
begin
  if v_uid is null then
    return 0;
  end if;
  -- Without a current session "others" would be all of them; ending this
  -- device too must be asked for explicitly.
  if p_current is null then
    raise exception 'end_my_other_sessions needs the current session id'
      using errcode = 'invalid_parameter_value';
  end if;
  delete from auth.sessions where user_id = v_uid and id <> p_current;
  get diagnostics v_n = row_count;
  delete from session_activity where user_id = v_uid and session_id <> p_current;
  return v_n;
end $$;

comment on function end_my_other_sessions(uuid) is
  'Ends every session of the caller except p_current; returns how many (0059).';

revoke all on function end_my_other_sessions(uuid) from public, anon;
grant execute on function end_my_other_sessions(uuid) to authenticated, service_role;

-- ---- 6. administrators ------------------------------------------------------
create or replace function admin_user_sessions(p_user uuid)
returns table (id uuid, created_at timestamptz, last_active_at timestamptz,
               user_agent text, ip text, aal text, is_current boolean)
language plpgsql stable security definer set search_path = public as $$
begin
  if not is_admin() then
    raise exception 'only an administrator may list another account''s sessions'
      using errcode = 'insufficient_privilege';
  end if;
  return query select * from sessions_of(p_user);
end $$;

comment on function admin_user_sessions(uuid) is
  'Any account''s live sessions, to administrators; raises 42501 for anyone else (0059).';

revoke all on function admin_user_sessions(uuid) from public, anon;
grant execute on function admin_user_sessions(uuid) to authenticated, service_role;

create or replace function admin_end_user_sessions(p_user uuid)
returns integer
language plpgsql volatile security definer set search_path = public as $$
declare
  v_n integer;
begin
  if not is_admin() then
    raise exception 'only an administrator may end another account''s sessions'
      using errcode = 'insufficient_privilege';
  end if;
  delete from auth.sessions where user_id = p_user;
  get diagnostics v_n = row_count;
  delete from session_activity where user_id = p_user;

  -- Recorded even when there was nothing to end: the decision is what a
  -- dispute asks about.
  insert into audit_log (actor_id, target_type, target_id, before, after, note)
  values (auth.uid(), 'profile', p_user,
          jsonb_build_object('sessions', v_n), jsonb_build_object('sessions', 0),
          'sessions_ended');
  return v_n;
end $$;

comment on function admin_end_user_sessions(uuid) is
  'Ends every session of an account, to administrators; writes audit_log; returns how many (0059).';

revoke all on function admin_end_user_sessions(uuid) from public, anon;
grant execute on function admin_end_user_sessions(uuid) to authenticated, service_role;

-- ---- 7. sensitive changes end every session ---------------------------------
-- A role change, or a suspension or deletion, takes effect on the next
-- request rather than at the next refresh: every session of the account
-- ends. One exception: a client who registers a business becomes a
-- 'provider' themselves (0017's guard, lib/onboarding.ts). That grants no
-- access (RLS keys off owns_provider) and happens mid-onboarding, where
-- signing them out would lose the form they are on.
create or replace function profiles_end_sessions()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if (new.status is distinct from old.status and new.status in ('suspended', 'deleted'))
     or (new.role is distinct from old.role
         and not (old.role = 'client' and new.role = 'provider' and auth.uid() is not distinct from new.id))
  then
    delete from auth.sessions where user_id = new.id;
    delete from session_activity where user_id = new.id;
  end if;
  return null;
end $$;

revoke all on function profiles_end_sessions() from public, anon, authenticated;

create trigger profiles_end_sessions
  after update of role, status on profiles
  for each row execute function profiles_end_sessions();
