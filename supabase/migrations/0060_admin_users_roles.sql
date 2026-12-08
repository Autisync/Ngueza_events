-- =====================================================================
-- 0060 — administrators see every account, and assign and remove the
--        administrator role with guards (slice 40c)
--
-- Until now an administrator could find a person only through the support
-- console's search, and the only way to make someone an administrator was
-- scripts/bootstrap-admin.sh or a hand-written UPDATE. This migration
--
--   1. lists every account for administrators, with when each last signed
--      in, which lives in Supabase's auth.users (admin_users), searchable
--      and filtered, keyset-paginated on (created_at desc, id desc);
--   2. gives one account's facts on one call: profile, last sign-in, the
--      suppliers it owns (a column no signed-in role reads since 0058),
--      and how many bookings and reviews it has (admin_user);
--   3. changes a role to or from 'admin' through one function and nowhere
--      else (admin_set_role), which refuses:
--        - a caller who is not an administrator, or whose session has not
--          passed a second factor (aal2, from the token's claims);
--        - a change of the caller's own role;
--        - anything but client|provider -> admin, admin -> client, and
--          admin -> provider for someone who owns a supplier;
--        - making a suspended or deleted account an administrator;
--        - leaving no active administrator, under a lock, so two
--          administrators demoting each other at the same moment cannot
--          both succeed;
--      The change is recorded in audit_log by profiles_audit (0018), with
--      the caller as actor, and ends every session of the account
--      (profiles_end_sessions, 0059);
--   4. refuses a role change to or from 'admin' made any other way by a
--      signed-in user (profiles_guard_admin_role), so the guards above
--      cannot be stepped around with a direct UPDATE under
--      profiles_admin_all. A server path (the service role) and the
--      migration owner are not end users: for them nothing changes, and
--      0017's profiles_guard_role still holds them as before.
--
-- Additive for the running build: nothing it calls changes. The one
-- tightening (4) refuses only what no screen does: the app has never
-- changed a role to or from 'admin'. Apply it after 0059 and before the
-- slice-40c build deploys, which calls these functions.
--
-- auth.users belongs to Supabase Auth; nothing here creates or alters it.
-- The functions below are SECURITY DEFINER and owned by postgres, which
-- reads it on live.
-- =====================================================================

-- ---- 0. pre-flight --------------------------------------------------------
do $$
begin
  if not has_column_privilege(current_user, 'auth.users', 'last_sign_in_at', 'SELECT') then
    raise exception '0060 needs SELECT on auth.users.last_sign_in_at for %, which owns its functions', current_user
      using errcode = 'insufficient_privilege';
  end if;
end $$;

-- ---- 1. indexes for the list ------------------------------------------------
-- The keyset the list pages on, and substring search on email and name.
-- At 100k+ accounts '%ana%' must not scan the table.
create index if not exists profiles_created_keyset_idx on profiles (created_at desc, id desc);
create index if not exists profiles_email_trgm on profiles using gin (lower(email::text) gin_trgm_ops);
create index if not exists profiles_name_trgm  on profiles using gin (lower(full_name) gin_trgm_ops);

-- ---- 2. the list ------------------------------------------------------------
-- Every account, newest first, to administrators; raises 42501 for anyone
-- else. p_q matches email or name (substring, case-insensitive), or, when
-- it looks like a phone number, the digits of the phone; under two
-- characters it is ignored. The next page starts after (p_after_created,
-- p_after_id), the last row of this one: keyset, never OFFSET.
create or replace function admin_users(
  p_q             text        default null,
  p_role          text        default null,
  p_status        text        default null,
  p_after_created timestamptz default null,
  p_after_id      uuid        default null,
  p_limit         integer     default 50
) returns table (id uuid, email text, full_name text, phone text, role text, status text,
                 created_at timestamptz, last_sign_in_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
declare
  v_q      text := nullif(btrim(coalesce(p_q, '')), '');
  v_like   text;
  v_digits text;
  v_limit  integer := least(greatest(coalesce(p_limit, 50), 1), 100);
begin
  if not is_admin() then
    raise exception 'only an administrator may list accounts'
      using errcode = 'insufficient_privilege';
  end if;
  if (p_after_created is null) <> (p_after_id is null) then
    raise exception 'admin_users: a page starts after a created_at AND an id, or neither'
      using errcode = 'invalid_parameter_value';
  end if;

  if v_q is not null and char_length(v_q) >= 2 then
    v_q := left(v_q, 120);
    v_like := '%' || replace(replace(replace(lower(v_q), '\', '\\'), '%', '\%'), '_', '\_') || '%';
    if v_q ~ '^[+0-9 ().-]+$' then
      v_digits := regexp_replace(v_q, '\D', '', 'g');
      if char_length(v_digits) < 2 then v_digits := null; end if;
    end if;
  end if;

  return query
  select p.id, p.email::text, p.full_name, p.phone, p.role, p.status, p.created_at, u.last_sign_in_at
    from profiles p
    left join auth.users u on u.id = p.id
   where (v_like is null
          or lower(p.email::text) like v_like
          or lower(p.full_name) like v_like
          or (v_digits is not null
              and regexp_replace(coalesce(p.phone, ''), '\D', '', 'g') like '%' || v_digits || '%'))
     and (p_role is null or p.role = p_role)
     and (p_status is null or p.status = p_status)
     and (p_after_created is null or (p.created_at, p.id) < (p_after_created, p_after_id))
   order by p.created_at desc, p.id desc
   limit v_limit;
end $$;

comment on function admin_users(text, text, text, timestamptz, uuid, integer) is
  'Every account with its last sign-in, to administrators: search, role and status filters, '
  'keyset pages on (created_at desc, id desc); raises 42501 for anyone else (0060).';

revoke all on function admin_users(text, text, text, timestamptz, uuid, integer) from public, anon;
grant execute on function admin_users(text, text, text, timestamptz, uuid, integer) to authenticated, service_role;

-- ---- 3. one account -----------------------------------------------------------
-- No row when there is no such account. suppliers: up to 50 of the
-- suppliers it owns, oldest first, as [{id, name, slug,
-- verification_status}]; suppliers_owned counts them all.
create or replace function admin_user(p_user uuid)
returns table (id uuid, email text, full_name text, phone text, role text, status text,
               email_verified boolean, phone_verified boolean,
               created_at timestamptz, deleted_at timestamptz, last_sign_in_at timestamptz,
               bookings_as_client bigint, suppliers_owned bigint, reviews_written bigint,
               suppliers jsonb)
language plpgsql stable security definer set search_path = public as $$
begin
  if not is_admin() then
    raise exception 'only an administrator may read an account'
      using errcode = 'insufficient_privilege';
  end if;

  return query
  select p.id, p.email::text, p.full_name, p.phone, p.role, p.status,
         p.email_verified, p.phone_verified, p.created_at, p.deleted_at, u.last_sign_in_at,
         (select count(*) from bookings b where b.client_id = p.id),
         (select count(*) from providers v where v.owner_id = p.id),
         (select count(*) from reviews r where r.author_id = p.id),
         coalesce((select jsonb_agg(jsonb_build_object(
                            'id', v.id, 'name', v.name, 'slug', v.slug,
                            'verification_status', v.verification_status)
                          order by v.created_at, v.id)
                     from (select * from providers v0 where v0.owner_id = p.id
                            order by v0.created_at, v0.id limit 50) v),
                  '[]'::jsonb)
    from profiles p
    left join auth.users u on u.id = p.id
   where p.id = p_user;
end $$;

comment on function admin_user(uuid) is
  'One account for the administrator''s user page: profile, last sign-in, counts and the '
  'suppliers it owns; raises 42501 for anyone else (0060).';

revoke all on function admin_user(uuid) from public, anon;
grant execute on function admin_user(uuid) to authenticated, service_role;

-- ---- 4. assigning and removing the administrator role -----------------------
-- Every refusal names itself in the error's constraint field, so the
-- screen can say why (lib/admin-users.ts):
--   42501 admin_set_role_admin       the caller is not an active administrator
--   42501 admin_set_role_aal2        the caller's session has not passed a second factor
--   22023 admin_set_role_role        p_role is not a role
--   P0002 admin_set_role_target      no such account
--   23514 admin_set_role_unchanged   the account already has that role
--   23514 admin_set_role_self        the caller's own role
--   23514 admin_set_role_transition  not a change to or from 'admin'
--   23514 admin_set_role_inactive    making a suspended or deleted account an administrator
--   23514 admin_set_role_no_supplier admin -> provider for someone who owns no supplier
--   23514 admin_set_role_last_admin  it would leave no active administrator
create or replace function admin_set_role(p_target uuid, p_role text)
returns void
language plpgsql volatile security definer set search_path = public as $$
declare
  v_caller uuid := auth.uid();
  v_aal    text := nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'aal';
  v_old    text;
  v_status text;
  v_admins integer;
begin
  if not is_admin() then
    raise exception 'only an administrator may change who is an administrator'
      using errcode = 'insufficient_privilege', constraint = 'admin_set_role_admin';
  end if;
  if v_aal is distinct from 'aal2' then
    raise exception 'changing a role needs a session that has passed a second factor (aal2)'
      using errcode = 'insufficient_privilege', constraint = 'admin_set_role_aal2';
  end if;
  if p_role is null or p_role not in ('client', 'provider', 'admin') then
    raise exception 'unknown role %', p_role
      using errcode = 'invalid_parameter_value', constraint = 'admin_set_role_role';
  end if;

  -- One role change at a time, and every active administrator's row held
  -- until this one commits. Two administrators demoting each other at the
  -- same moment: the second waits, then finds it is no longer an
  -- administrator. Each statement below reads what the first committed
  -- (READ COMMITTED takes a snapshot per statement). The row locks also
  -- wait out a suspension of an administrator in flight.
  perform pg_advisory_xact_lock(hashtext('ngueza.admin_set_role'));
  perform 1 from profiles where profiles.role = 'admin' and profiles.status = 'active'
   order by profiles.id for update;

  if not is_admin() then
    raise exception 'only an administrator may change who is an administrator'
      using errcode = 'insufficient_privilege', constraint = 'admin_set_role_admin';
  end if;

  select pr.role, pr.status into v_old, v_status from profiles pr where pr.id = p_target for update;
  if not found then
    raise exception 'no account %', p_target
      using errcode = 'no_data_found', constraint = 'admin_set_role_target';
  end if;
  if v_old = p_role then
    raise exception 'the account is already %', p_role
      using errcode = 'check_violation', constraint = 'admin_set_role_unchanged';
  end if;
  if p_target = v_caller then
    raise exception 'an administrator cannot change their own role'
      using errcode = 'check_violation', constraint = 'admin_set_role_self';
  end if;

  if p_role = 'admin' then
    if v_status <> 'active' then
      raise exception 'a % account cannot be made an administrator', v_status
        using errcode = 'check_violation', constraint = 'admin_set_role_inactive';
    end if;
  elsif v_old = 'admin' then
    if p_role = 'provider' and not exists (select 1 from providers v where v.owner_id = p_target) then
      raise exception 'an administrator who owns no supplier becomes a client, not a provider'
        using errcode = 'check_violation', constraint = 'admin_set_role_no_supplier';
    end if;
    if v_status = 'active' then
      select count(*) into v_admins from profiles pr where pr.role = 'admin' and pr.status = 'active';
      if v_admins <= 1 then
        raise exception 'that would leave no active administrator'
          using errcode = 'check_violation', constraint = 'admin_set_role_last_admin';
      end if;
    end if;
  else
    raise exception 'role % -> % is not an administrator change', v_old, p_role
      using errcode = 'check_violation', constraint = 'admin_set_role_transition';
  end if;

  -- profiles_audit (0018) records it with the caller as actor;
  -- profiles_end_sessions (0059) signs the account out everywhere.
  update profiles set role = p_role where profiles.id = p_target;
end $$;

comment on function admin_set_role(uuid, text) is
  'Makes an account an administrator, or stops it being one, with guards: caller an admin on an '
  'aal2 session, not their own role, never the last active admin (locked). Audited by '
  'profiles_audit; ends the account''s sessions (0060).';

revoke all on function admin_set_role(uuid, text) from public, anon;
grant execute on function admin_set_role(uuid, text) to authenticated, service_role;

-- ---- 5. nobody steps around it ------------------------------------------------
-- profiles_admin_all lets an administrator UPDATE any profile, and
-- profiles_guard_role (0017) lets an administrator change any role, so
-- without this a plain UPDATE would skip every guard above. A signed-in
-- user changes a role to or from 'admin' only through admin_set_role(),
-- whose UPDATE runs as its owner. Not SECURITY DEFINER on purpose:
-- current_user must be the role that issued the UPDATE (as in 0059's
-- profiles_guard_account).
create or replace function profiles_guard_admin_role()
returns trigger
language plpgsql set search_path = public as $$
begin
  if new.role is distinct from old.role
     and (old.role = 'admin' or new.role = 'admin')
     and current_user in ('authenticated', 'anon') then
    raise exception 'role % -> % goes through admin_set_role()', old.role, new.role
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end $$;

revoke all on function profiles_guard_admin_role() from public, anon, authenticated;

create trigger profiles_guard_admin_role
  before update of role on profiles
  for each row execute function profiles_guard_admin_role();
