-- =====================================================================
-- Clients book a time (0078, slice 59b).
--
--   1. a client's request of an appointment offering gets ends_at = start
--      + duration and the offering's buffer whatever it sends, appointment
--      = true, and the shape is frozen;
--   2. as a client: refused before the notice (bookings_notice), outside
--      the hours of its Luanda day (bookings_outside_hours), over time off
--      of the parceiro or of the offering (bookings_time_off: the RLS trap
--      closed), off a five-minute mark (bookings_minute), with no hours at
--      all, and past midnight; an offering's own hours replace the
--      parceiro's; an «em casa do cliente» offering is refused
--      (bookings_address_required);
--   3. administrators and the parceiro's own blocked rows are exempt; an
--      UPDATE that keeps times and offering is not re-judged; editing hours
--      later leaves existing bookings alone;
--   4. capacity counts [starts_at, ends_at + buffer);
--   5. requested/accepted appointments expire no later than their start;
--      awaiting_payment keeps 24 h; a venue's expiry is unchanged;
--   6. the visitors' three functions, as anon, with bookings anon cannot
--      see; nothing for a hidden parceiro, a retired or non-appointment
--      offering, or days out of range; their grants and return types;
--   7. the drift guard: service_is_free and the capacity trigger agree on
--      200 random starts; the free slots are exactly the grid starts
--      service_is_free calls free;
--   8. a month of free days, timed, on a parceiro with a full calendar.
--
-- Runs seedless (scripts/db-test.sh), so section 7 and 8 seed their own
-- calendar in this transaction. Races are tests/concurrency-appointments.sh.
-- =====================================================================
\set ON_ERROR_STOP on
begin;

select tests_user('91780000-0000-0000-0000-000000000001', 'barbearia@g78.ao', 'provider');
select tests_user('91780000-0000-0000-0000-000000000002', 'outro@g78.ao',     'provider');
select tests_user('91780000-0000-0000-0000-000000000003', 'cliente@g78.ao',   'client');
select tests_user('91780000-0000-0000-0000-000000000009', 'admin@g78.ao',     'admin');

create temp table g78 on commit drop as
select tests_provider('91780000-0000-0000-0000-000000000001', 'service', 'g78')         as shop,
       tests_provider('91780000-0000-0000-0000-000000000001', 'service', 'g78h', false) as hidden,
       tests_provider('91780000-0000-0000-0000-000000000002', 'service', 'g78x')        as other,
       tests_provider('91780000-0000-0000-0000-000000000002', 'venue',   'g78v')        as venue;
grant select on g78 to anon, authenticated;

-- Offerings of the barbearia (shop): A cut (30 min, buffer 10), B beard
-- (20 min), C with its own hours, D a one-chair pool with a buffer, E a
-- legacy service (no duration), F «em casa do cliente», N five minutes
-- open all day, R retired. The stranger's G has no hours at all.
insert into services (id, provider_id, category_id, name, price_mode, price_minor, fulfilment_model,
                      duration_minutes, buffer_minutes, notice_minutes, slot_step_minutes, service_place,
                      concurrency_limit, is_active)
select v.id::uuid, case when v.who = 'shop' then shop when v.who = 'hidden' then hidden else other end,
       (select category_id from providers where id = shop), v.name, 'exact', 500000, 'capacity_slot',
       v.dur, v.buf, v.notice, v.step, v.place, v.lim, v.active
  from g78, (values
    ('94780000-0000-0000-0000-00000000000a', 'shop',  'Corte',            30,   10, 60, 30, null,        null, true),
    ('94780000-0000-0000-0000-00000000000b', 'shop',  'Barba',            20,    0, 60, 30, null,        null, true),
    ('94780000-0000-0000-0000-00000000000c', 'shop',  'Tranças à tarde',  30,    0, 60, 30, null,        null, true),
    ('94780000-0000-0000-0000-00000000000d', 'shop',  'Uma cadeira',      30,   15, 60, 30, null,        1,    true),
    ('94780000-0000-0000-0000-00000000000e', 'shop',  'Sem duração',      null,  0, 60, 30, null,        null, true),
    ('94780000-0000-0000-0000-00000000000f', 'shop',  'Em casa',          60,    0, 60, 30, 'at_client', null, true),
    ('94780000-0000-0000-0000-000000000001', 'shop',  'Cinco minutos',    5,     0,  0, 10, null,        5,    true),
    ('94780000-0000-0000-0000-000000000002', 'shop',  'Retirado',         30,    0, 60, 30, null,        null, false),
    ('94780000-0000-0000-0000-000000000003', 'hidden','Escondido',        30,    0, 60, 30, null,        null, true),
    ('94780000-0000-0000-0000-000000000009', 'other', 'Sem horário',      30,    0, 60, 30, null,        null, true)
  ) v(id, who, name, dur, buf, notice, step, place, lim, active);
-- The shop serves 5 at once in its shared pool, so the request rules, not
-- capacity, decide sections 1-3.
update providers set concurrency_limit = 5 where id = (select shop from g78);

-- The parceiro's week: every day 08:00-12:00 and 13:00-18:00. C: only
-- 14:00-16:00. N: the whole day. The hidden business: every day too.
insert into provider_working_hours (provider_id, service_id, weekday, opens, closes)
select shop, null::uuid, d, o::time, c::time from g78, generate_series(1, 7) d,
       (values ('08:00', '12:00'), ('13:00', '18:00')) h(o, c)
union all
select shop, '94780000-0000-0000-0000-00000000000c'::uuid, d, '14:00'::time, '16:00'::time from g78, generate_series(1, 7) d
union all
select shop, '94780000-0000-0000-0000-000000000001'::uuid, d, '00:00'::time, '24:00'::time from g78, generate_series(1, 7) d
union all
select hidden, null, d, '08:00'::time, '18:00'::time from g78, generate_series(1, 7) d;

-- A Luanda day N days from today at a local time, as an instant.
create or replace function pg_temp.at(p_days int, p_time text) returns timestamptz language sql stable as $$
  select (((now() at time zone 'Africa/Luanda')::date + p_days) + p_time::time)::timestamp at time zone 'Africa/Luanda'
$$;
create or replace function pg_temp.luanda_today() returns date language sql stable as $$
  select (now() at time zone 'Africa/Luanda')::date
$$;
grant execute on function pg_temp.at(int, text) to anon, authenticated;
grant execute on function pg_temp.luanda_today() to anon, authenticated;

-- What a test needs to see: the SQLSTATE and the constraint name.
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

-- A client's request of an offering, starting at p_start, as whoever is
-- signed in. The client sends an end on purpose: the database ignores it.
create or replace function pg_temp.ask(p_service uuid, p_start timestamptz) returns text language sql as $$
  select pg_temp.refusal(format(
    'insert into bookings (provider_id, client_id, service_id, status, starts_at, ends_at)
     select s.provider_id, %L, s.id, %L, %L, %L from services s where s.id = %L',
    '91780000-0000-0000-0000-000000000003', 'requested', p_start, p_start + interval '9 hours', p_service))
$$;
grant execute on function pg_temp.ask(uuid, timestamptz) to authenticated;

-- ---- 1. the shape: derived, copied, frozen ---------------------------------
set role authenticated;
select tests_login_as('91780000-0000-0000-0000-000000000003');
do $$
declare r record;
begin
  if pg_temp.ask('94780000-0000-0000-0000-00000000000a', pg_temp.at(3, '10:00')) <> 'ok' then
    raise exception 'FAIL: a client could not request a cut inside the hours: %',
      pg_temp.ask('94780000-0000-0000-0000-00000000000a', pg_temp.at(3, '10:00'));
  end if;
  select * into r from bookings where service_id = '94780000-0000-0000-0000-00000000000a' and starts_at = pg_temp.at(3, '10:00');
  if r.ends_at <> pg_temp.at(3, '10:30') or r.buffer_minutes <> 10 or not r.appointment then
    raise exception 'FAIL: the request reads ends % buffer % appointment %, not start + 30 min, 10, true',
      r.ends_at, r.buffer_minutes, r.appointment;
  end if;
  -- The client cannot re-shape it: the shape trigger keeps the kind and
  -- the buffer as they were, and a new end is refused.
  perform pg_temp.refusal(format('update bookings set buffer_minutes = 0, appointment = false where id = %L', r.id));
  if pg_temp.refusal(format('update bookings set ends_at = ends_at + interval ''1 hour'' where id = %L', r.id)) <> '42501:-'
     or (select buffer_minutes from bookings where id = r.id) <> 10
     or not (select appointment from bookings where id = r.id) then
    raise exception 'FAIL: a client could edit a booking''s shape';
  end if;
  raise notice 'PASS: a client''s request gets ends_at = start + duration, the offering''s buffer and appointment = true, whatever it sends';
end $$;
reset role;
select tests_logout();

-- The offering changes afterwards; the booking keeps its shape, and an
-- administrator's unrelated update keeps it too.
update services set duration_minutes = 60, buffer_minutes = 30 where id = '94780000-0000-0000-0000-00000000000a';
update bookings set notes = 'nota' where service_id = '94780000-0000-0000-0000-00000000000a';
do $$
declare r record;
begin
  select * into r from bookings where service_id = '94780000-0000-0000-0000-00000000000a';
  if r.ends_at <> pg_temp.at(3, '10:30') or r.buffer_minutes <> 10 or not r.appointment then
    raise exception 'FAIL: a later edit of the offering re-shaped the booking: % %', r.ends_at, r.buffer_minutes;
  end if;
  raise notice 'PASS: the booking''s end, buffer and kind are frozen once made';
end $$;
update services set duration_minutes = 30, buffer_minutes = 10 where id = '94780000-0000-0000-0000-00000000000a';

-- ---- 2. the request rules, as the client -------------------------------------
-- Time off: the whole parceiro on day 4, only the cut on day 5 (as the
-- owner, who may write it; the client cannot even read it).
set role authenticated;
select tests_login_as('91780000-0000-0000-0000-000000000001');
insert into provider_time_off (provider_id, service_id, starts_at, ends_at, note)
select shop, null, pg_temp.at(4, '00:00'), pg_temp.at(5, '00:00'), 'Férias (privado)' from g78;
insert into provider_time_off (provider_id, service_id, starts_at, ends_at)
select shop, '94780000-0000-0000-0000-00000000000a', pg_temp.at(5, '09:00'), pg_temp.at(5, '12:00') from g78;
select tests_login_as('91780000-0000-0000-0000-000000000003');
do $$
declare
  v_a constant uuid := '94780000-0000-0000-0000-00000000000a';
  v_b constant uuid := '94780000-0000-0000-0000-00000000000b';
  v_c constant uuid := '94780000-0000-0000-0000-00000000000c';
  v_n constant uuid := '94780000-0000-0000-0000-000000000001';
  v_soon timestamptz := date_trunc('hour', now()) + interval '30 minutes';
begin
  if (select count(*) from provider_time_off) <> 0 then
    raise exception 'FAIL: the client can read time off';
  end if;
  -- Inside the notice (60 min), whatever the hours say.
  if pg_temp.ask(v_a, v_soon) <> '23514:bookings_notice' then
    raise exception 'FAIL: a start inside the notice gave %', pg_temp.ask(v_a, v_soon);
  end if;
  if pg_temp.ask(v_a, pg_temp.at(3, '19:00')) <> '23514:bookings_outside_hours'
     or pg_temp.ask(v_a, pg_temp.at(3, '07:45')) <> '23514:bookings_outside_hours'
     -- 11:45 + 30 min ends inside the lunch break: not inside one interval.
     or pg_temp.ask(v_a, pg_temp.at(3, '11:45')) <> '23514:bookings_outside_hours'
     -- Ending exactly at closing time is fine (the buffer does not count).
     or pg_temp.ask(v_a, pg_temp.at(3, '17:30')) <> 'ok' then
    raise exception 'FAIL: the opening hours of the Luanda day were not applied';
  end if;
  -- The RLS trap: the client sees no time off, and is refused anyway.
  if pg_temp.ask(v_a, pg_temp.at(4, '10:00')) <> '23514:bookings_time_off'
     or pg_temp.ask(v_b, pg_temp.at(4, '10:00')) <> '23514:bookings_time_off' then
    raise exception 'FAIL: a request over the parceiro''s time off passed (the RLS trap): %',
      pg_temp.ask(v_a, pg_temp.at(4, '10:00'));
  end if;
  if pg_temp.ask(v_a, pg_temp.at(5, '10:00')) <> '23514:bookings_time_off'
     or pg_temp.ask(v_b, pg_temp.at(5, '10:00')) <> 'ok' then
    raise exception 'FAIL: an offering''s time off closed the wrong offerings';
  end if;
  if pg_temp.ask(v_a, pg_temp.at(3, '10:02')) <> '23514:bookings_minute' then
    raise exception 'FAIL: a start off a five-minute mark gave %', pg_temp.ask(v_a, pg_temp.at(3, '10:02'));
  end if;
  -- The offering's own hours replace the parceiro's.
  if pg_temp.ask(v_c, pg_temp.at(3, '10:00')) <> '23514:bookings_outside_hours'
     or pg_temp.ask(v_c, pg_temp.at(3, '14:00')) <> 'ok' then
    raise exception 'FAIL: an offering''s own hours did not replace the parceiro''s';
  end if;
  -- No hours anywhere: nothing can be asked.
  if pg_temp.ask('94780000-0000-0000-0000-000000000009', pg_temp.at(3, '10:00')) <> '23514:bookings_outside_hours' then
    raise exception 'FAIL: an offering with no hours at all took a request';
  end if;
  -- Midnight: N is open 00:00-24:00 and lasts 5 minutes; 23:55 ends at
  -- midnight and passes. A window past midnight never does (B, lasting 20
  -- minutes, has no interval past 18:00 anyway; checked with N's own hours).
  if pg_temp.ask(v_n, pg_temp.at(3, '23:55')) <> 'ok' then
    raise exception 'FAIL: an appointment ending at midnight was refused';
  end if;
  -- A home service is refused while home_visits_open is off (0079 keeps
  -- this; with the switch on it needs an address), legacy or not.
  if pg_temp.ask('94780000-0000-0000-0000-00000000000f', pg_temp.at(3, '10:00')) <> '23514:bookings_address_required'
     or pg_temp.refusal(format(
          'insert into bookings (provider_id, client_id, service_id, status, starts_at, ends_at)
           select provider_id, %L, id, %L, %L, %L from services where id = %L',
          '91780000-0000-0000-0000-000000000003', 'requested', pg_temp.at(3, '10:00'), pg_temp.at(3, '12:00'),
          '94780000-0000-0000-0000-00000000000f')) <> '23514:bookings_address_required' then
    raise exception 'FAIL: a client request for a home service was not refused by bookings_address_required';
  end if;
  -- A legacy service keeps its free window.
  if pg_temp.refusal(format(
       'insert into bookings (provider_id, client_id, service_id, status, starts_at, ends_at)
        select provider_id, %L, id, %L, %L, %L from services where id = %L',
       '91780000-0000-0000-0000-000000000003', 'requested', pg_temp.at(3, '03:00'), pg_temp.at(3, '05:17'),
       '94780000-0000-0000-0000-00000000000e')) <> 'ok' then
    raise exception 'FAIL: a legacy service lost its free window';
  end if;
  if (select ends_at from bookings where service_id = '94780000-0000-0000-0000-00000000000e') <> pg_temp.at(3, '05:17')
     or (select appointment from bookings where service_id = '94780000-0000-0000-0000-00000000000e') then
    raise exception 'FAIL: a legacy service''s window was re-shaped';
  end if;
  raise notice 'PASS: as a client, refused by name before the notice, outside the hours, over time off (the RLS trap closed), off a five-minute mark, with no hours, and for a home service; own hours replace the parceiro''s';
end $$;

-- Past midnight: an offering open 22:00-24:00 lasting 60 minutes takes
-- 23:00 and refuses 23:30.
reset role;
select tests_logout();
update services set duration_minutes = 60 where id = '94780000-0000-0000-0000-000000000001';
update provider_working_hours set opens = '22:00' where service_id = '94780000-0000-0000-0000-000000000001';
set role authenticated;
select tests_login_as('91780000-0000-0000-0000-000000000003');
do $$
begin
  if pg_temp.ask('94780000-0000-0000-0000-000000000001', pg_temp.at(6, '23:00')) <> 'ok'
     or pg_temp.ask('94780000-0000-0000-0000-000000000001', pg_temp.at(6, '23:30')) <> '23514:bookings_outside_hours' then
    raise exception 'FAIL: an appointment crossing midnight was not refused';
  end if;
  raise notice 'PASS: no appointment crosses midnight; one ending at 24:00 is taken';
end $$;
reset role;
select tests_logout();
update services set duration_minutes = 5 where id = '94780000-0000-0000-0000-000000000001';
update provider_working_hours set opens = '00:00' where service_id = '94780000-0000-0000-0000-000000000001';

-- ---- 3. who is exempt, and what is never re-judged ----------------------------
set role authenticated;
select tests_login_as('91780000-0000-0000-0000-000000000009');
do $$
begin
  if pg_temp.ask('94780000-0000-0000-0000-00000000000a', pg_temp.at(3, '19:00')) <> 'ok' then
    raise exception 'FAIL: an administrator''s request at 19:00 was refused';
  end if;
  raise notice 'PASS: an administrator is exempt from the request rules';
end $$;
select tests_login_as('91780000-0000-0000-0000-000000000001');
do $$
declare r record;
begin
  -- Occupied time at 03:00 on a day off: walk-ins happen.
  if pg_temp.refusal(format(
       'insert into bookings (provider_id, service_id, status, starts_at, ends_at)
        select provider_id, id, %L, %L, %L from services where id = %L',
       'blocked', pg_temp.at(4, '03:00'), pg_temp.at(4, '04:10'), '94780000-0000-0000-0000-00000000000a')) <> 'ok' then
    raise exception 'FAIL: the parceiro''s occupied time at 03:00 was refused';
  end if;
  select * into r from bookings where status = 'blocked' and service_id = '94780000-0000-0000-0000-00000000000a';
  if r.ends_at <> pg_temp.at(4, '04:10') or r.buffer_minutes <> 0 or not r.appointment then
    raise exception 'FAIL: occupied time did not keep its own window with no buffer: % %', r.ends_at, r.buffer_minutes;
  end if;
  raise notice 'PASS: the parceiro''s own occupied time is exempt, keeps its window and carries no buffer';
end $$;
-- Hours change: the day-3 10:00 cut is now outside them, and the owner
-- still accepts it (an UPDATE that keeps times is never re-judged).
delete from provider_working_hours where provider_id = (select shop from g78) and service_id is null;
insert into provider_working_hours (provider_id, weekday, opens, closes)
select shop, d, '15:00', '16:00' from g78, generate_series(1, 7) d;
do $$
declare v_id uuid;
begin
  select id into v_id from bookings where service_id = '94780000-0000-0000-0000-00000000000a' and starts_at = pg_temp.at(3, '10:00');
  if pg_temp.refusal(format('update bookings set status = %L where id = %L', 'accepted', v_id)) <> 'ok' then
    raise exception 'FAIL: accepting a request made before an hours edit was refused';
  end if;
  if (select ends_at from bookings where id = v_id) <> pg_temp.at(3, '10:30') then
    raise exception 'FAIL: editing hours touched an existing booking';
  end if;
  raise notice 'PASS: an update that keeps times and offering is not re-judged; editing hours leaves bookings alone';
end $$;
-- Back to the full week for what follows.
delete from provider_working_hours where provider_id = (select shop from g78) and service_id is null;
insert into provider_working_hours (provider_id, weekday, opens, closes)
select shop, d, o::time, c::time from g78, generate_series(1, 7) d, (values ('08:00', '12:00'), ('13:00', '18:00')) h(o, c);
reset role;
select tests_logout();

-- ---- 4. capacity counts the buffer --------------------------------------------
-- D: one chair, 30 minutes, 15 after. A hold at 10:00 occupies 10:00-10:45:
-- at limit 1 a hold at 10:40 meets it and one at 10:45 does not (day 8);
-- at limit 2 a hold at 10:30 fits (day 7).
insert into bookings (provider_id, client_id, service_id, status, starts_at, ends_at, total_minor)
select shop, '91780000-0000-0000-0000-000000000003', '94780000-0000-0000-0000-00000000000d', 'confirmed',
       pg_temp.at(d, '10:00'), pg_temp.at(d, '10:00'), 1 from g78, (values (7), (8)) v(d);
do $$
begin
  if (select ends_at from bookings where service_id = '94780000-0000-0000-0000-00000000000d' and starts_at = pg_temp.at(7, '10:00')) <> pg_temp.at(7, '10:30') then
    raise exception 'FAIL: a hold''s end was not derived';
  end if;
  if pg_temp.refusal(format(
       'insert into bookings (provider_id, client_id, service_id, status, starts_at, ends_at, total_minor)
        select provider_id, %L, id, %L, %L, %L, 1 from services where id = %L',
       '91780000-0000-0000-0000-000000000003', 'confirmed', pg_temp.at(7, '10:40'), pg_temp.at(7, '11:10'),
       '94780000-0000-0000-0000-00000000000d')) <> '23P01:bookings_service_capacity' then
    raise exception 'FAIL: a hold inside the previous one''s buffer fitted at limit 1';
  end if;
  if pg_temp.refusal(format(
       'insert into bookings (provider_id, client_id, service_id, status, starts_at, ends_at, total_minor)
        select provider_id, %L, id, %L, %L, %L, 1 from services where id = %L',
       '91780000-0000-0000-0000-000000000003', 'confirmed', pg_temp.at(8, '10:45'), pg_temp.at(8, '11:15'),
       '94780000-0000-0000-0000-00000000000d')) <> 'ok' then
    raise exception 'FAIL: a hold right after the buffer was refused';
  end if;
  raise notice 'PASS: at limit 1 a hold inside the previous buffer is refused, one after it fits';
end $$;
update services set concurrency_limit = 2 where id = '94780000-0000-0000-0000-00000000000d';
do $$
begin
  if pg_temp.refusal(format(
       'insert into bookings (provider_id, client_id, service_id, status, starts_at, ends_at, total_minor)
        select provider_id, %L, id, %L, %L, %L, 1 from services where id = %L',
       '91780000-0000-0000-0000-000000000003', 'confirmed', pg_temp.at(7, '10:30'), pg_temp.at(7, '11:00'),
       '94780000-0000-0000-0000-00000000000d')) <> 'ok' then
    raise exception 'FAIL: at limit 2 the adjacent hold was refused';
  end if;
  raise notice 'PASS: at limit 2 the hold inside the buffer fits';
end $$;
update services set concurrency_limit = 1 where id = '94780000-0000-0000-0000-00000000000d';

-- ---- 5. expiry -------------------------------------------------------------------
-- N lasts 5 minutes, is open all day with no notice: a request 3 hours
-- from now (on a five-minute mark) expires at its start, as does its
-- acceptance; asking for payment keeps 24 h. A request 10 days ahead
-- keeps 48 h; so does a venue's.
set role authenticated;
select tests_login_as('91780000-0000-0000-0000-000000000003');
do $$
declare
  v_start timestamptz := date_trunc('hour', now()) + interval '3 hours';
  v_id uuid;
  r record;
begin
  if pg_temp.ask('94780000-0000-0000-0000-000000000001', v_start) <> 'ok' then
    raise exception 'FAIL: the near request was refused: %', pg_temp.ask('94780000-0000-0000-0000-000000000001', v_start);
  end if;
  select id, expires_at into r from bookings where service_id = '94780000-0000-0000-0000-000000000001' and starts_at = v_start;
  if r.expires_at <> v_start then
    raise exception 'FAIL: a request 3 h ahead expires at %, not at its start %', r.expires_at, v_start;
  end if;
  if pg_temp.ask('94780000-0000-0000-0000-000000000001', pg_temp.at(10, '10:00')) <> 'ok'
     or (select expires_at from bookings where service_id = '94780000-0000-0000-0000-000000000001'
          and starts_at = pg_temp.at(10, '10:00')) <> now() + interval '48 hours' then
    raise exception 'FAIL: a request 10 days ahead does not keep 48 h';
  end if;
  insert into bookings (provider_id, client_id, resource_id, status, starts_at, ends_at)
  select venue, '91780000-0000-0000-0000-000000000003', (select id from resources where provider_id = venue),
         'requested', pg_temp.at(2, '10:00'), pg_temp.at(2, '23:00') from g78;
  if (select expires_at from bookings where provider_id = (select venue from g78)) <> now() + interval '48 hours' then
    raise exception 'FAIL: a venue request no longer keeps 48 h';
  end if;
  raise notice 'PASS: a request expires at its start when that comes first; 48 h otherwise; a venue''s is unchanged';
end $$;
select tests_login_as('91780000-0000-0000-0000-000000000001');
do $$
declare
  v_start timestamptz := date_trunc('hour', now()) + interval '3 hours';
  v_id uuid;
begin
  select id into v_id from bookings where service_id = '94780000-0000-0000-0000-000000000001' and starts_at = v_start;
  update bookings set status = 'accepted' where id = v_id;
  if (select expires_at from bookings where id = v_id) <> v_start then
    raise exception 'FAIL: an accepted appointment expires at %, not at its start', (select expires_at from bookings where id = v_id);
  end if;
  update bookings set status = 'awaiting_payment', total_minor = 100000 where id = v_id;
  if (select expires_at from bookings where id = v_id) <> now() + interval '24 hours' then
    raise exception 'FAIL: awaiting_payment no longer keeps 24 h';
  end if;
  raise notice 'PASS: accepted expires at the start; awaiting_payment keeps 24 h';
end $$;
reset role;
select tests_logout();

-- ---- 6. the visitors' functions --------------------------------------------------
-- D (one chair) holds day 7 at 10:00 and 10:30 (section 4). Anon sees no
-- booking at all, and the answers still hold.
set role anon;
do $$
declare
  v_d constant uuid := '94780000-0000-0000-0000-00000000000d';
  v_a constant uuid := '94780000-0000-0000-0000-00000000000a';
begin
  if (select count(*) from bookings) <> 0 then
    raise exception 'FAIL: a visitor can see bookings';
  end if;
  if service_is_free(v_d, pg_temp.at(7, '10:00')) or service_is_free(v_d, pg_temp.at(7, '10:30'))
     or not service_is_free(v_d, pg_temp.at(7, '14:00')) then
    raise exception 'FAIL: service_is_free does not see the holds anon cannot read';
  end if;
  if exists (select 1 from service_free_slots(v_d, pg_temp.luanda_today() + 7) s where s = pg_temp.at(7, '10:00'))
     or not exists (select 1 from service_free_slots(v_d, pg_temp.luanda_today() + 7) s where s = pg_temp.at(7, '14:00')) then
    raise exception 'FAIL: service_free_slots shows a held start, or hides a free one';
  end if;
  -- Day 4 is time off, day 5 only for the cut until 12:00 (afternoon free).
  if exists (select 1 from service_free_days(v_a, pg_temp.luanda_today(), 14) d where d = pg_temp.luanda_today() + 4)
     or not exists (select 1 from service_free_days(v_a, pg_temp.luanda_today(), 14) d where d = pg_temp.luanda_today() + 5)
     or not exists (select 1 from service_free_days(v_a, pg_temp.luanda_today(), 14) d where d = pg_temp.luanda_today() + 7) then
    raise exception 'FAIL: service_free_days: time off shown free, or a free day hidden';
  end if;
  -- The cut lasts 30 minutes: 08:30 ends as the time off begins; nothing
  -- from 08:35 to 11:55 may start.
  if exists (select 1 from service_free_slots(v_a, pg_temp.luanda_today() + 5) s
              where s > pg_temp.at(5, '08:30') and s < pg_temp.at(5, '12:00'))
     or not exists (select 1 from service_free_slots(v_a, pg_temp.luanda_today() + 5) s where s = pg_temp.at(5, '08:30')) then
    raise exception 'FAIL: the cut''s morning off shows free slots';
  end if;
  -- Out of range: the past, beyond the horizon, too many days.
  if exists (select 1 from service_free_slots(v_a, pg_temp.luanda_today() - 1))
     or exists (select 1 from service_free_slots(v_a, pg_temp.luanda_today() + 61))
     or not exists (select 1 from service_free_slots(v_a, pg_temp.luanda_today() + 60))
     or exists (select 1 from service_free_days(v_a, pg_temp.luanda_today(), 36))
     or exists (select 1 from service_free_days(v_a, pg_temp.luanda_today(), 0))
     or exists (select 1 from service_free_days(v_a, pg_temp.luanda_today() - 10, 14) d where d < pg_temp.luanda_today())
     or exists (select 1 from service_free_days(v_a, pg_temp.luanda_today() + 50, 20) d where d > pg_temp.luanda_today() + 60)
     or service_is_free(v_a, pg_temp.at(61, '10:00'))
     or not service_is_free(v_a, pg_temp.at(60, '10:00')) then
    raise exception 'FAIL: the bounds of the visitors'' functions';
  end if;
  -- Nothing for a hidden parceiro, a retired offering, a legacy one, an
  -- unknown id; the same false for all of them.
  if service_is_free('94780000-0000-0000-0000-000000000003', pg_temp.at(3, '10:00'))
     or service_is_free('94780000-0000-0000-0000-000000000002', pg_temp.at(3, '10:00'))
     or service_is_free('94780000-0000-0000-0000-00000000000e', pg_temp.at(3, '10:00'))
     or service_is_free(gen_random_uuid(), pg_temp.at(3, '10:00'))
     or exists (select 1 from service_free_slots('94780000-0000-0000-0000-000000000003', pg_temp.luanda_today() + 3))
     or exists (select 1 from service_free_slots('94780000-0000-0000-0000-000000000002', pg_temp.luanda_today() + 3))
     or exists (select 1 from service_free_slots('94780000-0000-0000-0000-00000000000e', pg_temp.luanda_today() + 3))
     or exists (select 1 from service_free_days('94780000-0000-0000-0000-000000000003', pg_temp.luanda_today(), 14))
     or exists (select 1 from service_free_days('94780000-0000-0000-0000-000000000002', pg_temp.luanda_today(), 14)) then
    raise exception 'FAIL: a hidden parceiro, a retired, legacy or unknown offering answered';
  end if;
  raise notice 'PASS: as anon, held starts are absent and free ones present though anon sees no booking; nothing out of range or for a hidden, retired, legacy or unknown offering';
end $$;
reset role;

-- The writer's helpers answer a signed-in stranger only about what that
-- stranger could book (slice 59b review). appointment_refusal and
-- booking_appointment_terms are granted to authenticated because the
-- triggers run as the writer, so any account can call them over RPC.
-- Asked about a hidden parceiro, a retired offering or a legacy one, they
-- must not map its private time off or its hours: refusal null, terms
-- "not an appointment". The owner and administrators still get the answer.
set role authenticated;
select tests_login_as('91780000-0000-0000-0000-000000000001');
insert into provider_time_off (provider_id, service_id, starts_at, ends_at)
select hidden, null, pg_temp.at(6, '00:00'), pg_temp.at(7, '00:00') from g78;
insert into provider_time_off (provider_id, service_id, starts_at, ends_at)
select shop, '94780000-0000-0000-0000-000000000002', pg_temp.at(6, '00:00'), pg_temp.at(7, '00:00') from g78;
do $$
declare
  v_hidden constant uuid := '94780000-0000-0000-0000-000000000003';
  v_retired constant uuid := '94780000-0000-0000-0000-000000000002';
  t record;
begin
  -- The owner of the hidden business and of the retired offering.
  if appointment_refusal(v_hidden, pg_temp.at(6, '10:00'), pg_temp.at(6, '10:30')) is distinct from 'bookings_time_off'
     or appointment_refusal(v_retired, pg_temp.at(6, '10:00'), pg_temp.at(6, '10:30')) is distinct from 'bookings_time_off'
     or appointment_refusal(v_hidden, pg_temp.at(3, '01:00'), pg_temp.at(3, '01:30')) is distinct from 'bookings_outside_hours' then
    raise exception 'FAIL: the owner no longer reads the refusals of its own offerings';
  end if;
  select * into t from booking_appointment_terms((select hidden from g78), v_hidden);
  if not t.appointment or t.duration <> 30 then
    raise exception 'FAIL: the owner no longer reads its own offering''s terms';
  end if;
end $$;
select tests_login_as('91780000-0000-0000-0000-000000000003');
do $$
declare
  v_a constant uuid := '94780000-0000-0000-0000-00000000000a';
  v_e constant uuid := '94780000-0000-0000-0000-00000000000e';
  v_hidden constant uuid := '94780000-0000-0000-0000-000000000003';
  v_retired constant uuid := '94780000-0000-0000-0000-000000000002';
  t record;
begin
  if appointment_refusal(v_hidden, pg_temp.at(6, '10:00'), pg_temp.at(6, '10:30')) is not null
     or appointment_refusal(v_hidden, pg_temp.at(3, '01:00'), pg_temp.at(3, '01:30')) is not null
     or appointment_refusal(v_retired, pg_temp.at(6, '10:00'), pg_temp.at(6, '10:30')) is not null
     or appointment_refusal(v_e, pg_temp.at(3, '01:00'), pg_temp.at(3, '01:30')) is not null then
    raise exception 'FAIL: a stranger reads the time off or hours of an offering it cannot book';
  end if;
  select * into t from booking_appointment_terms((select hidden from g78), v_hidden);
  if t.appointment or t.duration is not null or t.buffer <> 0 or t.place is not null then
    raise exception 'FAIL: a stranger reads the terms of a hidden parceiro''s offering: %', t;
  end if;
  select * into t from booking_appointment_terms((select shop from g78), v_retired);
  if t.appointment or t.duration is not null then
    raise exception 'FAIL: a stranger reads the terms of a retired offering: %', t;
  end if;
  -- What the client can book still answers, as asking would.
  if appointment_refusal(v_a, pg_temp.at(3, '19:00'), pg_temp.at(3, '19:30')) is distinct from 'bookings_outside_hours' then
    raise exception 'FAIL: a bookable offering no longer answers its client';
  end if;
  select * into t from booking_appointment_terms((select shop from g78), v_a);
  if not t.appointment or t.duration <> 30 or t.buffer <> 10 then
    raise exception 'FAIL: a bookable offering''s terms no longer answer its client';
  end if;
  raise notice 'PASS: the writer''s helpers tell a stranger nothing about a hidden, retired or legacy offering; the owner and a bookable offering''s client still get the answer';
end $$;
select tests_login_as('91780000-0000-0000-0000-000000000002');
do $$
begin
  if appointment_refusal('94780000-0000-0000-0000-000000000003', pg_temp.at(6, '10:00'), pg_temp.at(6, '10:30')) is not null then
    raise exception 'FAIL: another parceiro reads a hidden parceiro''s time off';
  end if;
end $$;
select tests_login_as('91780000-0000-0000-0000-000000000009');
do $$
begin
  if appointment_refusal('94780000-0000-0000-0000-000000000003', pg_temp.at(6, '10:00'), pg_temp.at(6, '10:30'))
       is distinct from 'bookings_time_off' then
    raise exception 'FAIL: an administrator no longer reads the refusal';
  end if;
end $$;
reset role;

do $$
begin
  -- Only booleans, instants and dates: no count, reason or note can leave.
  if pg_get_function_result('service_is_free(uuid, timestamptz)'::regprocedure) <> 'boolean'
     or pg_get_function_result('service_free_slots(uuid, date)'::regprocedure) <> 'SETOF timestamp with time zone'
     or pg_get_function_result('service_free_days(uuid, date, integer)'::regprocedure) <> 'SETOF date' then
    raise exception 'FAIL: a visitor function returns more than its fact';
  end if;
  if has_function_privilege('anon', 'capacity_pool_count(uuid, uuid, timestamptz, timestamptz, uuid)', 'execute')
     or has_function_privilege('authenticated', 'capacity_pool_count(uuid, uuid, timestamptz, timestamptz, uuid)', 'execute')
     or has_function_privilege('service_role', 'capacity_pool_count(uuid, uuid, timestamptz, timestamptz, uuid)', 'execute')
     or has_function_privilege('anon', 'capacity_pool_ranges(uuid, uuid, timestamptz, timestamptz, uuid)', 'execute')
     or has_function_privilege('authenticated', 'capacity_pool_ranges(uuid, uuid, timestamptz, timestamptz, uuid)', 'execute')
     or has_function_privilege('service_role', 'capacity_pool_ranges(uuid, uuid, timestamptz, timestamptz, uuid)', 'execute')
     or has_function_privilege('authenticated', 'appointment_free_starts(uuid, date, date)', 'execute')
     or has_function_privilege('authenticated', 'appointment_offering(uuid)', 'execute')
     or has_function_privilege('authenticated', 'appointment_rules_readable(uuid, boolean)', 'execute')
     or has_function_privilege('anon', 'appointment_rules_readable(uuid, boolean)', 'execute') then
    raise exception 'FAIL: the pool count or an internal helper is callable by a session role';
  end if;
  if has_function_privilege('anon', 'appointment_refusal(uuid, timestamptz, timestamptz)', 'execute')
     or has_function_privilege('anon', 'booking_appointment_terms(uuid, uuid)', 'execute')
     or not has_function_privilege('authenticated', 'appointment_refusal(uuid, timestamptz, timestamptz)', 'execute')
     or not has_function_privilege('authenticated', 'booking_appointment_terms(uuid, uuid)', 'execute') then
    raise exception 'FAIL: the writer''s helpers are not authenticated-only';
  end if;
  if not has_function_privilege('anon', 'service_is_free(uuid, timestamptz)', 'execute')
     or not has_function_privilege('anon', 'service_free_slots(uuid, date)', 'execute')
     or not has_function_privilege('anon', 'service_free_days(uuid, date, integer)', 'execute') then
    raise exception 'FAIL: a visitor cannot ask the three public questions';
  end if;
  if (select count(*) from pg_proc where proname in ('service_is_free', 'service_free_slots', 'service_free_days',
                                                      'appointment_refusal', 'booking_appointment_terms',
                                                      'capacity_pool_count', 'capacity_pool_ranges',
                                                      'appointment_rules_readable')
        and prosecdef and proconfig @> array['search_path=public, pg_temp']) <> 8 then
    raise exception 'FAIL: a definer function of 0078 lacks a fixed search_path';
  end if;
  raise notice 'PASS: the visitors'' functions return only their fact; the pool count is callable by no session role; the writer''s helpers are authenticated-only';
end $$;

-- ---- 7. the drift guard ---------------------------------------------------------
-- A calendar of its own (seedless): a salon with T (two at once, 45 min,
-- 15 after, step 15) and S (shares the parceiro's pool of 1, 30 min),
-- hours with a lunch break, time off, and random holds of both plus
-- occupied time with no offering. For 200 random starts, service_is_free
-- says yes exactly when a client's request is accepted AND the capacity
-- trigger lets the parceiro confirm it.
select tests_user('91780000-0000-0000-0000-000000000011', 'salao@g78.ao', 'provider');
create temp table g78d on commit drop as
select tests_provider('91780000-0000-0000-0000-000000000011', 'service', 'g78d') as salon;
grant select on g78d to anon, authenticated;
update providers set concurrency_limit = 1 where id = (select salon from g78d);
insert into services (id, provider_id, category_id, name, price_mode, price_minor, fulfilment_model,
                      duration_minutes, buffer_minutes, notice_minutes, slot_step_minutes, concurrency_limit)
select v.id::uuid, salon, (select category_id from providers where id = salon), v.name, 'exact', 1, 'capacity_slot',
       v.dur, v.buf, 60, v.step, v.lim
  from g78d, (values ('94780000-0000-0000-0000-0000000000d1', 'T', 45, 15, 15, 2),
                     ('94780000-0000-0000-0000-0000000000d2', 'S', 30, 0, 30, null)) v(id, name, dur, buf, step, lim);
insert into provider_working_hours (provider_id, weekday, opens, closes)
select salon, d, o::time, c::time from g78d, generate_series(1, 6) d, (values ('09:00', '12:30'), ('14:00', '19:00')) h(o, c);
insert into provider_time_off (provider_id, service_id, starts_at, ends_at)
select salon, null::uuid, pg_temp.at(3, '14:00'), pg_temp.at(3, '16:00') from g78d
union all
select salon, '94780000-0000-0000-0000-0000000000d1', pg_temp.at(5, '09:00'), pg_temp.at(6, '00:00') from g78d;
-- Row by row: a random hold that does not fit is simply not made.
do $$
declare r record;
begin
  perform setseed(0.78);
  for r in
    select random() as k,
           pg_temp.at(1 + (random() * 7)::int, '09:00') + ((random() * 108)::int * interval '5 minutes') as s,
           (array['confirmed', 'awaiting_payment', 'blocked', 'requested'])[1 + floor(random() * 4)::int] as st
      from generate_series(1, 60)
  loop
    begin
      insert into bookings (provider_id, client_id, service_id, status, starts_at, ends_at, total_minor)
      select salon, case when r.st = 'blocked' then null else '91780000-0000-0000-0000-000000000003'::uuid end,
             case when r.k < 0.6 then '94780000-0000-0000-0000-0000000000d1'::uuid
                  when r.k < 0.85 then '94780000-0000-0000-0000-0000000000d2'::uuid end,
             r.st, r.s, r.s + interval '40 minutes', 1
        from g78d;
    exception when exclusion_violation then null;
    end;
  end loop;
end $$;

create or replace function pg_temp.trial(p_service uuid, p_start timestamptz) returns boolean language plpgsql as $$
declare
  v_id uuid;
begin
  begin
    execute 'set local role authenticated';
    perform tests_login_as('91780000-0000-0000-0000-000000000003');
    insert into bookings (provider_id, client_id, service_id, status, starts_at, ends_at)
    select provider_id, '91780000-0000-0000-0000-000000000003', id, 'requested', p_start, p_start
      from services where id = p_service
    returning id into v_id;
    perform tests_login_as('91780000-0000-0000-0000-000000000011');
    update bookings set status = 'accepted' where id = v_id;
    update bookings set status = 'confirmed' where id = v_id;
    raise exception using errcode = 'P0001', message = 'g78 rollback ok';
  exception
    when raise_exception then
      execute 'reset role'; perform tests_logout();
      if sqlerrm = 'g78 rollback ok' then return true; end if;
      raise;
    when check_violation or exclusion_violation then
      execute 'reset role'; perform tests_logout();
      return false;
  end;
end $$;

do $$
declare
  v_disagree text := '';
  v_free int := 0;
  r record;
  v_said boolean;
  v_did boolean;
begin
  perform setseed(0.59);
  for r in
    select (array['94780000-0000-0000-0000-0000000000d1', '94780000-0000-0000-0000-0000000000d2']::uuid[])[1 + (n % 2)] as svc,
           pg_temp.at((random() * 9)::int, '08:00') + ((random() * 144)::int * interval '5 minutes') as s
      from generate_series(1, 200) n
  loop
    execute 'set local role anon';
    v_said := service_is_free(r.svc, r.s);
    execute 'reset role';
    v_did := pg_temp.trial(r.svc, r.s);
    if v_said then v_free := v_free + 1; end if;
    if v_said is distinct from v_did then
      v_disagree := v_disagree || format(' [%s %s: free=%s booked=%s]', r.svc, r.s, v_said, v_did);
    end if;
  end loop;
  if v_disagree <> '' then
    raise exception 'FAIL: service_is_free and the capacity trigger disagree:%', v_disagree;
  end if;
  if v_free < 20 or v_free > 180 then
    raise exception 'FAIL: the drift guard is not exercising both answers (% of 200 free)', v_free;
  end if;
  raise notice 'PASS: service_is_free and the database agree on 200 random starts (% free)', v_free;
end $$;

-- The slots are exactly the grid starts service_is_free calls free.
set role anon;
do $$
declare
  v_svc uuid;
  v_day int;
  v_slots timestamptz[];
  v_grid timestamptz[];
begin
  foreach v_svc in array array['94780000-0000-0000-0000-0000000000d1', '94780000-0000-0000-0000-0000000000d2']::uuid[] loop
    for v_day in 0..8 loop
      select coalesce(array_agg(s order by s), '{}') into v_slots
        from service_free_slots(v_svc, pg_temp.luanda_today() + v_day) s;
      select coalesce(array_agg(g order by g), '{}') into v_grid
        from (select pg_temp.at(v_day, '09:00') + m * interval '1 minute' as g
                from generate_series(0, 600, (select slot_step_minutes from services where id = v_svc)) m) c
       where service_is_free(v_svc, c.g);
      if v_slots <> v_grid then
        raise exception 'FAIL: day +% of %: slots % but service_is_free says %', v_day, v_svc, v_slots, v_grid;
      end if;
    end loop;
  end loop;
  raise notice 'PASS: service_free_slots lists exactly the grid starts service_is_free calls free';
end $$;
reset role;

-- ---- 8. a month of free days, timed ----------------------------------------------
-- 600 holds of T over the next five weeks (made at a high limit, then the
-- limit put back to 3, so some starts are full); the month grid's question
-- must answer well inside lib/appointments.ts's 1500 ms.
update services set concurrency_limit = 1000 where id = '94780000-0000-0000-0000-0000000000d1';
insert into bookings (provider_id, client_id, service_id, status, starts_at, ends_at, total_minor)
select salon, '91780000-0000-0000-0000-000000000003', '94780000-0000-0000-0000-0000000000d1', 'confirmed', s, s, 1
  from g78d, lateral (select pg_temp.at((random() * 34)::int + 1, '09:00') + ((random() * 100)::int * interval '5 minutes') as s
                        from generate_series(1, 600)) b;
update services set concurrency_limit = 3 where id = '94780000-0000-0000-0000-0000000000d1';
set role anon;
do $$
declare
  v_t0 timestamptz := clock_timestamp();
  v_ms numeric;
  v_n int;
begin
  select count(*) into v_n from service_free_days('94780000-0000-0000-0000-0000000000d1', pg_temp.luanda_today(), 35);
  v_ms := extract(epoch from clock_timestamp() - v_t0) * 1000;
  if v_ms > 1500 then
    raise exception 'FAIL: a month of free days took % ms (budget 1500)', round(v_ms);
  end if;
  raise notice 'PASS: a month of free days in % ms with 600 bookings (% days free)', round(v_ms), v_n;
end $$;
reset role;

rollback;
