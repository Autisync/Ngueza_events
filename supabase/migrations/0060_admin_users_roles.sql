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
--        - leaving no active administrator, under row locks, so two
--          administrators demoting each other at the same moment cannot
--          both succeed;
--      The change is recorded in audit_log by profiles_audit (0018), with
--      the caller as actor, and ends every session of the account
--      (profiles_end_sessions, 0059);
--   4. closes the other ways a signed-in user could take or give the
--      administrator's powers, which profiles_admin_all
--      (`for all using (is_admin())`) left open to any administrator,
--      second factor or not:
--        - a role change to or from 'admin' by a direct UPDATE
--          (profiles_guard_admin_role);
--        - an administrator's account suspended, deleted or reactivated
--          by a direct UPDATE: since 0059 a suspended administrator is no
--          administrator, so this is a role change in all but name. It
--          now needs an aal2 session, never the caller's own account, and
--          never the last active administrator, under a lock (the same
--          trigger);
--        - DELETE then INSERT of a profile with the role wanted: nobody
--          signed in inserts or deletes a profile any more (0016's
--          definer trigger creates them; §37 deletion is a status). The
--          grants go, TRUNCATE with them.
--      A server path (the service role) and the migration owner are not
--      end users: for them nothing changes, and 0017's
--      profiles_guard_role still holds them as before.
--
-- Additive for the running build: nothing it calls changes. The
-- tightenings (4) refuse only what no screen does: the app has never
-- changed a role to or from 'admin', nor inserted or deleted a profile
-- as a signed-in user; suspending an administrator's account from the
-- supplier page ('Conta do responsável') now needs an aal2 session.
-- Apply it after 0059 and before the slice-40c build deploys, which
-- calls these functions.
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
-- admin_user() counts an account's reviews on every view of its page,
-- and a profile's deletion checks the foreign key; neither should scan
-- reviews.
create index if not exists reviews_author_idx on reviews (author_id);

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

  -- Why no interleaving leaves zero active administrators. Every active
  -- administrator's row, and the target's, is held FOR UPDATE until this
  -- commits, in id order. Anything else that takes an administrator's
  -- powers away writes one of those rows, so it either committed before
  -- (and the statements below, each on a fresh READ COMMITTED snapshot,
  -- see it) or waits for this one to commit:
  --   - another admin_set_role() locks the same rows: two administrators
  --     demoting each other, the second waits, then is_admin() below
  --     finds it is no longer one (admin_set_role_admin);
  --   - a suspension by a signed-in administrator (an UPDATE of status,
  --     profiles_guard_admin_role below) holds the row it updates;
  --   - a server path (service role, migration owner) suspending the
  --     caller holds the caller's row: waited out here, then refused.
  -- The UPDATE at the end also takes FOR KEY SHARE on the caller's row
  -- through audit_log.actor_id's foreign key (profiles_audit, 0018).
  -- That lock is not part of this argument, which holds without it.
  -- The last-administrator count below is a backstop: with self-demotion
  -- refused and the caller re-checked under the locks, the caller is an
  -- active administrator who stays one. It is reached only if one of the
  -- steps above is ever weakened.
  perform 1 from profiles pr
   where (pr.role = 'admin' and pr.status = 'active') or pr.id = p_target
   order by pr.id for update;

  if not is_admin() then
    raise exception 'only an administrator may change who is an administrator'
      using errcode = 'insufficient_privilege', constraint = 'admin_set_role_admin';
  end if;

  select pr.role, pr.status into v_old, v_status from profiles pr where pr.id = p_target;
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
  'aal2 session, not their own role, never the last active admin (row locks). Audited by '
  'profiles_audit; ends the account''s sessions (0060).';

revoke all on function admin_set_role(uuid, text) from public, anon;
grant execute on function admin_set_role(uuid, text) to authenticated, service_role;

-- ---- 5. nobody steps around it ------------------------------------------------
-- profiles_admin_all lets an administrator UPDATE any profile, and
-- profiles_guard_role (0017) lets an administrator change any role, so
-- without this a plain UPDATE would skip every guard above. For a
-- signed-in user (current_user authenticated or anon; a definer
-- function's UPDATE runs as its owner and is not one):
--   (a) a role change to or from 'admin' goes only through
--       admin_set_role();
--   (b) an administrator's account leaving 'active' (suspended,
--       deleted), or coming back to it, is the administrator's powers
--       taken or given (is_admin() wants status 'active', 0059). It
--       needs what admin_set_role() needs: an aal2 session, not the
--       caller's own account, and never the last active administrator.
--       Two administrators suspending each other at the same moment each
--       hold the other's row (the UPDATE locked it before this trigger
--       ran), so they serialise on an advisory lock instead, and the
--       second finds it is no longer an administrator. Against
--       admin_set_role(), which locks every active administrator's row,
--       the row each holds is enough (see there). A deadlock between two
--       multi-row UPDATEs of administrators is possible and aborts one
--       of them; no interleaving leaves zero.
--       Not covered: a server path suspending the caller at the same
--       moment. Server paths are trusted, and none suspends anyone.
-- Not SECURITY DEFINER on purpose: current_user must be the role that
-- issued the UPDATE (as in 0059's profiles_guard_account), and the reads
-- below run under RLS as the administrator, who reads every profile.
-- 0059's profiles_guard_account fires first (triggers fire in name
-- order) and has already refused a non-administrator's status change.
-- Refusals name a constraint, as admin_set_role's do (lib/admin.ts):
--   42501 admin_status_aal2        the caller's session has not passed a second factor
--   23514 admin_status_self        the caller's own account
--   42501 admin_status_admin       the caller stopped being an administrator meanwhile
--   23514 admin_status_last_admin  it would leave no active administrator (backstop)
create or replace function profiles_guard_admin_role()
returns trigger
language plpgsql set search_path = public as $$
begin
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;

  if new.role is distinct from old.role and (old.role = 'admin' or new.role = 'admin') then
    raise exception 'role % -> % goes through admin_set_role()', old.role, new.role
      using errcode = 'insufficient_privilege';
  end if;

  -- From here, old.role = 'admin' means new.role = 'admin' too.
  if old.role = 'admin' and (old.status = 'active') is distinct from (new.status = 'active') then
    if (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'aal') is distinct from 'aal2' then
      raise exception 'an administrator''s account is suspended or reactivated only on an aal2 session'
        using errcode = 'insufficient_privilege', constraint = 'admin_status_aal2';
    end if;
    if old.id = auth.uid() then
      raise exception 'an administrator cannot suspend or delete their own account'
        using errcode = 'check_violation', constraint = 'admin_status_self';
    end if;

    perform pg_advisory_xact_lock(hashtext('ngueza.admin_status'));

    if not is_admin() then
      raise exception 'only an administrator may suspend or reactivate an administrator'
        using errcode = 'insufficient_privilege', constraint = 'admin_status_admin';
    end if;
    if new.status <> 'active'
       and not exists (select 1 from profiles p
                        where p.role = 'admin' and p.status = 'active' and p.id <> old.id) then
      raise exception 'that would leave no active administrator'
        using errcode = 'check_violation', constraint = 'admin_status_last_admin';
    end if;
  end if;
  return new;
end $$;

revoke all on function profiles_guard_admin_role() from public, anon, authenticated;

create trigger profiles_guard_admin_role
  before update of role, status on profiles
  for each row execute function profiles_guard_admin_role();

-- ---- 6. ...nor by deleting and re-inserting a profile -----------------------------
-- With INSERT and DELETE granted (0012) and profiles_admin_all, an
-- administrator could delete any profile, their own and every other
-- administrator's included, and insert it again with role 'admin': no
-- trigger above fires on either, nothing reaches audit_log, and the
-- delete cascades through the account's rows. Profiles are created by
-- 0016's definer trigger on auth.users and deleted by Supabase Auth (as
-- its own role) or the service role; no signed-in path writes them any
-- other way. TRUNCATE skips RLS altogether.
revoke insert, delete, truncate on profiles from authenticated, anon;
