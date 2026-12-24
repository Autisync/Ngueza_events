-- =====================================================================
-- 0070 — parceiro subscriptions and the launch free period (slice 72)
--
-- Owner decisions of 17 December 2026: NGUEZA never takes a commission
-- on a booking; it earns from parceiro subscriptions. At launch every
-- parceiro lists free for three months counted from launch day; one
-- that registers after launch day gets three months from its own
-- registration. Launch day is an administrator's setting, unset until
-- the owner sets it.
--
-- Owner decision of 24 December 2026: «their own sign-up» is the
-- parceiro's ACCOUNT, not each business. Every business one account owns
-- shares one free period, counted from the later of launch day and the
-- day that account registered its first business. A second business
-- opened later does not restart it. The subscription itself (plan, paid
-- period) stays per business.
--
-- This migration records and computes. It charges nobody, issues no
-- invoice, and hides nothing:
--
--   A. platform_settings.launch_on: launch day, set once by an
--      administrator; moving it afterwards needs a written reason and is
--      in the audit trail. It is never cleared once set.
--   B. subscription_plans: rows an administrator manages (name, price
--      per period in cêntimos, period, active). No plan is charged here.
--   C. provider_subscriptions: which plan a parceiro is on, and
--      active_until, which nothing in this slice writes (a billing slice,
--      with a human in the loop, decides how it is set).
--   D. A business's registration (providers.created_at), the earliest
--      of which is when its account joined as a parceiro, is no longer a
--      session role's to set or move; moving a business to another
--      account (owner_id) and deleting one, which can change an account's
--      first day, are in the audit trail.
--   E. The free period and the status, computed in the database:
--      parceiro_joined_at() is when an account registered its first
--      business; subscription_free_period() and subscription_status() are
--      pure; subscription_state() gives a parceiro (or an administrator)
--      the answer for one business, through the settings row RLS hides
--      from the parceiro and the owner column 0058 closed to it;
--      subscription_page() gives an administrator a page of every
--      business's, by the same functions.
--
-- 'lapsed' is a computed word only. Nothing reads it to hide a listing,
-- refuse a booking or send an email: what an unpaid listing loses is a
-- later decision, with a human in the loop.
-- =====================================================================

-- Widens a CHECK's IN list from what the database holds now, so the
-- neighbouring migrations can land in any order (0061 §5, 0067).
create function pg_temp.widen_in_check(p_table regclass, p_constraint text, p_column text, p_add text[])
returns void language plpgsql as $$
declare
  v_values text[];
begin
  select array_agg(distinct m[1]) into v_values
    from pg_constraint c,
         regexp_matches(pg_get_constraintdef(c.oid), '''([a-z_]+)''', 'g') as m
   where c.conname = p_constraint and c.conrelid = p_table;
  if v_values is null or cardinality(v_values) < 2 then
    raise exception 'could not read % (found %)', p_constraint, v_values;
  end if;
  v_values := array(select distinct v from unnest(v_values || p_add) v order by v);
  execute format('alter table %s drop constraint %I', p_table, p_constraint);
  execute format('alter table %s add constraint %I check (%I in (%s))',
                 p_table, p_constraint, p_column,
                 (select string_agg(quote_literal(v), ', ' order by v) from unnest(v_values) v));
end $$;

select pg_temp.widen_in_check('public.audit_log', 'audit_log_target_type_check', 'target_type',
                              array['setting', 'subscription', 'subscription_plan']);

-- =====================================================================
-- A. Launch day
-- =====================================================================

-- A date, read as a day in Luanda. The bounds catch a typed year
-- (2207, 2062), not a policy: the owner may set it after the fact.
-- launch_change_reason is the reason given for the last move of a date
-- already set; the audit trail keeps every one.
alter table platform_settings
  add column launch_on date
    constraint platform_settings_launch_on_range
    check (launch_on between date '2026-01-01' and date '2040-12-31'),
  add column launch_change_reason text
    constraint platform_settings_launch_change_reason_length
    check (launch_change_reason is null
           or char_length(btrim(launch_change_reason)) between 10 and 500);

grant update (launch_on, launch_change_reason) on platform_settings to authenticated;

-- Setting launch day the first time needs nothing more. Once set:
--   * it is never cleared (every parceiro's free period hangs on it);
--   * moving it needs a reason written in the same UPDATE, different
--     from the last one, so a move is never a slip of the date field;
--   * a reason with no move changes nothing (it is put back).
create function platform_settings_guard_launch()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.launch_on is not distinct from old.launch_on then
    new.launch_change_reason := old.launch_change_reason;
    return new;
  end if;
  if old.launch_on is null then
    return new;
  end if;
  if new.launch_on is null then
    raise exception 'launch day cannot be cleared once set'
      using errcode = 'check_violation', constraint = 'platform_settings_launch_stays_set';
  end if;
  if new.launch_change_reason is null
     or btrim(new.launch_change_reason) = ''
     or new.launch_change_reason is not distinct from old.launch_change_reason then
    raise exception 'moving launch day needs a new reason'
      using errcode = 'check_violation', constraint = 'platform_settings_launch_change_reason';
  end if;
  return new;
end $$;

revoke all on function platform_settings_guard_launch() from public, anon, authenticated;

create trigger platform_settings_guard_launch
  before update on platform_settings
  for each row execute function platform_settings_guard_launch();

-- Its own trigger, beside 0067's (which audits dispute_response_hours):
-- the first setting and every move, under the administrator's name,
-- with the reason.
create trigger platform_settings_launch_audit
  after update on platform_settings
  for each row execute function audit_changes('setting', 'launch_on', 'launch_change_reason');

-- =====================================================================
-- B. Subscription plans
-- =====================================================================

-- Rows, not code: an administrator adds, renames, reprices and retires
-- plans at runtime. The period is a number of months from a closed set
-- (a mechanic, like a status), not a catalogue. No plan is deleted: a
-- parceiro may be on it. Retiring (is_active = false) keeps it out of
-- the choices.
create table subscription_plans (
  id            uuid primary key default gen_random_uuid(),
  name          text not null
                  check (char_length(btrim(name)) between 2 and 60),
  price_minor   bigint not null
                  check (price_minor between 0 and 100000000000),
  period_months smallint not null
                  check (period_months in (1, 3, 6, 12)),
  is_active     boolean not null default true,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create unique index subscription_plans_name_key on subscription_plans (lower(btrim(name)));

alter table subscription_plans enable row level security;
create policy subscription_plans_admin_read on subscription_plans
  for select using (is_admin());
create policy subscription_plans_admin_insert on subscription_plans
  for insert with check (is_admin());
create policy subscription_plans_admin_update on subscription_plans
  for update using (is_admin()) with check (is_admin());

-- Grants match intent (0062): visitors nothing; signed-in users read,
-- add and change the four editable columns under RLS (administrators);
-- nobody deletes.
revoke all on subscription_plans from anon, authenticated;
grant select on subscription_plans to authenticated;
grant insert (name, price_minor, period_months, is_active) on subscription_plans to authenticated;
grant update (name, price_minor, period_months, is_active) on subscription_plans to authenticated;
grant all on subscription_plans to service_role;

create trigger subscription_plans_updated_at
  before update on subscription_plans
  for each row execute function set_updated_at();

-- Creation too: OLD is null on insert, so every column is "changed".
create trigger subscription_plans_audit
  after insert or update on subscription_plans
  for each row execute function audit_changes(
    'subscription_plan', 'name', 'price_minor', 'period_months', 'is_active');

-- =====================================================================
-- C. A parceiro's subscription
-- =====================================================================

-- A row exists once an administrator puts a business on a plan; a
-- business without one is on no plan, and its free period is computed
-- all the same (E). active_until is the end of a paid period: nothing
-- in this slice writes it (no session role holds UPDATE on it).
create table provider_subscriptions (
  id           uuid primary key default gen_random_uuid(),
  provider_id  uuid not null unique references providers(id) on delete cascade,
  plan_id      uuid references subscription_plans(id) on delete restrict,
  active_until timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

create index provider_subscriptions_plan_idx on provider_subscriptions (plan_id)
  where plan_id is not null;

-- subscription_page()'s 'active' filter starts from the paid periods that
-- still run, never from every business.
create index provider_subscriptions_active_until_idx on provider_subscriptions (active_until)
  where active_until is not null;

alter table provider_subscriptions enable row level security;
create policy provider_subscriptions_read on provider_subscriptions
  for select using (is_admin() or owns_provider(provider_id));
create policy provider_subscriptions_admin_insert on provider_subscriptions
  for insert with check (is_admin());
create policy provider_subscriptions_admin_update on provider_subscriptions
  for update using (is_admin()) with check (is_admin());

revoke all on provider_subscriptions from anon, authenticated;
grant select on provider_subscriptions to authenticated;
grant insert (provider_id, plan_id) on provider_subscriptions to authenticated;
grant update (plan_id) on provider_subscriptions to authenticated;
grant all on provider_subscriptions to service_role;

create trigger provider_subscriptions_updated_at
  before update on provider_subscriptions
  for each row execute function set_updated_at();

-- A retired plan is out of the choices: a business already on it stays,
-- but nobody is moved onto it. SECURITY DEFINER so the plan is read
-- whoever writes: as a parceiro (whom RLS hides plans from) every plan
-- would look retired, and that word would hide the real refusal (RLS).
--
-- BEFORE ROW triggers run before RLS's WITH CHECK. For anyone RLS
-- refuses (every signed-in user but an administrator), this check steps
-- aside, so they get the RLS refusal and never learn from the wording
-- whether a uuid is an active plan's. The 'role' setting, unlike
-- current_user, still names the session role inside a definer function.
create function provider_subscriptions_plan_active()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if coalesce(current_setting('role', true), '') in ('authenticated', 'anon') and not is_admin() then
    return new;
  end if;
  if new.plan_id is not null
     and (tg_op = 'INSERT' or new.plan_id is distinct from old.plan_id)
     and not exists (select 1 from subscription_plans where id = new.plan_id and is_active) then
    raise exception 'plan % is retired', new.plan_id
      using errcode = 'check_violation', constraint = 'provider_subscriptions_plan_active';
  end if;
  return new;
end $$;

revoke all on function provider_subscriptions_plan_active() from public, anon, authenticated;

create trigger provider_subscriptions_plan_active
  before insert or update on provider_subscriptions
  for each row execute function provider_subscriptions_plan_active();

create trigger provider_subscriptions_audit
  after insert or update on provider_subscriptions
  for each row execute function audit_changes('subscription', 'plan_id', 'active_until');

-- =====================================================================
-- D. Registration, which the free period counts from
-- =====================================================================

-- providers.created_at is the day a business registered, and from here
-- on the earliest one among an account's businesses is what that
-- account's free months are counted from (E). Session roles held
-- INSERT and UPDATE on it (table-wide grants, which a column REVOKE
-- cannot narrow), so a parceiro could have moved its first business's
-- registration to 2099 and with it its account's free period. No session role sets or moves it
-- now, an administrator included: on INSERT it is the moment of the
-- insert, whatever was sent; an UPDATE that changes it is refused.
-- Server paths (service role, migrations, seeds) still can, on purpose:
-- a correction is a human decision with a written trail. INVOKER, so
-- current_user is the role that issued the statement.
create function providers_guard_registered_at()
returns trigger language plpgsql set search_path = public as $$
begin
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.created_at := now();
  elsif new.created_at is distinct from old.created_at then
    raise exception 'a business''s registration date is not changed through the API'
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end $$;

revoke all on function providers_guard_registered_at() from public, anon, authenticated;

create trigger providers_guard_registered_at
  before insert or update of created_at on providers
  for each row execute function providers_guard_registered_at();

-- The team's list of every business pages newest first by keyset on
-- (created_at, id): without this every page sorts the whole table.
create index providers_created_at_id_idx on providers (created_at desc, id desc);

-- Two more acts move an account's first day, so they leave a written
-- trail too (decision 11 asks one of a correction). Neither has a
-- screen; both are open to an administrator's session (0058 keeps
-- UPDATE on owner_id, under providers_owner_update's is_admin() check;
-- providers_admin_delete) and to server paths:
--   * moving a business to another account (owner_id): the business
--     takes that account's free period, and its registration joins that
--     account's businesses;
--   * deleting a business: its registration stops counting, so deleting
--     an account's first one moves the account's first day later.
-- providers_audit (0018) watches neither. Each is recorded under whoever
-- did it (null for a server path): the move as before and after
-- owner_id, the deletion as what the row held (owner, name,
-- registration) with an empty after, the removal convention
-- AuditChanges reads (slice 52).
create trigger providers_owner_audit
  after update of owner_id on providers
  for each row execute function audit_changes('provider', 'owner_id');

create function providers_audit_delete()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into audit_log (actor_id, target_type, target_id, before, after)
  values (auth.uid(), 'provider', old.id,
          jsonb_build_object('owner_id', old.owner_id, 'name', old.name, 'created_at', old.created_at),
          '{}'::jsonb);
  return null;
end $$;

revoke all on function providers_audit_delete() from public, anon, authenticated;

create trigger providers_audit_delete
  after delete on providers
  for each row execute function providers_audit_delete();

-- =====================================================================
-- E. The free period and the status
-- =====================================================================

-- When an account joined as a parceiro: the registration of the first
-- business it owns (owner decision of 24 December 2026). Not the
-- profile's creation: a client account may become a parceiro years
-- later, and its months start then.
--
-- Every business the account owns counts, whatever its state:
-- unpublished, pending, rejected, suspended, or hidden by moderation.
-- Every such row survives, so its date keeps counting. A parceiro cannot
-- delete a business (only an administrator can, providers_admin_delete),
-- so it cannot delete its first business and open another to restart
-- its months. A business an administrator does delete stops counting;
-- that is the administrator's decision, and it is in the audit trail (D).
--
-- Ownership as it stands: owner_id is not null, and the profile behind
-- it is never deleted while it owns a business (on delete restrict;
-- erasing an account keeps the row, status 'deleted'), so every business
-- has an account to count from, an erased one included. If an
-- administrator moves a business to another account (owner_id; there is
-- no screen for it), it takes that account's free period, and its
-- registration joins that account's businesses; the move is in the
-- audit trail (D).
--
-- Not a session role's: it would tell a signed-in user which businesses
-- share an owner, which 0058 closed to them. subscription_state() calls
-- it as its definer. min() over providers_owner_created_at_idx is one
-- index probe, never a scan of the owner's rows or of the table.
create function parceiro_joined_at(p_owner_id uuid)
returns timestamptz language sql stable parallel safe set search_path = public as $$
  select min(created_at) from providers where owner_id = p_owner_id
$$;

create index providers_owner_created_at_idx on providers (owner_id, created_at);

-- Three months from the later of launch day and the day the account
-- joined (parceiro_joined_at; both days in Luanda), through the end of
-- that day. free_last_day is the last free day, as people read it
-- («Gratuito até 15 de março de 2027»); free_until is the instant it
-- ends (midnight in Luanda after it). Both null while launch day is
-- unset: the period has not started. 30 November + 3 months is 28
-- February (Postgres clamps to the month's end).
create function subscription_free_period(
  p_joined_at timestamptz, p_launch_on date,
  out free_until timestamptz, out free_last_day date)
language sql immutable parallel safe set search_path = public as $$
  select ((x.d + 1)::timestamp at time zone 'Africa/Luanda'), x.d
    from (select (greatest(p_launch_on, (p_joined_at at time zone 'Africa/Luanda')::date)
                  + interval '3 months')::date as d) x
   where p_launch_on is not null
$$;

-- free_period while the free period runs or has not started; after it,
-- active while a paid period runs (active_until, written by nothing
-- yet), lapsed otherwise. A word, with no effect on any listing.
create function subscription_status(p_free_until timestamptz, p_active_until timestamptz, p_at timestamptz)
returns text language sql immutable parallel safe set search_path = public as $$
  select case
           when p_free_until is null or p_at < p_free_until then 'free_period'
           when p_active_until is not null and p_at < p_active_until then 'active'
           else 'lapsed'
         end
$$;

-- One business's state, for its owner or an administrator; no row for
-- anyone else. The free period is its account's (parceiro_since, the
-- Luanda day the account registered its first business, is the same
-- for every business it owns); the plan and the paid period are this
-- business's own. SECURITY DEFINER because launch day sits in
-- platform_settings, which RLS hides from a parceiro: computed as the
-- parceiro, every period would read "not started" (CLAUDE.md, "an empty
-- result is not the same as no constraint"). It also reads owner_id,
-- which a session role cannot.
create function subscription_state(p_provider_id uuid)
returns table (
  status         text,
  launch_on      date,
  parceiro_since date,
  free_until     timestamptz,
  free_last_day  date,
  plan_name      text,
  active_until   timestamptz
)
language sql stable security definer rows 1 set search_path = public as $$
  select subscription_status(f.free_until, s.active_until, now()),
         ps.launch_on, (j.joined_at at time zone 'Africa/Luanda')::date,
         f.free_until, f.free_last_day, sp.name, s.active_until
    from providers p
   cross join platform_settings ps
   -- Never null: p itself is one of its owner's businesses. The coalesce
   -- only keeps a period from silently becoming launch day's alone.
   cross join lateral (select coalesce(parceiro_joined_at(p.owner_id), p.created_at) as joined_at) j
    left join provider_subscriptions s on s.provider_id = p.id
    left join subscription_plans sp on sp.id = s.plan_id
   cross join lateral subscription_free_period(j.joined_at, ps.launch_on) f
   where p.id = p_provider_id
     and (p.owner_id = auth.uid() or is_admin())
$$;

-- Every business's state, for the team's list: newest first, a page at a
-- time (keyset on registration, never OFFSET), optionally one status.
-- No row for anyone but an administrator. The same rule as
-- subscription_state() (parceiro_joined_at, subscription_free_period,
-- subscription_status), computed in one statement per chunk instead of
-- a definer call per business; a definer for the same reasons.
--
-- A status filter must not mean computing every business's state (the
-- system is sized for 100k+ businesses). So:
--   * 'active' and 'lapsed' are empty while launch day's own period
--     runs (or launch day is unset): no period can have ended, and that
--     needs no row read;
--   * 'active' starts from the paid periods that still run
--     (provider_subscriptions_active_until_idx), never from every
--     business;
--   * 'free_period', once launch day's period has ended, reads only
--     businesses registered in the last four months. A business still
--     free then is free because its account joined less than three
--     months and a day ago (launch day's own period is over), and a
--     business is never registered before its account joined;
--   * otherwise it walks providers_created_at_id_idx newest first in
--     chunks, each a LIMIT query, and stops when the page is full. One
--     filtered query would leave the planner to guess how rare a status
--     is, and it guesses a sort of the whole table.
-- What is left is a 'lapsed' page while most businesses are still free,
-- which reads the recent registrations before the first lapsed one: at
-- most four months of them.
create function subscription_page(
  p_status text, p_after_at timestamptz, p_after_id uuid, p_limit integer)
returns table (
  provider_id    uuid,
  name           text,
  registered_at  timestamptz,
  status         text,
  parceiro_since date,
  free_last_day  date,
  plan_name      text
)
language plpgsql stable security definer set search_path = public as $$
declare
  v_launch date;
  v_floor  timestamptz;
  v_limit  integer := least(greatest(coalesce(p_limit, 0), 0), 201);
  v_count  integer := 0;
  v_chunk  integer;
  v_seen   integer;
  v_at     timestamptz := p_after_at;
  v_id     uuid := p_after_id;
  r        record;
begin
  if not is_admin() or v_limit = 0 then
    return;
  end if;
  if p_status is not null and p_status not in ('free_period', 'active', 'lapsed') then
    raise exception 'unknown subscription status %', p_status using errcode = 'invalid_parameter_value';
  end if;
  -- No cursor: start above every registration.
  if v_at is null or v_id is null then
    v_at := 'infinity';
    v_id := 'ffffffff-ffff-ffff-ffff-ffffffffffff';
  end if;
  select ps.launch_on into v_launch from platform_settings ps;

  -- The earliest any free period can end: launch day's own, which every
  -- account's is at least (greatest() ignores the null).
  if now() < coalesce((select f.free_until from subscription_free_period(null, v_launch) f), 'infinity') then
    if p_status in ('active', 'lapsed') then
      return;
    end if;
  elsif p_status = 'free_period' then
    v_floor := now() - interval '4 months';
  end if;
  v_floor := coalesce(v_floor, '-infinity');

  -- Each query below first picks its businesses with plain columns (a
  -- MATERIALIZED CTE, which the planner cannot fold into the rest), and
  -- only then computes their state: computed first, the state of every
  -- business would be worked out before the join or the sort.
  if p_status = 'active' then
    return query
      -- Starts from running paid periods (partial index on active_until).
      -- LIMIT 1 (the id is the primary key, so it changes nothing) stops the
      -- planner pulling the lateral up into a join that reads every business:
      -- each paid period stays one lookup by key.
      with paid as materialized (
        select p.id, p.name, p.created_at, p.owner_id, s.plan_id, s.active_until
          from provider_subscriptions s
         cross join lateral (select q.id, q.name, q.created_at, q.owner_id
                               from providers q where q.id = s.provider_id limit 1) p
         where s.active_until > now()
           and (p.created_at, p.id) < (v_at, v_id))
      select c.id, c.name, c.created_at, x.status,
             (j.joined_at at time zone 'Africa/Luanda')::date, f.free_last_day, sp.name
        from paid c
       cross join lateral (select coalesce(parceiro_joined_at(c.owner_id), c.created_at) as joined_at) j
        left join subscription_plans sp on sp.id = c.plan_id
       cross join lateral subscription_free_period(j.joined_at, v_launch) f
       cross join lateral (select subscription_status(f.free_until, c.active_until, now()) as status) x
       where x.status = 'active'
       order by c.created_at desc, c.id desc
       limit v_limit;
    return;
  end if;

  -- Unfiltered, every row read is shown: one chunk of the page's size.
  v_chunk := case when p_status is null then v_limit else 200 end;
  <<chunks>>
  loop
    v_seen := 0;
    for r in
      with chunk as materialized (
        select p.id, p.name, p.created_at, p.owner_id
          from providers p
         -- Bounds, not ORs: a cached generic plan keeps them index
         -- conditions (an OR would leave only a filter, read row by row).
         where (p.created_at, p.id) < (v_at, v_id)
           and p.created_at >= v_floor
         order by p.created_at desc, p.id desc
         limit v_chunk)
      select c.id, c.name, c.created_at, j.joined_at, f.free_last_day, sp.name as plan_name,
             subscription_status(f.free_until, s.active_until, now()) as status
        from chunk c
       cross join lateral (select coalesce(parceiro_joined_at(c.owner_id), c.created_at) as joined_at) j
        left join provider_subscriptions s on s.provider_id = c.id
        left join subscription_plans sp on sp.id = s.plan_id
       cross join lateral subscription_free_period(j.joined_at, v_launch) f
       order by c.created_at desc, c.id desc
    loop
      v_seen := v_seen + 1;
      v_at := r.created_at;
      v_id := r.id;
      continue when p_status is not null and r.status is distinct from p_status;
      provider_id    := r.id;
      name           := r.name;
      registered_at  := r.created_at;
      status         := r.status;
      parceiro_since := (r.joined_at at time zone 'Africa/Luanda')::date;
      free_last_day  := r.free_last_day;
      plan_name      := r.plan_name;
      return next;
      v_count := v_count + 1;
      exit chunks when v_count >= v_limit;
    end loop;
    exit when v_seen < v_chunk;
  end loop;
end $$;

revoke all on function parceiro_joined_at(uuid) from public, anon, authenticated;
revoke all on function subscription_free_period(timestamptz, date) from public, anon;
revoke all on function subscription_status(timestamptz, timestamptz, timestamptz) from public, anon;
revoke all on function subscription_state(uuid) from public, anon;
revoke all on function subscription_page(text, timestamptz, uuid, integer) from public, anon;
grant execute on function parceiro_joined_at(uuid) to service_role;
grant execute on function subscription_free_period(timestamptz, date) to authenticated, service_role;
grant execute on function subscription_status(timestamptz, timestamptz, timestamptz) to authenticated, service_role;
grant execute on function subscription_state(uuid) to authenticated, service_role;
grant execute on function subscription_page(text, timestamptz, uuid, integer) to authenticated, service_role;

comment on table subscription_plans is
  'Parceiro subscription plans (slice 72). Administrator-managed rows; nothing charges them yet.';
comment on table provider_subscriptions is
  'Which plan a business is on (slice 72). active_until is written by no session role.';
comment on column platform_settings.launch_on is
  'Launch day, a day in Luanda. Starts every parceiro account''s three free months (slice 72).';
