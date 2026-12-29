-- =====================================================================
-- 0077 — opening hours, time off and appointment terms (slice 59a)
--
-- The first of slice 59's four migrations (spec/slices/59-appointments-
-- and-home-services.md, D2–D4). Parceiros describe *when* and *how* they
-- work; nothing here changes how a booking is made yet. Slice 59b (0078)
-- reads all of it at request time.
--
--   1. Five appointment terms on each offering (services): its duration,
--      the time it needs after each booking, the notice it asks, the grid
--      its start times sit on and where the work happens. The parceiro sets
--      them; duration, buffer and place are audited.
--   2. A switch, home_visits_open, off: while it is off a parceiro cannot
--      make an offering «em casa do cliente». The Privacidade update a
--      person writes comes first (spec, "Rollout" 4).
--   3. provider_working_hours: weekly intervals in Luanda time, for the
--      parceiro or for one offering. Public for public parceiros.
--   4. provider_time_off: dated periods off, for the parceiro or one
--      offering. Private to the owner and administrators.
--
-- SAFE BEFORE ITS DEPLOY. Every new column is nullable or defaulted and
-- the two tables start empty. Today's build never writes any of it, and
-- no trigger on bookings changes. The one thing today's build will see is
-- a third row in platform_switches: its admin page lists it under its key
-- with a button its action refuses (it accepts the two old keys only), so
-- flipping it waits for the 59a deploy. tests/migration-0077.sh rehearses
-- this on a database with services and bookings.
-- =====================================================================

-- ---- 1. appointment terms on the offering (D2) ----------------------------
-- An offering is an appointment offering exactly when it is capacity_slot
-- and has a duration. Nothing is backfilled: a duration for a live service
-- would be invented. Constant defaults, so adding the columns rewrites
-- nothing and fires no trigger: updated_at stays as it was.
alter table services
  add column duration_minutes integer
    constraint services_duration_minutes
      check (duration_minutes between 5 and 720 and duration_minutes % 5 = 0),
  add column buffer_minutes integer not null default 0
    constraint services_buffer_minutes
      check (buffer_minutes between 0 and 240 and buffer_minutes % 5 = 0),
  add column notice_minutes integer not null default 60
    constraint services_notice_minutes
      check (notice_minutes between 0 and 10080),
  add column slot_step_minutes integer not null default 30
    constraint services_slot_step_minutes
      check (slot_step_minutes in (10, 15, 20, 30, 60)),
  -- A closed mechanic, like fulfilment_model, not a category: a CHECK is
  -- right here (CLAUDE.md forbids enums for categories and locations).
  -- Null means "not stated", which is every existing service.
  add column service_place text
    constraint services_service_place
      check (service_place in ('at_provider', 'at_client', 'remote'));

comment on column services.duration_minutes is
  'Minutes one appointment lasts. With fulfilment_model capacity_slot, makes the offering an appointment offering (0078 derives ends_at from it). Null: booked as a free window, as before 0077.';
comment on column services.buffer_minutes is
  'Minutes after each appointment (travel, cleaning up). Counts against capacity (0078), not against opening hours.';
comment on column services.notice_minutes is
  'How far ahead a client must ask, in minutes (0078 refuses a start inside it).';
comment on column services.slot_step_minutes is
  'The grid of start times offered to clients. Not enforced on a request; 0078 enforces 5-minute starts only.';
comment on column services.service_place is
  'Where the work happens: at_provider, at_client (needs platform_switches.home_visits_open to be set by a parceiro) or remote. Null: not stated.';

-- A duration changes how many bookings fit, as a price unit changes what a
-- price means (0050); the place decides whether a client's address is
-- asked for (0079). Notice and step shape only what is offered.
drop trigger services_audit on services;
create trigger services_audit
  after update on services
  for each row execute function audit_changes('service', 'price_mode', 'price_minor', 'price_max_minor',
                                              'price_unit', 'is_active', 'fulfilment_model',
                                              'concurrency_limit', 'duration_minutes',
                                              'buffer_minutes', 'service_place');

-- ---- 2. the home-visits switch -------------------------------------------
-- A row of 0039's table, so an administrator flips it from /admin and
-- every flip is audited there. Unlike the other two, «on» ALLOWS
-- something: parceiros may offer services at the client's home.
alter table platform_switches drop constraint platform_switches_key_check;
alter table platform_switches add constraint platform_switches_key_check
  check (key in ('bookings_paused', 'signups_paused', 'home_visits_open'));

insert into platform_switches (key) values ('home_visits_open') on conflict (key) do nothing;

-- Whether home visits are open. SECURITY DEFINER so the answer never
-- depends on what the writer may read: the table is public today, but a
-- trigger must not start passing everything the day a policy narrows. The
-- services trigger runs as the writer, so signed-in users need it; a
-- visitor writes no service and gets nothing.
create or replace function home_visits_open()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce((select is_on from platform_switches where key = 'home_visits_open'), false);
$$;

revoke all on function home_visits_open() from public, anon;
grant execute on function home_visits_open() to authenticated, service_role;

-- A parceiro cannot make an offering «em casa do cliente» while the switch
-- is off. Only the move INTO at_client is judged: an offering already at
-- the client's home (set while the switch was on, or by an administrator)
-- keeps saving its price and name after the switch goes off; 0079 is what
-- refuses its requests then. Administrators, the service role and
-- migrations are exempt (acting_as_end_user(), 0031). INVOKER, so
-- acting_as_end_user() sees the real caller.
create or replace function services_guard_home_visits()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if new.service_place is distinct from 'at_client'
     or (tg_op = 'UPDATE' and old.service_place is not distinct from 'at_client') then
    return new;
  end if;
  if not acting_as_end_user() or is_admin() then
    return new;
  end if;
  if not home_visits_open() then
    raise exception 'services at the client''s home are not open yet'
      using errcode = 'check_violation', constraint = 'services_home_visits_closed';
  end if;
  return new;
end $$;

revoke all on function services_guard_home_visits() from public, anon, authenticated;

create trigger services_guard_home_visits
  before insert or update of service_place on services
  for each row execute function services_guard_home_visits();

-- ---- 3. opening hours (D3) -------------------------------------------------
-- Weekly intervals, read in Africa/Luanda (0078 takes the weekday and the
-- local time of a start with "at time zone 'Africa/Luanda'"; nothing
-- assumes +01:00). Rows with service_id null are the parceiro's hours; an
-- offering with rows of its own uses only those.
--
-- opens < closes on one day: an interval past midnight is two rows, and no
-- appointment crosses midnight. closes may be 24:00, the end of the day.
-- Five-minute marks, the grain of a booking's start (0078).
create table provider_working_hours (
  id          uuid primary key default gen_random_uuid(),
  provider_id uuid not null references providers (id) on delete cascade,
  service_id  uuid references services (id) on delete cascade,
  weekday     smallint not null
    constraint provider_working_hours_weekday check (weekday between 1 and 7),  -- ISO: 1 = Monday
  opens       time not null,
  closes      time not null,
  created_at  timestamptz not null default now(),
  constraint provider_working_hours_order check (opens < closes),
  constraint provider_working_hours_minute check (
    extract(second from opens) = 0 and extract(second from closes) = 0
    and extract(minute from opens)::int % 5 = 0 and extract(minute from closes)::int % 5 = 0),
  -- No two intervals of one scope overlap. The coalesce is deliberate: in
  -- an exclusion constraint "=" never matches NULLs, so without it two
  -- rows of the parceiro's own hours (service_id null) would never clash.
  -- [) ranges: 08:00–12:00 and 12:00–18:00 touch but do not overlap.
  constraint provider_working_hours_no_overlap exclude using gist (
    provider_id with =,
    (coalesce(service_id, '00000000-0000-0000-0000-000000000000'::uuid)) with =,
    weekday with =,
    int4range((extract(epoch from opens) / 60)::int, (extract(epoch from closes) / 60)::int) with &&
  )
);

create index provider_working_hours_service_idx on provider_working_hours (service_id)
  where service_id is not null;

comment on table provider_working_hours is
  'Weekly opening intervals in Africa/Luanda time (slice 59a). service_id null: the parceiro''s hours; otherwise that offering''s own, which replace the parceiro''s for it. At most 3 per day per scope. Public for public parceiros.';

-- The per-parceiro lock every write of opening hours takes, held to the
-- end of the transaction. The guard below takes it before it counts; a
-- save that replaces a week (lib/schedule.ts saveWeek) takes it before
-- its DELETE, so two saves of one week run one after the other and the
-- second's DELETE, a later statement under READ COMMITTED, sees and
-- removes what the first committed. Without it both weeks would stay.
-- INVOKER and returns nothing: it only makes the caller wait.
create or replace function provider_working_hours_lock(p_provider uuid)
returns void
language sql
set search_path = public, pg_temp
as $$
  select pg_advisory_xact_lock(hashtextextended('provider_working_hours:' || p_provider::text, 0))
$$;

revoke all on function provider_working_hours_lock(uuid) from public, anon;
grant execute on function provider_working_hours_lock(uuid) to authenticated, service_role;

-- An offering's hours belong to its own parceiro, and a scope holds at
-- most 3 intervals a day (21 rows a scope at most). INVOKER: only the
-- owner and administrators write here (RLS), and both read every row of
-- the parceiro, so the count is whole. The advisory lock, per parceiro,
-- makes two concurrent saves count after one another; under READ
-- COMMITTED the count, a later statement, sees what the first committed.
create or replace function provider_working_hours_guard()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  perform provider_working_hours_lock(new.provider_id);
  if new.service_id is not null
     and not exists (select 1 from services s where s.id = new.service_id and s.provider_id = new.provider_id) then
    raise exception 'an offering''s hours belong to its own parceiro'
      using errcode = 'check_violation', constraint = 'provider_working_hours_service';
  end if;
  if (select count(*) from provider_working_hours h
       where h.provider_id = new.provider_id
         and h.service_id is not distinct from new.service_id
         and h.weekday = new.weekday
         and h.id <> new.id) >= 3 then
    raise exception 'at most 3 intervals a day'
      using errcode = 'check_violation', constraint = 'provider_working_hours_per_day';
  end if;
  return new;
end $$;

revoke all on function provider_working_hours_guard() from public, anon, authenticated;

create trigger provider_working_hours_guard
  before insert or update on provider_working_hours
  for each row execute function provider_working_hours_guard();

alter table provider_working_hours enable row level security;

-- The profile shows «Horário» (59b), so anyone reads a public parceiro's
-- hours. Owners and administrators read and write every row.
create policy provider_working_hours_read on provider_working_hours
  for select using (provider_is_public(provider_id) or owns_provider(provider_id) or is_admin());
create policy provider_working_hours_owner_write on provider_working_hours
  for all using (owns_provider(provider_id) or is_admin())
  with check (owns_provider(provider_id) or is_admin());

revoke all on provider_working_hours from anon, authenticated;
grant select on provider_working_hours to anon;
grant select, insert, update, delete on provider_working_hours to authenticated;
grant all on provider_working_hours to service_role;

-- ---- 4. time off (D4) ------------------------------------------------------
-- When the parceiro, or one offering, takes no new requests. Its own table
-- and not blocked bookings: a blocked booking takes one unit of capacity,
-- and «estou de férias» closes all of them. Private: visitors learn only
-- that a time is not offered (0078), never the period or its note.
create table provider_time_off (
  id          uuid primary key default gen_random_uuid(),
  provider_id uuid not null references providers (id) on delete cascade,
  service_id  uuid references services (id) on delete cascade,
  starts_at   timestamptz not null,
  ends_at     timestamptz not null,
  note        text constraint provider_time_off_note check (char_length(note) <= 300),
  created_at  timestamptz not null default now(),
  constraint provider_time_off_order check (ends_at > starts_at),
  constraint provider_time_off_length check (ends_at - starts_at <= interval '366 days')
);

-- The painel's keyset list, (starts_at, id) per parceiro, and the read
-- 0078 makes at request time.
create index provider_time_off_provider_idx on provider_time_off (provider_id, starts_at, id);
create index provider_time_off_service_idx on provider_time_off (service_id) where service_id is not null;

comment on table provider_time_off is
  'Dated periods off (slice 59a). service_id null closes the whole parceiro; otherwise that offering only. Owner and administrators only; at most 200 future rows per parceiro. Never cancels a booking.';

-- An offering's time off belongs to its own parceiro; a new period (or one
-- moved) must end in the future; at most 200 periods still to end per
-- parceiro, counted when a row joins them. The same lock-then-count as the hours, per parceiro.
create or replace function provider_time_off_guard()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('provider_time_off:' || new.provider_id::text, 0));
  if new.service_id is not null
     and not exists (select 1 from services s where s.id = new.service_id and s.provider_id = new.provider_id) then
    raise exception 'an offering''s time off belongs to its own parceiro'
      using errcode = 'check_violation', constraint = 'provider_time_off_service';
  end if;
  if (tg_op = 'INSERT' or new.starts_at is distinct from old.starts_at or new.ends_at is distinct from old.ends_at)
     and new.ends_at <= now() then
    raise exception 'time off must end in the future'
      using errcode = 'check_violation', constraint = 'provider_time_off_past';
  end if;
  -- Counted only when the row becomes one still to come: a new period, a
  -- past one moved to end in the future, or one moved to another parceiro.
  -- Editing the note of a past period adds nothing to come.
  if new.ends_at > now()
     and (tg_op = 'INSERT' or old.ends_at <= now() or new.provider_id is distinct from old.provider_id)
     and (select count(*) from provider_time_off t
           where t.provider_id = new.provider_id and t.ends_at > now() and t.id <> new.id) >= 200 then
    raise exception 'at most 200 periods of time off still to come'
      using errcode = 'check_violation', constraint = 'provider_time_off_limit';
  end if;
  return new;
end $$;

revoke all on function provider_time_off_guard() from public, anon, authenticated;

create trigger provider_time_off_guard
  before insert or update on provider_time_off
  for each row execute function provider_time_off_guard();

alter table provider_time_off enable row level security;

create policy provider_time_off_owner on provider_time_off
  for all using (owns_provider(provider_id) or is_admin())
  with check (owns_provider(provider_id) or is_admin());

revoke all on provider_time_off from anon, authenticated;
grant select, insert, update, delete on provider_time_off to authenticated;
grant all on provider_time_off to service_role;

-- ---- a suspended or erased account writes nothing, here too ------------
-- 0081 (section 11) gives every RLS table that exists when it runs a
-- RESTRICTIVE *_active_account_{insert,update,delete} policy. A fresh
-- database applies 0077 before 0081, and 0081 then covers these two tables
-- itself. Live applies 0077 after 0081 (slice 59a merged late), so there
-- nothing would cover them: apply 0081's exact rule to the tables this
-- migration creates, only once account_is_active() exists, and only where
-- the policy is not already there. tests/migration-live-order.sh proves
-- both orders end in the same schema.
do $$
declare
  v_tab text;
  v_cmd text;
  v_rel text;
  v_pol text;
begin
  if to_regprocedure('public.account_is_active()') is null then
    return;
  end if;
  foreach v_tab in array array['provider_time_off', 'provider_working_hours'] loop
    v_rel := format('public.%I', v_tab);
    foreach v_cmd in array array['insert', 'update', 'delete'] loop
      v_pol := v_tab || '_active_account_' || v_cmd;
      if (has_table_privilege('authenticated', v_rel, v_cmd)
          or (v_cmd <> 'delete' and has_any_column_privilege('authenticated', v_rel, v_cmd)))
         and not exists (select 1 from pg_policies
                          where schemaname = 'public' and tablename = v_tab and policyname = v_pol) then
        execute format('create policy %I on %s as restrictive for %s to authenticated %s',
          v_pol, v_rel, v_cmd,
          case v_cmd
            when 'insert' then 'with check (account_is_active())'
            when 'update' then 'using (account_is_active()) with check (account_is_active())'
            else 'using (account_is_active())'
          end);
      end if;
    end loop;
  end loop;
end $$;
