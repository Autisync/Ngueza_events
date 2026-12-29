-- =====================================================================
-- 0079 — home services: the client's address (slice 59c)
--
-- The third of slice 59's four migrations (spec/slices/59-appointments-
-- and-home-services.md, D9, the address parts of D7 and D11). A cleaner,
-- a plumber or an at-home hairdresser needs the client's street. That
-- street is personal data, and bookings are never deleted (booking_events
-- is append-only, §38), so it does not go on the booking row:
--
--   1. booking_addresses: one row per «em casa do cliente» booking, written
--      once by the client in the same transaction as the request, in a
--      município the parceiro serves (provider_serves_zone, slice 55);
--   2. a request for a home service without one is refused at commit
--      (bookings_address_required, now a deferred constraint trigger);
--      while platform_switches.home_visits_open is off every such request
--      is still refused, at once, under the same name (59b's rule);
--   3. the client reads their own row; the parceiro only through
--      booking_service_address(): the município always, the street from
--      acceptance until 7 days after the service, never after a refusal
--      or a cancellation; administrators always;
--   4. erased: purge_booking_addresses() deletes a row 30 days
--      (booking_address_retention()) after the service, or after the
--      booking was refused, expired or cancelled, unless a help request
--      about it is open; and an account set to 'deleted' loses its rows
--      at once. The booking, its events and its money records stay.
--
-- Never copied elsewhere: no audit trigger on the table, and nothing that
-- writes notifications, emails or booking_events reads it (they may name
-- the município, never the street).
--
-- SAFE BEFORE ITS DEPLOY.
--   * The 59b build never offers a home service (its form says «em breve
--     — peça um orçamento»), and its free-window «Serviço» select leaves
--     home services out; a hand-made request for one is refused as before
--     while home_visits_open is off, which it is on live until the
--     Privacidade update is published (spec, "Rollout" 4).
--   * The request trigger changes only for «em casa do cliente» offerings;
--     every other request is judged exactly as in 0078.
--   * The new table starts empty; the functions are new.
-- tests/migration-0079.sh rehearses it with the 59b build's writes.
-- =====================================================================

set local lock_timeout = '5s';

-- ---- 1. how long an address is kept ----------------------------------------
-- One number, read by the purge and quoted by the Privacidade text the
-- lawyer writes (owner decision: 30 days; the owner may change it here).
create or replace function booking_address_retention()
returns interval language sql immutable set search_path = public, pg_temp as $$
  select interval '30 days'
$$;

revoke all on function booking_address_retention() from public, anon;
grant execute on function booking_address_retention() to authenticated, service_role;

-- ---- 2. the table (D9) -------------------------------------------------------
create table booking_addresses (
  booking_id      uuid primary key references bookings(id) on delete cascade,
  client_id       uuid not null references profiles(id) on delete cascade,
  location_id     uuid not null references locations(id) on delete restrict,
  address_line    text not null
                    constraint booking_addresses_address_line
                    check (char_length(btrim(address_line)) between 5 and 300),
  reference_point text
                    constraint booking_addresses_reference_point
                    check (reference_point is null or char_length(reference_point) <= 200),
  access_notes    text
                    constraint booking_addresses_access_notes
                    check (access_notes is null or char_length(access_notes) <= 500),
  created_at      timestamptz not null default now()
);

-- Account erasure deletes by client.
create index booking_addresses_client_idx on booking_addresses (client_id);

comment on table booking_addresses is
  'The client''s address for one «em casa do cliente» booking (0079, slice 59c). Written once by the client with the request; '
  'the parceiro reads it only through booking_service_address(). Deleted by purge_booking_addresses() and on account erasure; never copied.';
comment on column booking_addresses.location_id is
  'The município (locations.level = municipality), one the parceiro serves (provider_serves_zone).';
comment on column booking_addresses.reference_point is
  '«Ponto de referência»: how addresses work in Luanda.';

-- Who may write, asked first and as the caller (review of 59c). Postgres
-- runs BEFORE ROW triggers before it checks the insert policy, so the
-- definer guard below would otherwise answer anyone signed in, with a
-- different refusal at each step, about a booking RLS hides from them:
-- whether it exists, who its client is, whether it is a home service,
-- which municípios its parceiro serves. A signed-in caller gets one
-- answer, the policy's own, unless the address is in their own name for a
-- booking they can see as its client. INVOKER, so acting_as_end_user()
-- sees the real caller and the bookings read is under their RLS: it learns
-- nothing they could not read. The service role and migrations are
-- exempt; administrators have no insert policy, so RLS refuses them.
create or replace function booking_addresses_check_caller()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if not acting_as_end_user() then
    return new;
  end if;
  if new.client_id is distinct from auth.uid()
     or not exists (select 1 from bookings b
                     where b.id = new.booking_id and b.client_id = auth.uid()) then
    raise exception 'new row violates row-level security policy for table "booking_addresses"'
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end $$;

revoke all on function booking_addresses_check_caller() from public, anon, authenticated;

-- Fires before the guard (triggers fire in name order).
create trigger booking_addresses_00_caller
  before insert on booking_addresses
  for each row execute function booking_addresses_check_caller();

-- What an address must be, checked as its owner so the client's RLS
-- cannot hide what it is checked against (the parceiro's areas, the
-- offering): the booking's own client; an account that is not deleted; a
-- booking of an «em casa do cliente» offering; an active município; one
-- the parceiro serves, by the slice-55 rule search and quotes use (either
-- side may contain the other).
--
-- The client's profile is read FOR SHARE (review of 59c). Account erasure
-- (profiles_erase_booking_addresses, below) deletes by client under its own
-- snapshot, so without a lock an address from a request still in flight
-- would commit after the erasure and stay on a deleted account until the
-- purge. FOR SHARE conflicts with the erasure's update of status: if the
-- erasure comes first, this waits for it, then reads 'deleted' and
-- refuses; if this comes first, the erasure waits for the request to
-- commit, and its delete (a new statement, a new snapshot) sees the
-- address and takes it.
create or replace function booking_addresses_guard()
returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_client uuid;
  v_provider uuid;
  v_provider_location uuid;
  v_place text;
  v_status text;
begin
  select pr.status into v_status from profiles pr where pr.id = new.client_id for share;
  if v_status = 'deleted' then
    raise exception 'a deleted account gives no address'
      using errcode = 'insufficient_privilege';
  end if;
  select b.client_id, b.provider_id, p.location_id, s.service_place
    into v_client, v_provider, v_provider_location, v_place
    from bookings b
    join providers p on p.id = b.provider_id
    left join services s on s.id = b.service_id
   where b.id = new.booking_id;
  if not found then
    raise exception 'unknown booking %', new.booking_id using errcode = 'foreign_key_violation';
  end if;
  if v_client is distinct from new.client_id then
    raise exception 'an address belongs to the booking''s client'
      using errcode = 'check_violation', constraint = 'booking_addresses_client';
  end if;
  if v_place is distinct from 'at_client' then
    raise exception 'only a home service takes the client''s address'
      using errcode = 'check_violation', constraint = 'booking_addresses_home_only';
  end if;
  if not exists (select 1 from locations l
                  where l.id = new.location_id and l.is_active and l.level = 'municipality') then
    raise exception 'an address names an active município'
      using errcode = 'check_violation', constraint = 'booking_addresses_location';
  end if;
  if not provider_serves_zone(v_provider, v_provider_location, new.location_id) then
    raise exception 'the parceiro does not serve that município'
      using errcode = 'check_violation', constraint = 'booking_address_outside_area';
  end if;
  new.created_at := now();
  return new;
end $$;

revoke all on function booking_addresses_guard() from public, anon, authenticated;

create trigger booking_addresses_guard
  before insert on booking_addresses
  for each row execute function booking_addresses_guard();

alter table booking_addresses enable row level security;

-- The client reads their own. Nobody else has a SELECT policy: the
-- parceiro and administrators read through booking_service_address().
create policy booking_addresses_client_read on booking_addresses
  for select to authenticated using (client_id = auth.uid());

-- Written once, by the client, for their own request, in the transaction
-- that made it: created_at is the transaction's now() only for a booking
-- inserted by this very transaction. A client who got the street wrong
-- cancels and asks again (the address is part of what the parceiro
-- accepted). No UPDATE or DELETE for any session role.
create policy booking_addresses_client_insert on booking_addresses
  for insert to authenticated with check (
    client_id = auth.uid()
    and exists (select 1 from bookings b
                 where b.id = booking_id
                   and b.client_id = auth.uid()
                   and b.status = 'requested'
                   and b.created_at = now())
  );

revoke all on booking_addresses from anon, authenticated;
grant select, insert on booking_addresses to authenticated;
grant all on booking_addresses to service_role;

-- ---- 3. a home service is asked for with an address ---------------------------
-- Redefined from 0078. One change: an «em casa do cliente» offering is
-- refused at once only while home_visits_open is off (the message says it
-- is not open yet). While it is on, the request goes on to the appointment
-- rules, and bookings_address_required (below) asks for the address at
-- commit. Everything else is 0078's.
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
  select place into v_place from booking_appointment_terms(new.provider_id, new.service_id);
  if v_place = 'at_client' and not home_visits_open() then
    raise exception 'home services are not open yet (ainda não disponível)'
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

-- At commit: a client's request naming an «em casa do cliente» offering
-- has its address. INVOKER, so acting_as_end_user() sees the real caller,
-- as the request trigger does; the client reads their own address under
-- RLS (the guard made its client_id the booking's, and the insert policy
-- made the booking's the caller). Administrators, the service role and
-- migrations are exempt, as they are from every request rule. Deferred,
-- because the booking must exist before its address can reference it:
-- lib/booking.ts requestBooking inserts both in one transaction.
create or replace function bookings_require_address()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_place text;
begin
  if new.service_id is null or new.status <> 'requested' or new.client_id is null then
    return null;
  end if;
  if not acting_as_end_user() or is_admin() then
    return null;
  end if;
  select place into v_place from booking_appointment_terms(new.provider_id, new.service_id);
  if v_place is distinct from 'at_client' then
    return null;
  end if;
  if not exists (select 1 from booking_addresses a where a.booking_id = new.id) then
    raise exception 'a home service needs the client''s address'
      using errcode = 'check_violation', constraint = 'bookings_address_required';
  end if;
  return null;
end $$;

revoke all on function bookings_require_address() from public, anon, authenticated;

create constraint trigger bookings_address_required
  after insert on bookings
  deferrable initially deferred
  for each row execute function bookings_require_address();

-- ---- 4. who reads it ------------------------------------------------------------
-- The parceiro of the booking: the município always (whether it is in
-- their area is what a request asks them to decide); the street, reference
-- point and access notes while the booking is accepted, awaiting payment or
-- confirmed, and for 7 days after its end once completed or a no-show (to
-- find the door for a late dispute). Never after a refusal, an expiry,
-- "unavailable" or a cancellation. Stricter than booking_client_contact
-- (0034), which stays shared after any acceptance: an address is a door,
-- not a phone number. Administrators get everything, for help requests and
-- disputes. Anyone else, the booking's client included (they read their
-- own row), gets no row. Not callable by visitors.
create or replace function booking_service_address(p_booking uuid)
returns table (location_name text, address_line text, reference_point text, access_notes text, shared boolean)
language sql stable security definer set search_path = public, pg_temp as $$
  select l.name,
         case when x.shared then a.address_line end,
         case when x.shared then a.reference_point end,
         case when x.shared then a.access_notes end,
         x.shared
    from bookings b
    join booking_addresses a on a.booking_id = b.id
    join locations l on l.id = a.location_id
   cross join lateral (
     select is_admin()
            or b.status in ('accepted', 'awaiting_payment', 'confirmed')
            or (b.status in ('completed', 'no_show') and now() < b.ends_at + interval '7 days') as shared
   ) x
   where b.id = p_booking
     and (is_admin() or owns_provider(b.provider_id))
$$;

revoke all on function booking_service_address(uuid) from public, anon, service_role;
grant execute on function booking_service_address(uuid) to authenticated;

-- ---- 5. erased ---------------------------------------------------------------------
-- Retention, for the daily cron (/api/cron/daily, which records the count
-- in its job_runs row). An address goes booking_address_retention() after
-- the booking's end, or after it reached rejected, expired, unavailable or
-- a cancellation (the time of that event in booking_events), whichever
-- comes first. An open help request naming the booking (its reference,
-- the first 8 characters of the id, lib/booking-labels.ts bookingRef)
-- postpones it until the request is resolved. Returns how many it deleted.
create or replace function purge_booking_addresses()
returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_count integer;
begin
  delete from booking_addresses a
   using bookings b
   where b.id = a.booking_id
     and least(
           b.ends_at,
           case when b.status in ('rejected', 'expired', 'unavailable', 'cancelled_client', 'cancelled_provider') then
             coalesce((select max(e.created_at) from booking_events e
                        where e.booking_id = b.id and e.to_status = b.status), b.updated_at)
           end
         ) + booking_address_retention() < now()
     and not exists (select 1 from support_requests sr
                      where sr.status = 'open'
                        and lower(sr.booking_ref) = left(b.id::text, 8));
  get diagnostics v_count = row_count;
  return v_count;
end $$;

revoke all on function purge_booking_addresses() from public, anon, authenticated;
grant execute on function purge_booking_addresses() to service_role;

-- Account erasure (§37): an account set to 'deleted' loses every address
-- it gave. The bookings, their events and money records stay.
create or replace function profiles_erase_booking_addresses()
returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  delete from booking_addresses where client_id = new.id;
  return null;
end $$;

revoke all on function profiles_erase_booking_addresses() from public, anon, authenticated;

create trigger profiles_erase_booking_addresses
  after update of status on profiles
  for each row
  when (new.status = 'deleted' and old.status is distinct from 'deleted')
  execute function profiles_erase_booking_addresses();

-- ---- a suspended or erased account writes nothing, here too ------------
-- 0081 (section 11) gives every RLS table that exists when it runs a
-- RESTRICTIVE *_active_account_{insert,update,delete} policy. A fresh
-- database applies 0079 before 0081, and 0081 then covers booking_addresses
-- itself. Live applies 0079 after 0081 (slice 59c merged late), so there
-- nothing would cover it: apply 0081's exact rule to the table this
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
  foreach v_tab in array array['booking_addresses'] loop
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
