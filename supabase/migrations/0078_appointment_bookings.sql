-- =====================================================================
-- 0078 — clients book a time (slice 59b)
--
-- The second of slice 59's four migrations (spec/slices/59-appointments-
-- and-home-services.md, D1, D5, D6). 0077 let parceiros describe when and
-- how they work; this makes a booking of an appointment offering obey it.
--
-- An appointment offering is a capacity_slot service with a duration
-- (0077). For a booking of one:
--
--   1. its shape is the offering's (D6). bookings_set_shape derives
--      ends_at = starts_at + duration and copies the offering's buffer onto
--      the booking; the client sends only a start. Two new columns,
--      bookings.appointment and bookings.buffer_minutes, carry the shape,
--      frozen like blocks_calendar;
--   2. a client's request is refused, each under its own name, before the
--      notice period (bookings_notice), outside the opening hours of its
--      Luanda day (bookings_outside_hours), over time off
--      (bookings_time_off) or off a five-minute mark (bookings_minute).
--      Until 0079 gives home services an address, every client request
--      for an «em casa do cliente» offering is refused
--      (bookings_address_required);
--   3. a hold occupies [starts_at, ends_at + buffer): the capacity rule of
--      0053, counted by one function both the trigger and the visitors'
--      answer use (capacity_pool_ranges / capacity_pool_count);
--   4. a pending request answers before its start: requested and accepted
--      expire no later than starts_at (awaiting_payment keeps its 24 h);
--   5. visitors may ask three things, and learn only the answer:
--      service_is_free, service_free_slots, service_free_days (D5).
--
-- THE RLS TRAP (CLAUDE.md, "An empty result is not the same as no
-- constraint"). A client cannot read time off (0077), so a check run as
-- the client would find none and pass every request. The request trigger
-- stays INVOKER, so acting_as_end_user() sees the real caller, and asks a
-- SECURITY DEFINER helper, appointment_refusal(), for the answer.
-- tests/sql/78_appointment_bookings.sql asserts a client request over
-- time off IS refused.
--
-- SAFE BEFORE ITS DEPLOY.
--   * The request trigger acts only on client bookings that name an
--     offering; the 59a build never sends service_id. Every existing
--     service has no duration, so no booking it makes is an appointment.
--   * The new columns default to false / 0 (constant defaults: no rewrite,
--     no trigger fired, updated_at unchanged).
--   * With buffer 0, which every existing booking has, the capacity count
--     is the same window as before; the pool logic is 0053's, moved.
--   * Expiry changes only for appointments, which do not exist yet.
--   * The functions are new.
-- tests/migration-0078.sh rehearses it with the 59a build's writes.
-- =====================================================================

set local lock_timeout = '5s';

-- ---- 1. the shape columns (D6) ---------------------------------------------
alter table bookings
  add column appointment boolean not null default false,
  add column buffer_minutes integer not null default 0
    constraint bookings_buffer_minutes check (buffer_minutes between 0 and 240);

comment on column bookings.appointment is
  'A booking of an appointment offering (capacity_slot with a duration, 0077): its end is derived from the duration, and its request obeys opening hours, time off and notice. Set by bookings_set_shape from the offering; never by a writer.';
comment on column bookings.buffer_minutes is
  'Minutes after the booking that also count against capacity (the offering''s buffer when it was made; 0 for an occupied-time block). Set by bookings_set_shape; never by a writer.';

-- ---- 2. what an offering makes of a booking ---------------------------------
-- Who may read an offering's appointment rules through the two writer's
-- helpers below. They are granted to authenticated, because the triggers
-- run as the writer, so any signed-in account can also call them over RPC.
-- A stranger must learn from them only what it could learn by asking: the
-- rules of an active offering of a public parceiro (and, with
-- p_appointment, only of an appointment offering). The owner and
-- administrators read their own; a context with no signed-in user (the
-- service role, migrations, jobs; anon reaches the helpers only through
-- the gated public functions of section 7) is trusted, as
-- acting_as_end_user() already treats it in the triggers. Every writer the
-- triggers judge passes: a client's INSERT names an active offering of a
-- public parceiro, or is refused anyway (the insert policy,
-- bookings_service_inactive). Slice 59b review.
create or replace function appointment_rules_readable(p_service uuid, p_appointment boolean)
returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select auth.uid() is null
      or is_admin()
      or exists (select 1 from services s
                  where s.id = p_service
                    and (owns_provider(s.provider_id)
                         or (s.is_active
                             and provider_is_public(s.provider_id)
                             and (not p_appointment
                                  or (s.fulfilment_model = 'capacity_slot' and s.duration_minutes is not null)))))
$$;

revoke all on function appointment_rules_readable(uuid, boolean) from public, anon, authenticated, service_role;

-- Whether a booking of this offering is an appointment, how long it lasts,
-- the buffer after it and where the work happens. SECURITY DEFINER for the
-- reason booking_fulfilment (0053) is: the shape trigger runs as the
-- writer, whose RLS must not hide the offering. Not callable by visitors;
-- signed-in users need it because the triggers run as them. An offering of
-- another parceiro answers "not an appointment" (bookings_set_shape has
-- already refused it through booking_fulfilment), and so does one the
-- caller may not read (appointment_rules_readable): a hidden parceiro's or
-- a retired offering, asked by a stranger.
create or replace function booking_appointment_terms(p_provider uuid, p_service uuid,
                                                     out appointment boolean, out duration integer,
                                                     out buffer integer, out place text)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  appointment := false;
  duration := null;
  buffer := 0;
  place := null;
  if p_service is null or not appointment_rules_readable(p_service, false) then
    return;
  end if;
  select s.fulfilment_model = 'capacity_slot' and s.duration_minutes is not null,
         s.duration_minutes, s.buffer_minutes, s.service_place
    into appointment, duration, buffer, place
    from services s
   where s.id = p_service and s.provider_id = p_provider;
  if not found then
    appointment := false; duration := null; buffer := 0; place := null;
    return;
  end if;
  if not appointment then
    duration := null;
    buffer := 0;
  end if;
end $$;

revoke all on function booking_appointment_terms(uuid, uuid) from public, anon;
grant execute on function booking_appointment_terms(uuid, uuid) to authenticated, service_role;

-- Redefined from 0053. Same trigger (bookings_00_set_shape, first in
-- line). New: appointment and buffer_minutes come from the offering, kept
-- on an UPDATE that keeps the provider, offering and space (a later edit
-- of the offering never re-shapes a booking), and a new non-blocked
-- booking of an appointment offering gets its end from the duration,
-- whatever the writer sent. An occupied-time block (status blocked) keeps
-- the window the parceiro gave and carries no buffer: it says exactly
-- which time is taken.
create or replace function bookings_set_shape()
returns trigger language plpgsql as $$
declare
  v_model text;
  v_resource_provider uuid;
  v_appointment boolean;
  v_duration integer;
  v_buffer integer;
begin
  if tg_op = 'UPDATE'
     and new.provider_id is not distinct from old.provider_id
     and new.service_id is not distinct from old.service_id
     and new.resource_id is not distinct from old.resource_id then
    new.blocks_calendar := old.blocks_calendar;
    new.appointment := old.appointment;
    new.buffer_minutes := old.buffer_minutes;
    return new;
  end if;

  if not exists (select 1 from providers where id = new.provider_id) then
    raise exception 'unknown provider %', new.provider_id using errcode = 'foreign_key_violation';
  end if;

  select model into v_model from booking_fulfilment(new.provider_id, new.service_id);
  new.blocks_calendar := (v_model = 'exclusive_slot');

  select appointment, duration, buffer into v_appointment, v_duration, v_buffer
    from booking_appointment_terms(new.provider_id, new.service_id);
  new.appointment := v_appointment;
  new.buffer_minutes := case when v_appointment and new.status <> 'blocked' then v_buffer else 0 end;
  if tg_op = 'INSERT' and v_appointment and new.status <> 'blocked' then
    new.ends_at := new.starts_at + make_interval(mins => v_duration);
  end if;

  -- A client names an offering the supplier still sells. Read under the
  -- client's RLS, which shows only active services of public suppliers.
  if tg_op = 'INSERT' and new.service_id is not null and acting_as_end_user() and not is_admin()
     and not exists (select 1 from services where id = new.service_id and is_active) then
    raise exception 'service % is not offered', new.service_id
      using errcode = 'check_violation', constraint = 'bookings_service_inactive';
  end if;

  if new.blocks_calendar and new.resource_id is null then
    raise exception 'a booking of the whole date needs a space (provider %)', new.provider_id
      using errcode = 'check_violation', constraint = 'bookings_resource_required';
  end if;

  if not new.blocks_calendar and new.resource_id is not null then
    raise exception 'only a booking of the whole date takes a space (provider %)', new.provider_id
      using errcode = 'check_violation', constraint = 'bookings_resource_forbidden';
  end if;

  if new.resource_id is not null then
    select provider_id into v_resource_provider from resources where id = new.resource_id;
    if v_resource_provider is distinct from new.provider_id then
      raise exception 'resource % does not belong to provider %', new.resource_id, new.provider_id
        using errcode = 'check_violation', constraint = 'bookings_resource_provider';
    end if;
  end if;

  return new;
end $$;

-- ---- 3. what a request may ask for (D1, layer 1) ---------------------------
-- The name of the rule a request of this offering for [p_starts_at,
-- p_ends_at) breaks, or null. Read in Africa/Luanda ("at time zone"; no
-- +01:00 is assumed anywhere):
--
--   bookings_minute         the start is not on a five-minute mark;
--   bookings_notice         the start is inside the offering's notice;
--   bookings_outside_hours  the window does not lie inside one opening
--                           interval of its Luanda day: the offering's own
--                           hours if it has any, else the parceiro's; none
--                           at all refuses every time. The window may end
--                           at midnight (an interval closing 24:00), never
--                           after it;
--   bookings_time_off       the window overlaps time off of the parceiro
--                           or of this offering.
--
-- SECURITY DEFINER: time off is private (0077), and a client's RLS would
-- hide it (the trap named at the top). Granted to signed-in users because
-- the INVOKER trigger below calls it as the writer, never to visitors; it
-- returns only a rule's name for an offering and a window, which a signed-
-- in client learns anyway by asking, and only for an offering it could ask
-- for: for anything else (a hidden parceiro, a retired or legacy offering)
-- a stranger gets null (appointment_rules_readable). The buffer counts
-- against capacity, not against hours: the last client may end at closing
-- time.
create or replace function appointment_refusal(p_service uuid, p_starts_at timestamptz, p_ends_at timestamptz)
returns text
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_provider uuid;
  v_notice integer;
  v_local_start timestamp := p_starts_at at time zone 'Africa/Luanda';
  v_local_end timestamp := p_ends_at at time zone 'Africa/Luanda';
  v_day date;
  v_from integer;
  v_to integer;
  v_own boolean;
begin
  select s.provider_id, s.notice_minutes into v_provider, v_notice from services s where s.id = p_service;
  if not found or p_starts_at is null or p_ends_at is null
     or not appointment_rules_readable(p_service, true) then
    return null;
  end if;

  if date_trunc('minute', v_local_start) <> v_local_start
     or extract(minute from v_local_start)::int % 5 <> 0 then
    return 'bookings_minute';
  end if;

  if p_starts_at < now() + make_interval(mins => v_notice) then
    return 'bookings_notice';
  end if;

  v_day := v_local_start::date;
  v_from := (extract(epoch from v_local_start::time) / 60)::int;
  v_to := case
            when v_local_end::date = v_day then (extract(epoch from v_local_end::time) / 60)::int
            when v_local_end = (v_day + 1)::timestamp then 1440
            else null                       -- crosses midnight: no interval holds it
          end;
  v_own := exists (select 1 from provider_working_hours h where h.service_id = p_service);
  if v_to is null or not exists (
       select 1 from provider_working_hours h
        where h.provider_id = v_provider
          and (case when v_own then h.service_id = p_service else h.service_id is null end)
          and h.weekday = extract(isodow from v_day)::int
          and (extract(epoch from h.opens) / 60)::int <= v_from
          and (extract(epoch from h.closes) / 60)::int >= v_to) then
    return 'bookings_outside_hours';
  end if;

  if exists (select 1 from provider_time_off t
              where t.provider_id = v_provider
                and (t.service_id is null or t.service_id = p_service)
                and tstzrange(t.starts_at, t.ends_at) && tstzrange(p_starts_at, p_ends_at)) then
    return 'bookings_time_off';
  end if;

  return null;
end $$;

revoke all on function appointment_refusal(uuid, timestamptz, timestamptz) from public, anon;
grant execute on function appointment_refusal(uuid, timestamptz, timestamptz) to authenticated, service_role;

-- A client's request (status requested, inserted by the client) naming an
-- offering. INVOKER, so acting_as_end_user() sees the real caller (0031,
-- 0033). Administrators, the service role and migrations are exempt; so
-- is every parceiro's own occupied-time block (status blocked: walk-ins
-- happen at any hour). Only an INSERT is judged: a client cannot change a
-- booking's times or offering (bookings_guard_columns), so an UPDATE that
-- keeps them is never re-judged, and editing hours later leaves existing
-- bookings alone. Named to run right after bookings_00_set_shape (triggers
-- fire in name order), which has derived the end.
create or replace function bookings_guard_appointment_request()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_refusal text;
  v_place text;
begin
  if new.service_id is null or new.status <> 'requested' then
    return new;
  end if;
  if not acting_as_end_user() or is_admin() then
    return new;
  end if;
  -- Until 0079 gives home services an address, no client may ask for one
  -- (spec, "Rollout": the 59b build shows «em breve — peça um orçamento»).
  select place into v_place from booking_appointment_terms(new.provider_id, new.service_id);
  if v_place = 'at_client' then
    raise exception 'a home service needs the client''s address, which is not open yet'
      using errcode = 'check_violation', constraint = 'bookings_address_required';
  end if;
  if not new.appointment then
    return new;
  end if;
  v_refusal := appointment_refusal(new.service_id, new.starts_at, new.ends_at);
  if v_refusal is not null then
    raise exception 'that time cannot be requested (%)', v_refusal
      using errcode = 'check_violation', constraint = v_refusal;
  end if;
  return new;
end $$;

revoke all on function bookings_guard_appointment_request() from public, anon, authenticated;

create trigger bookings_01_guard_appointment_request
  before insert on bookings
  for each row execute function bookings_guard_appointment_request();

-- ---- 4. one count for the pool (D1 layer 2, D5) -----------------------------
-- The bookings that hold capacity in the pool of this offering (or of the
-- parceiro, p_service null) and whose occupied time [starts_at, ends_at +
-- buffer) overlaps [p_from, p_to). The pools are 0053's: an offering with
-- its own concurrency_limit is a pool of its own; everything else in
-- capacity_slot (bookings with no offering, offerings without a limit of
-- their own) shares the parceiro's. Whole-date bookings and on_request
-- offerings are in no pool.
--
-- The one definition both bookings_enforce_concurrency (what may be held)
-- and the visitors' functions (what is shown free) count with, so the two
-- cannot drift: the slice-56 resolver pattern applied a second time.
-- SECURITY DEFINER and callable by no session role: definer callers run
-- it as its owner.
create or replace function capacity_pool_ranges(p_provider uuid, p_service uuid,
                                                p_from timestamptz, p_to timestamptz, p_exclude uuid)
returns table (booking_id uuid, occupied tstzrange)
language sql stable security definer set search_path = public, pg_temp as $$
  with own as (
    select s.id from services s
     where p_service is not null and s.id = p_service and s.provider_id = p_provider
       and s.concurrency_limit is not null
  )
  select b.id, tstzrange(b.starts_at, b.ends_at + make_interval(mins => b.buffer_minutes))
    from bookings b
   where b.provider_id = p_provider
     and b.id is distinct from p_exclude
     and not b.blocks_calendar
     and b.status = any (booking_occupying_statuses())
     and b.starts_at < p_to
     and tstzrange(b.starts_at, b.ends_at + make_interval(mins => b.buffer_minutes)) && tstzrange(p_from, p_to)
     and case
           when exists (select 1 from own) then b.service_id = (select id from own)
           else b.service_id is null
                or exists (select 1 from services s
                            where s.id = b.service_id and s.fulfilment_model = 'capacity_slot'
                              and s.concurrency_limit is null)
         end
$$;

create or replace function capacity_pool_count(p_provider uuid, p_service uuid,
                                               p_from timestamptz, p_to timestamptz, p_exclude uuid)
returns integer
language sql stable security definer set search_path = public, pg_temp as $$
  select count(*)::int from capacity_pool_ranges(p_provider, p_service, p_from, p_to, p_exclude)
$$;

revoke all on function capacity_pool_ranges(uuid, uuid, timestamptz, timestamptz, uuid)
  from public, anon, authenticated, service_role;
revoke all on function capacity_pool_count(uuid, uuid, timestamptz, timestamptz, uuid)
  from public, anon, authenticated, service_role;

-- Redefined from 0053. The same rule, the same lock, the same 23P01 under
-- bookings_service_capacity; the count is capacity_pool_count's, over the
-- occupied time [starts_at, ends_at + buffer). With buffer 0, every
-- existing booking's case, the window is exactly the old one.
create or replace function bookings_enforce_concurrency()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_model text;
  v_limit integer;
begin
  if not (new.status = any (booking_occupying_statuses())) then
    return new;
  end if;
  if tg_op = 'UPDATE'
     and old.status = any (booking_occupying_statuses())
     and new.starts_at = old.starts_at and new.ends_at = old.ends_at
     and new.buffer_minutes = old.buffer_minutes
     and new.provider_id = old.provider_id
     and new.service_id is not distinct from old.service_id
     and new.resource_id is not distinct from old.resource_id
     and new.blocks_calendar = old.blocks_calendar then
    return new;                         -- already holds its place, the same way
  end if;
  if new.blocks_calendar then
    return new;                         -- whole date: the exclusion constraint decides
  end if;

  select model, capacity into v_model, v_limit from booking_fulfilment(new.provider_id, new.service_id);
  if v_model <> 'capacity_slot' then
    return new;                         -- on_request: holds nothing
  end if;

  perform pg_advisory_xact_lock(hashtextextended(new.provider_id::text, 0));

  if capacity_pool_count(new.provider_id, new.service_id, new.starts_at,
                         new.ends_at + make_interval(mins => new.buffer_minutes), new.id) >= v_limit then
    raise exception 'at capacity (% at once) for that window', v_limit
      using errcode = '23P01', constraint = 'bookings_service_capacity';
  end if;

  return new;
end $$;

-- ---- 5. a pending request answers before its start (D6) --------------------
-- Redefined from 0021. For an appointment, requested and accepted expire no
-- later than the start: a request made at 09:00 for 15:00 must not stay
-- «Pedido» until the day after tomorrow. awaiting_payment keeps its 24 h
-- (home services are often paid after the work). Everything else, venue
-- holds included, is unchanged.
create or replace function bookings_guard_transition()
returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' and new.status is distinct from old.status then
    if not booking_can_transition(old.status, new.status) then
      raise exception 'illegal booking transition % -> %', old.status, new.status
        using errcode = 'check_violation';
    end if;
  end if;

  if tg_op = 'INSERT' or new.status is distinct from old.status then
    new.expires_at := now() + booking_hold_window(new.status);
    if new.appointment and new.status in ('requested', 'accepted') then
      new.expires_at := least(new.expires_at, greatest(now(), new.starts_at));
    end if;
  end if;

  return new;
end $$;

-- ---- 6. the shape is not a writer's to edit ---------------------------------
-- Redefined from 0035 with the two shape columns (bookings_set_shape keeps
-- them anyway; this names the refusal for an end user who tries).
create or replace function bookings_guard_columns()
returns trigger language plpgsql as $$
declare
  v_setting_terms boolean;
begin
  if not acting_as_end_user() or is_admin() then
    return new;
  end if;

  -- The one moment terms may be written: the supplier asking for payment
  -- (or confirming a booking that has no payment step).
  v_setting_terms := old.status = 'accepted'
    and new.status in ('awaiting_payment', 'confirmed')
    and owns_provider(old.provider_id);

  if new.provider_id     is distinct from old.provider_id
     or new.client_id    is distinct from old.client_id
     or new.resource_id  is distinct from old.resource_id
     or new.service_id   is distinct from old.service_id
     or new.starts_at    is distinct from old.starts_at
     or new.ends_at      is distinct from old.ends_at
     or new.party_size   is distinct from old.party_size
     or new.currency     is distinct from old.currency
     or new.policy_snapshot is distinct from old.policy_snapshot
     or new.created_at   is distinct from old.created_at
     or new.appointment  is distinct from old.appointment
     or new.buffer_minutes is distinct from old.buffer_minutes
     or (new.expires_at is distinct from old.expires_at and new.status is not distinct from old.status)
     or (not v_setting_terms and (
           new.total_minor          is distinct from old.total_minor
        or new.deposit_minor        is distinct from old.deposit_minor
        or new.payment_instructions is distinct from old.payment_instructions))
  then
    raise exception 'a booking''s terms may not be edited, only moved through its states'
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end $$;

-- ---- 7. what visitors may know (D5) -----------------------------------------
-- How far ahead free times are shown and asked about: today + 60 Luanda
-- days (an owner default, spec "What the owner and the lawyer must add").
create or replace function appointment_horizon_days()
returns integer language sql immutable as $$ select 60 $$;

-- The appointment offering behind a visitor's question: active, an
-- appointment (capacity_slot with a duration), of a public parceiro. No
-- row for anything else, so every public function answers alike for an
-- unknown, retired, non-appointment or hidden offering. With the pool's
-- limit, read the way bookings_enforce_concurrency reads it.
create or replace function appointment_offering(p_service uuid)
returns table (provider_id uuid, duration integer, buffer integer, notice integer, step integer, capacity integer)
language sql stable security definer set search_path = public, pg_temp as $$
  select s.provider_id, s.duration_minutes, s.buffer_minutes, s.notice_minutes, s.slot_step_minutes,
         (select f.capacity from booking_fulfilment(s.provider_id, s.id) f)
    from services s
   where s.id = p_service
     and s.is_active
     and s.fulfilment_model = 'capacity_slot'
     and s.duration_minutes is not null
     and provider_is_public(s.provider_id)
$$;

revoke all on function appointment_offering(uuid) from public, anon, authenticated, service_role;

-- Whether a request for that start would pass every request rule (D1
-- layer 1) AND a hold would fit the pool now. Any start from now + notice
-- up to the horizon's last Luanda day. False, never an error, for
-- anything else: a visitor cannot tell "full" from "closed" from "time off".
create or replace function service_is_free(p_service uuid, p_starts_at timestamptz)
returns boolean
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  o record;
  v_ends timestamptz;
begin
  select * into o from appointment_offering(p_service);
  if not found or p_starts_at is null
     or (p_starts_at at time zone 'Africa/Luanda')::date
        > (now() at time zone 'Africa/Luanda')::date + appointment_horizon_days() then
    return false;
  end if;
  v_ends := p_starts_at + make_interval(mins => o.duration);
  if appointment_refusal(p_service, p_starts_at, v_ends) is not null then
    return false;
  end if;
  return capacity_pool_count(o.provider_id, p_service, p_starts_at,
                             v_ends + make_interval(mins => o.buffer), null) < o.capacity;
end $$;

-- The free starts between two Luanda days, set-based: candidate starts on
-- the offering's step grid inside each opening interval (its own hours, or
-- the parceiro's), minus those inside the notice, those overlapping time
-- off, and those whose occupied time meets as many pool bookings as the
-- pool takes. One pass over the pool's bookings for the whole span, not
-- one service_is_free per slot. Every candidate it keeps passes
-- service_is_free (tests/sql/78_appointment_bookings.sql checks it).
-- Internal: the two public functions below bound it.
create or replace function appointment_free_starts(p_service uuid, p_from date, p_to date)
returns setof timestamptz
language sql stable security definer set search_path = public, pg_temp as $$
  with o as materialized (select * from appointment_offering(p_service)),
  span as (
    select (p_from::timestamp at time zone 'Africa/Luanda') as lo,
           ((p_to + 2)::timestamp at time zone 'Africa/Luanda') as hi
  ),
  own as (select exists (select 1 from provider_working_hours h where h.service_id = p_service) as has),
  intervals as (
    select d::date as day,
           (extract(epoch from h.opens) / 60)::int as opens,
           (extract(epoch from h.closes) / 60)::int as closes
      from o, own, generate_series(p_from, p_to, interval '1 day') d, provider_working_hours h
     where h.provider_id = o.provider_id
       and (case when own.has then h.service_id = p_service else h.service_id is null end)
       and h.weekday = extract(isodow from d)::int
  ),
  candidates as materialized (
    select c.day, c.starts_at,
           tstzrange(c.starts_at, c.starts_at + make_interval(mins => o.duration)) as window,
           tstzrange(c.starts_at, c.starts_at + make_interval(mins => o.duration + o.buffer)) as occupied
      from o, lateral (
        select i.day, ((i.day + make_interval(mins => m))::timestamp at time zone 'Africa/Luanda') as starts_at
          from intervals i, generate_series(i.opens, i.closes - o.duration, o.step) m
      ) c
     where c.starts_at >= now() + make_interval(mins => o.notice)
  ),
  time_off as materialized (
    select tstzrange(t.starts_at, t.ends_at) as period
      from o, span, provider_time_off t
     where t.provider_id = o.provider_id
       and (t.service_id is null or t.service_id = p_service)
       and t.starts_at < span.hi and t.ends_at > span.lo
  ),
  -- The pool's bookings for the span, once, under each Luanda day they
  -- touch, so each candidate meets only those of its own day, plus those
  -- that begin the next day (its buffer may run past midnight): each
  -- booking is counted once.
  pool as materialized (
    select r.occupied, d::date as day, (lower(r.occupied) at time zone 'Africa/Luanda')::date as first_day
      from o, span, capacity_pool_ranges(o.provider_id, p_service, span.lo, span.hi, null) r,
           generate_series((lower(r.occupied) at time zone 'Africa/Luanda')::date,
                           (upper(r.occupied) at time zone 'Africa/Luanda')::date, interval '1 day') d
  )
  select c.starts_at
    from candidates c cross join o
   where not exists (select 1 from time_off t where t.period && c.window)
     and (select count(*) from pool p
           where (p.day = c.day or (p.day = c.day + 1 and p.first_day = c.day + 1))
             and p.occupied && c.occupied) < o.capacity
   order by c.starts_at
$$;

revoke all on function appointment_free_starts(uuid, date, date) from public, anon, authenticated, service_role;

-- The free start times of one Luanda day, from today to the horizon; at
-- most 96 (a 15-minute grid over a whole day; a 10-minute one is cut).
create or replace function service_free_slots(p_service uuid, p_day date)
returns setof timestamptz
language sql stable security definer set search_path = public, pg_temp as $$
  select s from appointment_free_starts(p_service, p_day, p_day) s
   where p_day between (now() at time zone 'Africa/Luanda')::date
                   and (now() at time zone 'Africa/Luanda')::date + appointment_horizon_days()
   order by s
   limit 96
$$;

-- The days of [p_from, p_from + p_days) with at least one free start; at
-- most 35 days asked at once (a month grid), never before today nor past
-- the horizon. Nothing for p_days outside 1..35.
create or replace function service_free_days(p_service uuid, p_from date, p_days integer)
returns setof date
language sql stable security definer set search_path = public, pg_temp as $$
  with b as (
    select greatest(p_from, (now() at time zone 'Africa/Luanda')::date) as first,
           least(p_from + p_days - 1,
                 (now() at time zone 'Africa/Luanda')::date + appointment_horizon_days()) as last
     where p_days between 1 and 35
  )
  select distinct (s at time zone 'Africa/Luanda')::date
    from b, appointment_free_starts(p_service, b.first, b.last) s
   where b.first <= b.last
   order by 1
$$;

revoke all on function service_is_free(uuid, timestamptz) from public;
revoke all on function service_free_slots(uuid, date) from public;
revoke all on function service_free_days(uuid, date, integer) from public;
grant execute on function service_is_free(uuid, timestamptz) to anon, authenticated, service_role;
grant execute on function service_free_slots(uuid, date) to anon, authenticated, service_role;
grant execute on function service_free_days(uuid, date, integer) to anon, authenticated, service_role;
