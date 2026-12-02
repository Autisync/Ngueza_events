-- =====================================================================
-- 0053 — each offering decides how it is booked (slice 56)
--
-- Until now the SUPPLIER decided: providers.supplier_type 'venue' meant
-- every booking takes the whole date of a space (the exclusion constraint
-- bookings_no_double_booking), 'service' meant time windows that may
-- overlap up to providers.concurrency_limit (bookings_enforce_concurrency).
-- A salão that also sells photography, a cleaner with two teams, a tutor,
-- a plumber who quotes first: one switch per supplier cannot say that.
--
-- services.fulfilment_model now says it per offering:
--
--   exclusive_slot  the whole slot of a space; the exclusion constraint
--   capacity_slot   time windows, at most N at once. With its own
--                   services.concurrency_limit it is a pool of its own;
--                   without one it shares the supplier's limit with the
--                   supplier's other such offerings
--   on_request      agreed case by case (quotes); a booking on it holds
--                   nothing and counts against no capacity
--
-- What does not change:
--   * a booking with no service (every booking the app makes today, every
--     'blocked' date, every test fixture) behaves exactly as before: the
--     supplier's type decides. tests/sql/01_constraint.sql and
--     tests/concurrency.sh are unchanged and must stay green;
--   * providers.supplier_type stays, frozen for suppliers (0047), as the
--     fallback and for the readers that still use it;
--   * existing services take their supplier's behaviour (venue ->
--     exclusive_slot, service -> capacity_slot), so no live booking changes
--     shape. Re-categorising a service is a decision for an administrator,
--     not for this migration (scripts/audit-provider-columns.sql §4).
--
-- Order (the plan's rule: backfill BEFORE the booking triggers switch):
--   1. columns, nullable; 2. backfill; 3. NOT NULL; 4. default and guard
--   triggers on services; 5. the resolver; 6. the booking triggers.
--
-- Expand-only: the build running today never sends a service_id and never
-- writes these columns, so it keeps working with this applied. A person
-- applies it to live (CLAUDE.md), before the slice-56 build deploys.
-- =====================================================================

set local lock_timeout = '5s';

-- ---- 1-3. the columns, backfilled from the supplier ----------------------
alter table services
  add column fulfilment_model text
    check (fulfilment_model in ('exclusive_slot', 'capacity_slot', 'on_request')),
  add column concurrency_limit integer check (concurrency_limit >= 1);

comment on column services.fulfilment_model is
  'How a booking of this offering behaves. exclusive_slot: the whole slot of a space '
  '(bookings_no_double_booking). capacity_slot: overlapping windows up to the capacity. '
  'on_request: agreed case by case; holds nothing. Set by an administrator.';
comment on column services.concurrency_limit is
  'capacity_slot only: bookings of this offering at once, as a pool of its own. Null: it '
  'shares the supplier''s concurrency_limit with the supplier''s other offerings without one.';

-- Not an edit by anyone: keep each service's real updated_at.
alter table services disable trigger services_updated_at;
update services s
   set fulfilment_model = case p.supplier_type when 'venue' then 'exclusive_slot' else 'capacity_slot' end
  from providers p
 where p.id = s.provider_id and s.fulfilment_model is null;
alter table services enable trigger services_updated_at;

alter table services alter column fulfilment_model set not null;

-- ---- 4. who sets them ----------------------------------------------------
-- A new service takes its supplier's behaviour unless the writer says
-- otherwise: the app, the seeds and today's build insert without the
-- column. Named to sort first among the BEFORE triggers on services.
create or replace function services_00_set_fulfilment()
returns trigger language plpgsql as $$
begin
  if new.fulfilment_model is null then
    select case p.supplier_type when 'venue' then 'exclusive_slot' else 'capacity_slot' end
      into new.fulfilment_model
      from providers p where p.id = new.provider_id;
  end if;
  return new;
end $$;

create trigger services_00_set_fulfilment
  before insert on services
  for each row execute function services_00_set_fulfilment();

-- How an offering is booked is not the supplier's to change: a service set
-- to on_request, or to 999 at once, would escape the double-booking rules,
-- the same hole 0047 closed on providers. A trigger, not a column REVOKE:
-- under the table-level grant a column revoke is a no-op.
create or replace function services_guard_fulfilment()
returns trigger language plpgsql as $$
declare
  v_default text;
begin
  if not acting_as_end_user() then
    return new;
  end if;
  -- Even an administrator cannot change how an offering is booked while
  -- bookings of it are open: they were made under the old rule, and the
  -- capacity check would judge them by the new one (a capacity booking
  -- whose offering became "whole date" holds no space and would escape
  -- every limit). Retire the offering and create another instead.
  if tg_op = 'UPDATE' and new.fulfilment_model is distinct from old.fulfilment_model
     and exists (select 1 from bookings b
                  where b.service_id = new.id
                    and b.status in ('requested', 'accepted', 'awaiting_payment', 'confirmed', 'blocked')
                    and b.ends_at > now()) then
    raise exception 'offering % has open bookings; its booking model cannot change', new.id
      using errcode = 'check_violation', constraint = 'services_fulfilment_in_use';
  end if;
  if is_admin() then
    return new;
  end if;
  if tg_op = 'UPDATE' then
    if new.fulfilment_model is distinct from old.fulfilment_model
       or new.concurrency_limit is distinct from old.concurrency_limit then
      raise exception 'how an offering is booked is not the supplier''s to change'
        using errcode = 'insufficient_privilege';
    end if;
    -- Moving an offering to another business the same person owns would
    -- carry its model there: a time-slot service on a venue lets clients
    -- book the salão without taking the space.
    if new.provider_id is distinct from old.provider_id then
      raise exception 'an offering stays with the business it was created for'
        using errcode = 'insufficient_privilege';
    end if;
    return new;
  end if;
  select case p.supplier_type when 'venue' then 'exclusive_slot' else 'capacity_slot' end
    into v_default from providers p where p.id = new.provider_id;
  if new.fulfilment_model is distinct from v_default or new.concurrency_limit is not null then
    raise exception 'a new offering starts with its supplier''s booking behaviour'
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end $$;

create trigger services_guard_fulfilment
  before insert or update on services
  for each row execute function services_guard_fulfilment();

-- Recorded, like the price (0050): it decides whether a date is taken.
drop trigger services_audit on services;
create trigger services_audit
  after update on services
  for each row execute function audit_changes('service', 'price_mode', 'price_minor', 'price_max_minor',
                                              'price_unit', 'is_active', 'fulfilment_model',
                                              'concurrency_limit');

-- ---- 5. one resolver for both booking triggers -----------------------------
-- How a booking of this provider (and offering, if named) behaves, and its
-- capacity. Both triggers call it, so they cannot disagree (0031 kept two
-- copies "belt and braces"; this is one source instead).
--
-- SECURITY DEFINER: a client's RLS must not hide an inactive service or a
-- row of another supplier and make the booking fall back silently. Not
-- callable by visitors (tests/sql/06_function_grants.sql); signed-in users
-- need it because the shape trigger runs as them.
create or replace function booking_fulfilment(p_provider uuid, p_service uuid,
                                              out model text, out capacity integer)
language plpgsql stable security definer set search_path = public as $$
begin
  if p_service is null then
    select case p.supplier_type when 'venue' then 'exclusive_slot' else 'capacity_slot' end,
           p.concurrency_limit
      into model, capacity
      from providers p where p.id = p_provider;
    return;
  end if;
  select s.fulfilment_model, coalesce(s.concurrency_limit, p.concurrency_limit)
    into model, capacity
    from services s join providers p on p.id = s.provider_id
   where s.id = p_service and s.provider_id = p_provider;
  if not found then
    raise exception 'service % does not belong to provider %', p_service, p_provider
      using errcode = 'check_violation', constraint = 'bookings_service_provider';
  end if;
end $$;

revoke all on function booking_fulfilment(uuid, uuid) from public, anon;
grant execute on function booking_fulfilment(uuid, uuid) to authenticated, service_role;

-- ---- 6. the booking triggers read it -------------------------------------
-- Redefined from 0006. Same trigger (bookings_00_set_shape, first in line),
-- same errors, now each with a constraint name the app maps.
--
-- On an UPDATE that keeps the provider, the offering and the space, the
-- shape stays as it was: an administrator changing a service's model later
-- must not re-shape bookings already made (a held date that stops blocking,
-- or a sweep that fails on a booking that no longer "fits").
create or replace function bookings_set_shape()
returns trigger language plpgsql as $$
declare
  v_model text;
  v_resource_provider uuid;
begin
  if tg_op = 'UPDATE'
     and new.provider_id is not distinct from old.provider_id
     and new.service_id is not distinct from old.service_id
     and new.resource_id is not distinct from old.resource_id then
    new.blocks_calendar := old.blocks_calendar;
    return new;
  end if;

  if not exists (select 1 from providers where id = new.provider_id) then
    raise exception 'unknown provider %', new.provider_id using errcode = 'foreign_key_violation';
  end if;

  select model into v_model from booking_fulfilment(new.provider_id, new.service_id);
  new.blocks_calendar := (v_model = 'exclusive_slot');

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

-- Redefined from 0031. Now SECURITY DEFINER: the count must see every
-- booking, whoever is writing (today only suppliers and administrators
-- write an occupying status, so RLS happened to show them all; a later
-- definer path for clients would not have).
--
-- capacity_slot only, in two kinds of pool, each counted symmetrically
-- (every member counts exactly the other members of its own pool):
--
--   * an offering with its own concurrency_limit ("três equipas") is a
--     pool of its own;
--   * everything else, bookings with no service and capacity offerings
--     without a limit of their own, shares the supplier's pool, at the
--     supplier's concurrency_limit. A one-person DJ with two services
--     still does one booking at a time.
--
-- Whole-date bookings (blocks_calendar) and on_request offerings are in no
-- pool. The advisory lock stays per supplier, as tests/concurrency.sh
-- measures.
--
-- Checked when a booking starts to hold (enters an occupying status) or
-- moves (new window, service or supplier). A booking that already holds is
-- not re-judged by a later, unrelated update (a proof of payment, a
-- confirmation), nor by a limit an administrator lowered afterwards.
create or replace function bookings_enforce_concurrency()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_model text;
  v_limit integer;
  v_count integer;
  v_own   uuid;                         -- the offering, when it is a pool of its own
begin
  if not (new.status = any (booking_occupying_statuses())) then
    return new;
  end if;
  if tg_op = 'UPDATE'
     and old.status = any (booking_occupying_statuses())
     and new.starts_at = old.starts_at and new.ends_at = old.ends_at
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
  if new.service_id is not null then
    select s.id into v_own from services s where s.id = new.service_id and s.concurrency_limit is not null;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(new.provider_id::text, 0));

  select count(*) into v_count
    from bookings b
   where b.provider_id = new.provider_id
     and b.id <> new.id
     and not b.blocks_calendar
     and b.status = any (booking_occupying_statuses())
     and tstzrange(b.starts_at, b.ends_at) && tstzrange(new.starts_at, new.ends_at)
     and case
           when v_own is not null then b.service_id = v_own
           else b.service_id is null
                or exists (select 1 from services s
                            where s.id = b.service_id and s.fulfilment_model = 'capacity_slot'
                              and s.concurrency_limit is null)
         end;

  if v_count >= v_limit then
    raise exception 'at capacity (% at once) for that window', v_limit
      using errcode = '23P01', constraint = 'bookings_service_capacity';
  end if;

  return new;
end $$;

-- Redefined from 0033 with a constraint name, so "that space is held"
-- and "that time is full" read differently to the person who hit them.
create or replace function bookings_guard_held_date()
returns trigger language plpgsql as $$
begin
  if new.status = 'accepted' and old.status = 'requested'
     and new.resource_id is not null
     and not resource_is_free(new.resource_id, new.starts_at, new.ends_at) then
    raise exception 'that date is already held for this space'
      using errcode = 'exclusion_violation', constraint = 'bookings_held_date';
  end if;
  return new;
end $$;
