-- =====================================================================
-- Home services: the client's address (0079, slice 59c).
--
--   1. booking_addresses: its checks, RLS on, no audit trigger;
--   2. while home_visits_open is off a client's request for a home service
--      is refused at once (bookings_address_required), as in 59b;
--   3. with it on: without an address the request fails at commit
--      (bookings_address_required); outside the parceiro's areas it fails
--      (booking_address_outside_area); in a served município it passes,
--      by either direction of containment; a province, an inactive
--      município, a too-short street, or an address on an offering that is
--      not a home service are refused; appointment rules still apply;
--   4. the client inserts only for their own requested booking, in the
--      transaction that made it; no UPDATE or DELETE for anyone signed in;
--      nothing at all for anon;
--   5. the client reads only their own rows; nobody else reads the table;
--   6. booking_service_address: the município on a request with shared =
--      false; the street once accepted, awaiting payment or confirmed, 6
--      days after a completed or no-show booking ends and not 8; only the
--      município after rejected, expired, unavailable or cancelled; nothing
--      for another parceiro, another client or the client; everything for
--      an administrator; anon cannot call it;
--   7. no street in any outbox payload, booking event or audit row after a
--      full booking cycle;
--   8. purge_booking_addresses(): deletes at retention, keeps a booking
--      with an open help request, and is the service role's only;
--   9. an account set to 'deleted' loses its addresses, not its bookings,
--      and is given none afterwards.
-- 4 also asks, as an unrelated parceiro, that every address probe on a
-- booking it cannot see draws the same refusal (review of 59c).
--
-- Runs seedless (scripts/db-test.sh), in one transaction rolled back at
-- the end. The commit-time rule is fired with SET CONSTRAINTS ... IMMEDIATE.
-- =====================================================================
\set ON_ERROR_STOP on
begin;

select tests_user('91790000-0000-0000-0000-000000000001', 'limpezas@g79.ao', 'provider');
select tests_user('91790000-0000-0000-0000-000000000002', 'outro@g79.ao',    'provider');
select tests_user('91790000-0000-0000-0000-000000000003', 'cliente@g79.ao',  'client');
select tests_user('91790000-0000-0000-0000-000000000004', 'vizinha@g79.ao',  'client');
select tests_user('91790000-0000-0000-0000-000000000009', 'admin@g79.ao',    'admin');

create temp table g79 on commit drop as
select tests_provider('91790000-0000-0000-0000-000000000001', 'service', 'g79')  as casa,
       tests_provider('91790000-0000-0000-0000-000000000002', 'service', 'g79x') as outro;
grant select on g79 to anon, authenticated;

-- Places. The parceiro is in Talatona79 (a município of the test province)
-- and also serves the province Bengo79 (so every município in it) and one
-- district of Cacuaco79 (so Cacuaco79 itself: either side may contain the
-- other). Viana79 it does not serve. Dande79 is in Bengo79 but inactive.
insert into locations (id, parent_id, level, slug, name, is_active) values
  ('95790000-0000-0000-0000-000000000001', (select id from locations where slug = 't-g79-zona'), 'municipality', 'g79-talatona', 'Talatona79', true),
  ('95790000-0000-0000-0000-000000000002', (select id from locations where slug = 't-g79-zona'), 'municipality', 'g79-viana',    'Viana79',    true),
  ('95790000-0000-0000-0000-000000000010', null,                                                   'province',     'g79-bengo',    'Bengo79',    true),
  ('95790000-0000-0000-0000-000000000004', (select id from locations where slug = 't-g79-zona'), 'municipality', 'g79-cacuaco',  'Cacuaco79',  true);
insert into locations (id, parent_id, level, slug, name, is_active) values
  ('95790000-0000-0000-0000-000000000003', '95790000-0000-0000-0000-000000000010', 'municipality', 'g79-caxito', 'Caxito79', true),
  ('95790000-0000-0000-0000-000000000005', '95790000-0000-0000-0000-000000000010', 'municipality', 'g79-dande',  'Dande79',  false),
  ('95790000-0000-0000-0000-000000000014', '95790000-0000-0000-0000-000000000004', 'district',     'g79-kikolo', 'Kikolo79', true);
update providers set location_id = '95790000-0000-0000-0000-000000000001', concurrency_limit = 50
 where id = (select casa from g79);
insert into provider_service_areas (provider_id, location_id)
select casa, l from g79, unnest(array['95790000-0000-0000-0000-000000000010',
                                      '95790000-0000-0000-0000-000000000014']::uuid[]) l;

-- Offerings: H a 60-minute home cleaning, L a home repair with no duration
-- (legacy windows), S a 30-minute service at the parceiro's.
insert into services (id, provider_id, category_id, name, price_mode, price_minor, fulfilment_model,
                      duration_minutes, notice_minutes, slot_step_minutes, service_place)
select v.id::uuid, casa, (select category_id from providers where id = casa), v.name, 'exact', 1500000,
       'capacity_slot', v.dur, 60, 30, v.place
  from g79, (values
    ('94790000-0000-0000-0000-00000000000a', 'Limpeza em casa',  60,   'at_client'),
    ('94790000-0000-0000-0000-00000000000b', 'Reparação em casa', null, 'at_client'),
    ('94790000-0000-0000-0000-00000000000c', 'Limpeza de sofá',  30,   'at_provider')
  ) v(id, name, dur, place);
insert into provider_working_hours (provider_id, weekday, opens, closes)
select casa, d, '08:00', '18:00' from g79, generate_series(1, 7) d;

update platform_switches set is_on = false where key = 'home_visits_open';

create or replace function pg_temp.at(p_days int, p_time text) returns timestamptz language sql stable as $$
  select (((now() at time zone 'Africa/Luanda')::date + p_days) + p_time::time)::timestamp at time zone 'Africa/Luanda'
$$;
grant execute on function pg_temp.at(int, text) to anon, authenticated;

create or replace function pg_temp.refusal(p_sql text) returns text language plpgsql as $$
declare v_state text; v_name text;
begin
  execute p_sql;
  return 'ok';
exception when others then
  get stacked diagnostics v_state = returned_sqlstate, v_name = constraint_name;
  return v_state || ':' || coalesce(nullif(v_name, ''), '-');
end $$;
grant execute on function pg_temp.refusal(text) to anon, authenticated;

-- A client's request, as the signed-in client, with an address in
-- p_location (none when null), as requestBooking sends it: both rows, then
-- the commit-time rule fired as COMMIT would. A refusal rolls both back.
create or replace function pg_temp.home(p_service uuid, p_start timestamptz, p_location uuid,
                                        p_line text default 'Rua da Missão 79, casa 4')
returns text language plpgsql as $$
declare v_id uuid; v_state text; v_name text;
begin
  insert into bookings (provider_id, client_id, service_id, status, starts_at, ends_at)
  select s.provider_id, auth.uid(), s.id, 'requested', p_start, p_start + interval '2 hours'
    from services s where s.id = p_service
  returning id into v_id;
  if p_location is not null then
    insert into booking_addresses (booking_id, client_id, location_id, address_line, reference_point, access_notes)
    values (v_id, auth.uid(), p_location, p_line, 'Perto da escola', 'Portão azul, ligar ao chegar');
  end if;
  set constraints bookings_address_required immediate;
  set constraints bookings_address_required deferred;
  return 'ok';
exception when others then
  get stacked diagnostics v_state = returned_sqlstate, v_name = constraint_name;
  set constraints bookings_address_required deferred;
  return v_state || ':' || coalesce(nullif(v_name, ''), '-');
end $$;
grant execute on function pg_temp.home(uuid, timestamptz, uuid, text) to authenticated;

-- Fire the commit-time rule for rows the superuser wrote (it exempts them),
-- so no pending check runs later under someone else's session.
create or replace function pg_temp.flush() returns void language plpgsql as $$
begin
  set constraints bookings_address_required immediate;
  set constraints bookings_address_required deferred;
end $$;

-- A booking of H in a given state for the client, made directly (as the
-- superuser, exempt from the request rules), with its address in
-- Talatona79.
create or replace function pg_temp.made(p_status text, p_starts timestamptz, p_client uuid default '91790000-0000-0000-0000-000000000003')
returns uuid language plpgsql as $$
declare v_id uuid;
begin
  insert into bookings (provider_id, client_id, service_id, status, starts_at, ends_at, total_minor, cancellation_reason)
  select s.provider_id, p_client, s.id, p_status, p_starts, p_starts + interval '1 hour', 1500000,
         case when p_status = 'cancelled_provider' then 'Equipa doente' end
    from services s where s.id = '94790000-0000-0000-0000-00000000000a'
  returning id into v_id;
  insert into booking_addresses (booking_id, client_id, location_id, address_line, reference_point, access_notes)
  values (v_id, p_client, '95790000-0000-0000-0000-000000000001', 'Rua do Estado ' || p_status, 'Perto do mercado', 'Tocar duas vezes');
  perform pg_temp.flush();
  return v_id;
end $$;

-- ---- 1. the table ----------------------------------------------------------------
do $$
begin
  if not (select relrowsecurity from pg_class where oid = 'public.booking_addresses'::regclass) then
    raise exception 'FAIL: booking_addresses has RLS off';
  end if;
  if (select string_agg(tgname, ',' order by tgname) from pg_trigger
       where tgrelid = 'public.booking_addresses'::regclass and not tgisinternal)
     <> 'booking_addresses_00_caller,booking_addresses_guard' then
    raise exception 'FAIL: booking_addresses has a trigger besides its caller check and guard (an audit would copy the street)';
  end if;
  if (select count(*) from pg_constraint where conrelid = 'public.booking_addresses'::regclass
        and conname in ('booking_addresses_address_line', 'booking_addresses_reference_point',
                        'booking_addresses_access_notes')) <> 3 then
    raise exception 'FAIL: booking_addresses lacks one of its checks';
  end if;
  if (select confdeltype from pg_constraint where conrelid = 'public.booking_addresses'::regclass
        and contype = 'f' and confrelid = 'public.bookings'::regclass) <> 'c' then
    raise exception 'FAIL: booking_addresses.booking_id does not cascade';
  end if;
  if not exists (select 1 from pg_trigger where tgname = 'bookings_address_required'
                  and tgrelid = 'public.bookings'::regclass and tgdeferrable and tginitdeferred) then
    raise exception 'FAIL: bookings_address_required is not a deferred constraint trigger';
  end if;
  raise notice 'PASS: booking_addresses has RLS, its checks, a cascading booking and no audit trigger; the address rule is deferred';
end $$;

-- ---- 2. the switch off --------------------------------------------------------------
set role authenticated;
select tests_login_as('91790000-0000-0000-0000-000000000003');
do $$
begin
  if pg_temp.home('94790000-0000-0000-0000-00000000000a', pg_temp.at(3, '10:00'), '95790000-0000-0000-0000-000000000001')
       <> '23514:bookings_address_required'
     or pg_temp.home('94790000-0000-0000-0000-00000000000b', pg_temp.at(3, '10:00'), '95790000-0000-0000-0000-000000000001')
       <> '23514:bookings_address_required' then
    raise exception 'FAIL: a home service was requested while home_visits_open is off';
  end if;
  raise notice 'PASS: while home_visits_open is off a home service is refused (bookings_address_required), address or not';
end $$;
reset role;

-- ---- 3. the switch on: the address rules ----------------------------------------------
update platform_switches set is_on = true where key = 'home_visits_open';
set role authenticated;
select tests_login_as('91790000-0000-0000-0000-000000000003');
do $$
declare
  h uuid := '94790000-0000-0000-0000-00000000000a';
  r text;
begin
  r := pg_temp.home(h, pg_temp.at(3, '10:00'), null);
  if r <> '23514:bookings_address_required' then
    raise exception 'FAIL: a home service without an address gave % at commit', r;
  end if;
  r := pg_temp.home(h, pg_temp.at(3, '10:00'), '95790000-0000-0000-0000-000000000002');
  if r <> '23514:booking_address_outside_area' then
    raise exception 'FAIL: an address in a município the parceiro does not serve gave %', r;
  end if;
  if (select count(*) from bookings where service_id = h) <> 0 then
    raise exception 'FAIL: a refused home request left its booking behind';
  end if;
  -- Served: its own município; a município inside a province it serves; a
  -- município containing a district it serves.
  if pg_temp.home(h, pg_temp.at(3, '10:00'), '95790000-0000-0000-0000-000000000001') <> 'ok'
     or pg_temp.home(h, pg_temp.at(3, '11:00'), '95790000-0000-0000-0000-000000000003') <> 'ok'
     or pg_temp.home(h, pg_temp.at(3, '13:00'), '95790000-0000-0000-0000-000000000004') <> 'ok' then
    raise exception 'FAIL: an address in a served município was refused';
  end if;
  if (select count(*) from booking_addresses a join bookings b on b.id = a.booking_id where b.service_id = h) <> 3 then
    raise exception 'FAIL: the three served requests do not each have their address';
  end if;
  -- Not a município, or not an active one.
  if pg_temp.home(h, pg_temp.at(3, '14:00'), (select id from locations where slug = 't-g79-zona')) <> '23514:booking_addresses_location'
     or pg_temp.home(h, pg_temp.at(3, '14:00'), '95790000-0000-0000-0000-000000000005') <> '23514:booking_addresses_location' then
    raise exception 'FAIL: a province or an inactive município was taken as an address';
  end if;
  if pg_temp.home(h, pg_temp.at(3, '14:00'), '95790000-0000-0000-0000-000000000001', ' 12  ') <> '23514:booking_addresses_address_line' then
    raise exception 'FAIL: a street of fewer than 5 characters was taken';
  end if;
  -- A legacy home service (no duration) takes an address too; an offering
  -- at the parceiro's takes none, and needs none.
  if pg_temp.home('94790000-0000-0000-0000-00000000000b', pg_temp.at(4, '09:00'), '95790000-0000-0000-0000-000000000001') <> 'ok' then
    raise exception 'FAIL: a legacy home service with an address was refused';
  end if;
  if pg_temp.home('94790000-0000-0000-0000-00000000000c', pg_temp.at(3, '15:00'), '95790000-0000-0000-0000-000000000001')
       <> '23514:booking_addresses_home_only'
     or pg_temp.home('94790000-0000-0000-0000-00000000000c', pg_temp.at(3, '15:00'), null) <> 'ok' then
    raise exception 'FAIL: an offering at the parceiro''s took an address, or needed one';
  end if;
  -- The appointment rules still decide the time.
  if pg_temp.home(h, pg_temp.at(3, '03:00'), '95790000-0000-0000-0000-000000000001') <> '23514:bookings_outside_hours' then
    raise exception 'FAIL: a home service outside the hours was not refused by bookings_outside_hours';
  end if;
  raise notice 'PASS: with home visits open, a home request needs an address in a served município (either containment), checked at commit';
end $$;
reset role;

-- ---- 4. who may write ------------------------------------------------------------------
create temp table g79b on commit drop as
select pg_temp.made('requested', pg_temp.at(5, '10:00'), '91790000-0000-0000-0000-000000000004') as vizinha,
       null::uuid as hers, null::uuid as hers_shop;
-- Another client's request with no address yet.
with b as (
  insert into bookings (provider_id, client_id, service_id, status, starts_at, ends_at)
  select casa, '91790000-0000-0000-0000-000000000004', '94790000-0000-0000-0000-00000000000a', 'requested',
         pg_temp.at(5, '14:00'), pg_temp.at(5, '15:00') from g79
  returning id)
update g79b set hers = (select id from b);
-- And one of hers at the parceiro's (S), with no address.
with b as (
  insert into bookings (provider_id, client_id, service_id, status, starts_at, ends_at)
  select casa, '91790000-0000-0000-0000-000000000004', '94790000-0000-0000-0000-00000000000c', 'requested',
         pg_temp.at(5, '16:00'), pg_temp.at(5, '16:30') from g79
  returning id)
update g79b set hers_shop = (select id from b);
-- The client's own requests: one made in an earlier transaction (its
-- created_at is not this transaction's now()), and one accepted.
insert into bookings (provider_id, client_id, service_id, status, starts_at, ends_at, created_at)
select casa, '91790000-0000-0000-0000-000000000003', '94790000-0000-0000-0000-00000000000a', 'requested',
       pg_temp.at(6, '10:00'), pg_temp.at(6, '11:00'), now() - interval '1 minute' from g79;
insert into bookings (provider_id, client_id, service_id, status, starts_at, ends_at)
select casa, '91790000-0000-0000-0000-000000000003', '94790000-0000-0000-0000-00000000000a', 'accepted',
       pg_temp.at(6, '14:00'), pg_temp.at(6, '15:00') from g79;
select pg_temp.flush();
grant select on g79b to authenticated;

set role authenticated;
select tests_login_as('91790000-0000-0000-0000-000000000003');
do $$
declare
  v_mine uuid;
  v_earlier uuid := (select id from bookings where starts_at = pg_temp.at(6, '10:00') and service_id = '94790000-0000-0000-0000-00000000000a');
  v_accepted uuid := (select id from bookings where starts_at = pg_temp.at(6, '14:00') and service_id = '94790000-0000-0000-0000-00000000000a');
  v_hers uuid := (select hers from g79b);   -- RLS hides her booking from this client
  ins constant text := 'insert into booking_addresses (booking_id, client_id, location_id, address_line) values (%L, %L, %L, %L)';
begin
  -- As themselves, or in her name: the policy's one answer either way
  -- (the caller check runs before the guard can name anything).
  if pg_temp.refusal(format(ins, v_hers, '91790000-0000-0000-0000-000000000003',
                            '95790000-0000-0000-0000-000000000001', 'Rua da Vizinha 1')) <> '42501:-'
     or pg_temp.refusal(format(ins, v_hers, '91790000-0000-0000-0000-000000000004',
                            '95790000-0000-0000-0000-000000000001', 'Rua da Vizinha 1')) <> '42501:-' then
    raise exception 'FAIL: a client wrote an address on another client''s booking';
  end if;
  if pg_temp.refusal(format(ins, v_earlier, '91790000-0000-0000-0000-000000000003',
                            '95790000-0000-0000-0000-000000000001', 'Rua de Ontem 2')) <> '42501:-' then
    raise exception 'FAIL: a client added an address to a request made in an earlier transaction';
  end if;
  if pg_temp.refusal(format(ins, v_accepted, '91790000-0000-0000-0000-000000000003',
                            '95790000-0000-0000-0000-000000000001', 'Rua Aceite 3')) <> '42501:-' then
    raise exception 'FAIL: a client added an address to a booking past requested';
  end if;
  select a.booking_id into v_mine from booking_addresses a join bookings b on b.id = a.booking_id
   where b.starts_at = pg_temp.at(3, '10:00') limit 1;
  if pg_temp.refusal(format('update booking_addresses set address_line = %L where booking_id = %L', 'Rua Nova 4', v_mine)) <> '42501:-'
     or pg_temp.refusal(format('delete from booking_addresses where booking_id = %L', v_mine)) <> '42501:-' then
    raise exception 'FAIL: a client updated or deleted their address';
  end if;
  raise notice 'PASS: a client writes an address only for their own request, in its transaction, once (no UPDATE, no DELETE)';
end $$;
reset role;

-- A signed-in stranger learns nothing about a booking RLS hides from them
-- (review of 59c): the guard runs before the insert policy, so before the
-- caller check each probe below drew a different answer: 23503 for no such
-- booking, booking_addresses_client for the wrong client, 42501 only when
-- every check passed, booking_address_outside_area for an unserved
-- município, booking_addresses_home_only for an offering at the
-- parceiro's. Now all draw the policy's one refusal.
set role authenticated;
select tests_login_as('91790000-0000-0000-0000-000000000002');
do $$
declare
  v_hers uuid := (select hers from g79b);
  v_shop uuid := (select hers_shop from g79b);
  her constant uuid := '91790000-0000-0000-0000-000000000004';
  me constant uuid := '91790000-0000-0000-0000-000000000002';
  served constant uuid := '95790000-0000-0000-0000-000000000001';
  unserved constant uuid := '95790000-0000-0000-0000-000000000002';
  ins constant text := 'insert into booking_addresses (booking_id, client_id, location_id, address_line) values (%L, %L, %L, %L)';
  v_answers text;
begin
  if (select count(*) from bookings where id in (v_hers, v_shop)) <> 0 then
    raise exception 'FAIL: the stranger can read her bookings, so this probe proves nothing';
  end if;
  select string_agg(r, ',' order by k) into v_answers from (values
    (1, pg_temp.refusal(format(ins, gen_random_uuid(), me,  served,   'Rua Sonda 1'))),
    (2, pg_temp.refusal(format(ins, v_hers,            me,  served,   'Rua Sonda 2'))),
    (3, pg_temp.refusal(format(ins, v_hers,            her, served,   'Rua Sonda 3'))),
    (4, pg_temp.refusal(format(ins, v_hers,            her, unserved, 'Rua Sonda 4'))),
    (5, pg_temp.refusal(format(ins, v_shop,            her, served,   'Rua Sonda 5')))
  ) v(k, r);
  if v_answers <> '42501:-,42501:-,42501:-,42501:-,42501:-' then
    raise exception 'FAIL: a stranger''s address probes drew different answers: %', v_answers;
  end if;
  raise notice 'PASS: a stranger''s address probes all draw one refusal (no booking, client, place or area is revealed)';
end $$;
reset role;

set role anon;
do $$
begin
  if pg_temp.refusal('select count(*) from booking_addresses') <> '42501:-'
     or pg_temp.refusal(format('insert into booking_addresses (booking_id, client_id, location_id, address_line) values (%L, %L, %L, %L)',
                               gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'Rua Anónima 5')) <> '42501:-' then
    raise exception 'FAIL: a visitor can read or write booking_addresses';
  end if;
  if has_function_privilege('anon', 'booking_service_address(uuid)', 'execute') then
    raise exception 'FAIL: a visitor can call booking_service_address()';
  end if;
  raise notice 'PASS: a visitor can neither read, write nor call anything about addresses';
end $$;
reset role;

-- ---- 5. who reads the table -------------------------------------------------------------
set role authenticated;
do $$
declare v_n int;
begin
  perform tests_login_as('91790000-0000-0000-0000-000000000003');
  select count(*) into v_n from booking_addresses;
  if v_n <> 4 or exists (select 1 from booking_addresses where client_id <> '91790000-0000-0000-0000-000000000003') then
    raise exception 'FAIL: the client reads % addresses, not their own 4', v_n;
  end if;
  perform tests_login_as('91790000-0000-0000-0000-000000000004');
  if (select count(*) from booking_addresses) <> 1 then
    raise exception 'FAIL: another client reads addresses that are not theirs';
  end if;
  perform tests_login_as('91790000-0000-0000-0000-000000000001');
  if (select count(*) from booking_addresses) <> 0 then
    raise exception 'FAIL: the parceiro reads booking_addresses directly';
  end if;
  perform tests_login_as('91790000-0000-0000-0000-000000000009');
  if (select count(*) from booking_addresses) <> 0 then
    raise exception 'FAIL: an administrator reads booking_addresses directly (only through the function)';
  end if;
  raise notice 'PASS: each client reads only their own addresses; the parceiro and administrators read none directly';
end $$;
reset role;

-- ---- 6. what the parceiro learns, by status ------------------------------------------------
create temp table g79s on commit drop as
select s, case
            when s like 'completed%' or s like 'no_show%' then pg_temp.made(split_part(s, '@', 1),
                   now() - make_interval(days => split_part(s, '@', 2)::int) - interval '1 hour')
            when s in ('rejected', 'expired', 'unavailable', 'cancelled_client', 'cancelled_provider')
              then pg_temp.made(s, pg_temp.at(8, '08:00') + (row_number() over () * interval '1 hour'))
            else pg_temp.made(s, pg_temp.at(7, '08:00') + (row_number() over () * interval '1 hour'))
          end as id
  from unnest(array['requested', 'accepted', 'awaiting_payment', 'confirmed',
                    'completed@6', 'completed@8', 'no_show@6', 'no_show@8',
                    'rejected', 'expired', 'unavailable', 'cancelled_client', 'cancelled_provider']) s;
grant select on g79s to authenticated;

set role authenticated;
do $$
declare
  r record;
  v_got text;
  v_want constant text :=
    'requested=Talatona79/-/f,accepted=Talatona79/street/t,awaiting_payment=Talatona79/street/t,confirmed=Talatona79/street/t,'
    'completed@6=Talatona79/street/t,completed@8=Talatona79/-/f,no_show@6=Talatona79/street/t,no_show@8=Talatona79/-/f,'
    'rejected=Talatona79/-/f,expired=Talatona79/-/f,unavailable=Talatona79/-/f,cancelled_client=Talatona79/-/f,'
    'cancelled_provider=Talatona79/-/f';
begin
  perform tests_login_as('91790000-0000-0000-0000-000000000001');
  select string_agg(g.s || '=' || coalesce(a.location_name, '?') || '/'
                    || case when a.address_line is not null and a.reference_point is not null and a.access_notes is not null
                              then 'street'
                            when a.address_line is null and a.reference_point is null and a.access_notes is null then '-'
                            else 'part' end
                    || '/' || coalesce(a.shared::text, '?'),
                    ',' order by array_position(array['requested', 'accepted', 'awaiting_payment', 'confirmed',
                    'completed@6', 'completed@8', 'no_show@6', 'no_show@8', 'rejected', 'expired', 'unavailable',
                    'cancelled_client', 'cancelled_provider'], g.s))
    into v_got
    from g79s g left join lateral booking_service_address(g.id) a on true;
  v_got := replace(replace(v_got, '/true', '/t'), '/false', '/f');
  if v_got <> v_want then
    raise exception 'FAIL: the parceiro learns %, not %', v_got, v_want;
  end if;

  raise notice 'PASS: the parceiro gets the município on a request, the street from acceptance to 7 days after the end, and only the município after a refusal or cancellation';
end $$;

do $$
declare
  v_who uuid;
  v_n int;
begin
  -- Another parceiro, another client and the booking's own client (who
  -- reads their row through RLS instead): no row, for any status.
  foreach v_who in array array['91790000-0000-0000-0000-000000000002', '91790000-0000-0000-0000-000000000004',
                               '91790000-0000-0000-0000-000000000003']::uuid[] loop
    perform tests_login_as(v_who);
    select count(*) into v_n from g79s g, lateral booking_service_address(g.id);
    if v_n <> 0 then
      raise exception 'FAIL: % got % rows from booking_service_address', v_who, v_n;
    end if;
  end loop;
  -- An administrator: everything, shared, a cancellation included.
  perform tests_login_as('91790000-0000-0000-0000-000000000009');
  select count(*) into v_n from g79s g, lateral booking_service_address(g.id) a
   where a.shared and a.address_line = 'Rua do Estado ' || split_part(g.s, '@', 1)
     and a.reference_point = 'Perto do mercado' and a.access_notes = 'Tocar duas vezes';
  if v_n <> 13 then
    raise exception 'FAIL: an administrator read % of 13 addresses in full', v_n;
  end if;
  raise notice 'PASS: another parceiro, another client and the client get no row; an administrator gets every address, shared';
end $$;
reset role;

-- ---- 7. never copied: a full cycle, then a scan ----------------------------------------
set role authenticated;
select tests_login_as('91790000-0000-0000-0000-000000000003');
do $$
begin
  if pg_temp.home('94790000-0000-0000-0000-00000000000a', pg_temp.at(9, '10:00'), '95790000-0000-0000-0000-000000000001',
                  'Rua Secretíssima 79, Nº 12') <> 'ok'
     or pg_temp.home('94790000-0000-0000-0000-00000000000a', pg_temp.at(9, '14:00'), '95790000-0000-0000-0000-000000000001',
                  'Rua Secretíssima 79, Nº 12') <> 'ok' then
    raise exception 'FAIL: the cycle''s requests were refused';
  end if;
end $$;
select tests_login_as('91790000-0000-0000-0000-000000000001');
do $$
declare
  v_a uuid := (select id from bookings where starts_at = pg_temp.at(9, '10:00') and service_id = '94790000-0000-0000-0000-00000000000a');
  v_b uuid := (select id from bookings where starts_at = pg_temp.at(9, '14:00') and service_id = '94790000-0000-0000-0000-00000000000a');
begin
  update bookings set status = 'accepted' where id in (v_a, v_b);
  update bookings set status = 'awaiting_payment', total_minor = 1500000, payment_instructions = 'IBAN AO06 0000' where id = v_a;
  update bookings set status = 'confirmed' where id = v_a;
  update bookings set status = 'cancelled_provider', cancellation_reason = 'A equipa adoeceu' where id = v_a;
  if (select address_line from booking_service_address(v_b)) <> 'Rua Secretíssima 79, Nº 12'
     or (select address_line from booking_service_address(v_a)) is not null then
    raise exception 'FAIL: the street is not shown once accepted, or still shown after a cancellation';
  end if;
end $$;
select tests_login_as('91790000-0000-0000-0000-000000000003');
update bookings set status = 'cancelled_client'
 where starts_at = pg_temp.at(9, '14:00') and service_id = '94790000-0000-0000-0000-00000000000a';
reset role;
do $$
declare v_where text;
begin
  select string_agg(t, ', ') into v_where from (
    select 'notification_outbox' as t from notification_outbox where context::text ilike '%Secretíssima%'
    union all select 'booking_events' from booking_events where payload::text ilike '%Secretíssima%'
    union all select 'audit_log' from audit_log where (before::text || after::text || coalesce(note, '')) ilike '%Secretíssima%'
    union all select 'bookings' from bookings where (coalesce(notes, '') || coalesce(cancellation_reason, '')) ilike '%Secretíssima%'
  ) x;
  if v_where is not null then
    raise exception 'FAIL: the street was copied into %', v_where;
  end if;
  if (select count(*) from notification_outbox n join bookings b on b.id = (n.context ->> 'booking_id')::uuid
       where b.starts_at = pg_temp.at(9, '10:00')) = 0 then
    raise exception 'FAIL: the cycle wrote no notification at all, so the scan proves nothing';
  end if;
  raise notice 'PASS: after a full cycle no street is in the outbox, booking events, audit log or booking rows';
end $$;

-- ---- 8. retention ---------------------------------------------------------------------
-- P1 completed 31 days ago; P2 completed 29 days ago; P3 cancelled 31 days
-- ago (for a date still ahead); P4 cancelled 10 days ago; P5 completed 31
-- days ago with an open help request; P6 the same, resolved; P7 confirmed.
create temp table g79p on commit drop as
select pg_temp.made('completed', now() - interval '31 days' - interval '1 hour') as p1,
       pg_temp.made('completed', now() - interval '29 days' - interval '1 hour') as p2,
       pg_temp.made('cancelled_client', pg_temp.at(20, '10:00')) as p3,
       pg_temp.made('cancelled_client', pg_temp.at(20, '12:00')) as p4,
       pg_temp.made('completed', now() - interval '40 days') as p5,
       pg_temp.made('completed', now() - interval '41 days') as p6,
       pg_temp.made('confirmed', pg_temp.at(20, '14:00')) as p7;
alter table booking_events disable trigger booking_events_append_only;
update booking_events set created_at = now() - interval '31 days' where booking_id = (select p3 from g79p);
update booking_events set created_at = now() - interval '10 days' where booking_id = (select p4 from g79p);
alter table booking_events enable trigger booking_events_append_only;
insert into support_requests (email, topic, booking_ref, message, status)
select 'cliente@g79.ao', 'reserva', upper(left(p5::text, 8)), 'O parceiro partiu um vaso em minha casa.', 'open' from g79p
union all
select 'cliente@g79.ao', 'reserva', upper(left(p6::text, 8)), 'O parceiro partiu um vaso em minha casa.', 'resolved' from g79p;

do $$
begin
  if has_function_privilege('anon', 'purge_booking_addresses()', 'execute')
     or has_function_privilege('authenticated', 'purge_booking_addresses()', 'execute')
     or not has_function_privilege('service_role', 'purge_booking_addresses()', 'execute') then
    raise exception 'FAIL: purge_booking_addresses() is not the service role''s alone';
  end if;
  if booking_address_retention() <> interval '30 days' then
    raise exception 'FAIL: the retention reads %, not 30 days', booking_address_retention();
  end if;
end $$;
set role service_role;
create temp table g79n on commit drop as select purge_booking_addresses() as n;
reset role;
do $$
declare v_left text;
begin
  select string_agg(k, ',' order by k) into v_left
    from g79p, lateral (values ('p1', p1), ('p2', p2), ('p3', p3), ('p4', p4), ('p5', p5), ('p6', p6), ('p7', p7)) v(k, id)
   where exists (select 1 from booking_addresses a where a.booking_id = v.id);
  if v_left <> 'p2,p4,p5,p7' then
    raise exception 'FAIL: after the purge the addresses left are %, not p2,p4,p5,p7', v_left;
  end if;
  if (select n from g79n) <> 3 then
    raise exception 'FAIL: the purge reports %, not 3', (select n from g79n);
  end if;
  if (select count(*) from bookings b, g79p where b.id in (p1, p3, p6)) <> 3 then
    raise exception 'FAIL: the purge took a booking with its address';
  end if;
  raise notice 'PASS: the purge deletes 30 days after the end or the cancellation, keeps an open help request''s, and reports its count';
end $$;

-- ---- 9. account erasure ---------------------------------------------------------------
do $$
declare
  v_bookings int := (select count(*) from bookings where client_id = '91790000-0000-0000-0000-000000000004');
  v_events int := (select count(*) from booking_events e join bookings b on b.id = e.booking_id
                    where b.client_id = '91790000-0000-0000-0000-000000000004');
  v_after uuid;
begin
  if (select count(*) from booking_addresses where client_id = '91790000-0000-0000-0000-000000000004') = 0 then
    raise exception 'FAIL: the erasure test has no address to erase';
  end if;
  update profiles set status = 'deleted' where id = '91790000-0000-0000-0000-000000000004';
  if (select count(*) from booking_addresses where client_id = '91790000-0000-0000-0000-000000000004') <> 0 then
    raise exception 'FAIL: a deleted account kept its addresses';
  end if;
  if (select count(*) from bookings where client_id = '91790000-0000-0000-0000-000000000004') <> v_bookings
     or (select count(*) from booking_events e join bookings b on b.id = e.booking_id
          where b.client_id = '91790000-0000-0000-0000-000000000004') <> v_events then
    raise exception 'FAIL: erasing an account''s addresses touched its bookings or events';
  end if;
  if (select count(*) from booking_addresses where client_id = '91790000-0000-0000-0000-000000000003') = 0 then
    raise exception 'FAIL: erasing one account took another''s addresses';
  end if;
  -- And a deleted account gives no address afterwards, whoever writes it
  -- (the guard reads the profile; the race is tests/concurrency-addresses.sh H4).
  insert into bookings (provider_id, client_id, service_id, status, starts_at, ends_at)
  select casa, '91790000-0000-0000-0000-000000000004', '94790000-0000-0000-0000-00000000000a', 'requested',
         pg_temp.at(9, '10:00'), pg_temp.at(9, '11:00') from g79
  returning id into v_after;
  if pg_temp.refusal(format('insert into booking_addresses (booking_id, client_id, location_id, address_line) values (%L, %L, %L, %L)',
                            v_after, '91790000-0000-0000-0000-000000000004', '95790000-0000-0000-0000-000000000001',
                            'Rua Depois 9')) <> '42501:-' then
    raise exception 'FAIL: a deleted account was given an address';
  end if;
  raise notice 'PASS: an account set to deleted loses its addresses and keeps its bookings and events';
end $$;

rollback;
