-- =====================================================================
-- Opening hours, time off and appointment terms (0077, slice 59a).
--
--   * services has the five appointment terms with D2's checks; a new row
--     reads null/0/60/30/null; the parceiro sets them, a visitor cannot;
--     duration, buffer and place are audited, notice and step are not;
--   * «em casa do cliente» is refused to a parceiro while
--     home_visits_open is off (services_home_visits_closed), allowed to an
--     administrator, and an offering already there keeps saving;
--   * provider_working_hours: opens < closes on five-minute marks; at most
--     3 intervals a day per scope; no overlap within a scope, two rows of
--     the parceiro's own hours included (the coalesce trap); an offering's
--     hours belong to its parceiro; public read for public parceiros only;
--     owner and administrator write; anyone else refused;
--   * provider_time_off: D4's shape and caps; owner and administrator
--     only, no anon grant, nothing read by any other signed-in user, and
--     no function a visitor may call reads it;
--   * the grants of both tables, exactly.
--
-- Runs seedless, as the real anon and authenticated roles. Concurrent caps
-- are tests/concurrency-schedules.sh.
-- =====================================================================
\set ON_ERROR_STOP on
begin;

select tests_user('91770000-0000-0000-0000-000000000001', 'barbearia@g77.ao', 'provider');
select tests_user('91770000-0000-0000-0000-000000000002', 'outro@g77.ao',     'provider');
select tests_user('91770000-0000-0000-0000-000000000003', 'cliente@g77.ao',   'client');
select tests_user('91770000-0000-0000-0000-000000000009', 'admin@g77.ao',     'admin');

-- The owner's public barbearia and its unpublished second business; the
-- stranger's own public business.
create temp table g77 on commit drop as
select tests_provider('91770000-0000-0000-0000-000000000001', 'service', 'g77')        as shop,
       tests_provider('91770000-0000-0000-0000-000000000001', 'service', 'g77b', false) as hidden,
       tests_provider('91770000-0000-0000-0000-000000000002', 'service', 'g77x')        as other;
insert into services (id, provider_id, category_id, name, price_mode, price_minor)
select '94770000-0000-0000-0000-000000000001', shop, (select category_id from providers where id = shop),
       'Corte de cabelo', 'exact', 500000 from g77;
insert into services (id, provider_id, category_id, name, price_mode, price_minor)
select '94770000-0000-0000-0000-000000000002', shop, (select category_id from providers where id = shop),
       'Corte ao domicílio', 'exact', 900000 from g77;
insert into services (id, provider_id, category_id, name, price_mode, price_minor)
select '94770000-0000-0000-0000-000000000009', other, (select category_id from providers where id = other),
       'Serviço do outro', 'exact', 100000 from g77;
grant select on g77 to anon, authenticated;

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

-- ---- 1. the terms: defaults and checks --------------------------------------
do $$
declare
  r record;
  v_cut constant uuid := '94770000-0000-0000-0000-000000000001';
begin
  select duration_minutes, buffer_minutes, notice_minutes, slot_step_minutes, service_place into r
    from services where id = v_cut;
  if r.duration_minutes is not null or r.buffer_minutes <> 0 or r.notice_minutes <> 60
     or r.slot_step_minutes <> 30 or r.service_place is not null then
    raise exception 'FAIL: a service reads %, not null/0/60/30/null', r;
  end if;
  if pg_temp.refusal(format('update services set duration_minutes = 7 where id = %L', v_cut)) <> '23514:services_duration_minutes'
     or pg_temp.refusal(format('update services set duration_minutes = 0 where id = %L', v_cut)) <> '23514:services_duration_minutes'
     or pg_temp.refusal(format('update services set duration_minutes = 725 where id = %L', v_cut)) <> '23514:services_duration_minutes'
     or pg_temp.refusal(format('update services set buffer_minutes = 3 where id = %L', v_cut)) <> '23514:services_buffer_minutes'
     or pg_temp.refusal(format('update services set buffer_minutes = 245 where id = %L', v_cut)) <> '23514:services_buffer_minutes'
     or pg_temp.refusal(format('update services set notice_minutes = -1 where id = %L', v_cut)) <> '23514:services_notice_minutes'
     or pg_temp.refusal(format('update services set notice_minutes = 10081 where id = %L', v_cut)) <> '23514:services_notice_minutes'
     or pg_temp.refusal(format('update services set slot_step_minutes = 25 where id = %L', v_cut)) <> '23514:services_slot_step_minutes'
     or pg_temp.refusal(format('update services set service_place = %L where id = %L', 'home', v_cut)) <> '23514:services_service_place' then
    raise exception 'FAIL: a term outside D2''s checks was accepted, or refused under another name';
  end if;
  if pg_temp.refusal(format('update services set duration_minutes = 720, buffer_minutes = 240, notice_minutes = 10080,
                                    slot_step_minutes = 10, service_place = %L where id = %L', 'remote', v_cut)) <> 'ok'
     or pg_temp.refusal(format('update services set duration_minutes = 5, buffer_minutes = 0, notice_minutes = 0,
                                    slot_step_minutes = 60, service_place = null where id = %L', v_cut)) <> 'ok' then
    raise exception 'FAIL: the edges of D2''s checks were refused';
  end if;
  update services set duration_minutes = null, notice_minutes = 60, slot_step_minutes = 30 where id = v_cut;
  raise notice 'PASS: services carry the five terms with D2''s checks, and a service reads null/0/60/30/null';
end $$;

-- ---- 2. the parceiro sets them, a visitor cannot; the audit ---------------
-- Audit rows are append-only: count the ones after this mark.
create temp table g77_mark on commit drop as select coalesce(max(id), 0) as id from audit_log;
set role authenticated;
select tests_login_as('91770000-0000-0000-0000-000000000001');
update services set duration_minutes = 30, buffer_minutes = 10, notice_minutes = 120,
                    slot_step_minutes = 15, service_place = 'at_provider'
 where id = '94770000-0000-0000-0000-000000000001';
update services set notice_minutes = 180, slot_step_minutes = 20 where id = '94770000-0000-0000-0000-000000000001';
-- The stranger's update matches nothing (RLS).
select tests_login_as('91770000-0000-0000-0000-000000000002');
update services set duration_minutes = 60 where id = '94770000-0000-0000-0000-000000000001';
reset role;
do $$
declare r record;
begin
  select duration_minutes, buffer_minutes, notice_minutes, slot_step_minutes, service_place into r
    from services where id = '94770000-0000-0000-0000-000000000001';
  if (r.duration_minutes, r.buffer_minutes, r.notice_minutes, r.slot_step_minutes, r.service_place)
     is distinct from (30, 10, 180, 20, 'at_provider'::text) then
    raise exception 'FAIL: the owner''s terms did not land, or the stranger''s did: %', r;
  end if;
  -- One audit row: duration, buffer and place, by the owner. The second
  -- update changed only notice and step, which are not audited.
  if (select count(*) from audit_log where target_id = '94770000-0000-0000-0000-000000000001' and id > (select id from g77_mark)) <> 1
     or (select after from audit_log where target_id = '94770000-0000-0000-0000-000000000001' and id > (select id from g77_mark))
        is distinct from '{"duration_minutes": 30, "buffer_minutes": 10, "service_place": "at_provider"}'::jsonb
     or (select actor_id from audit_log where target_id = '94770000-0000-0000-0000-000000000001' and id > (select id from g77_mark))
        is distinct from '91770000-0000-0000-0000-000000000001'::uuid then
    raise exception 'FAIL: the audit did not record duration, buffer and place (only), by the owner: %',
      (select array_agg(after) from audit_log where target_id = '94770000-0000-0000-0000-000000000001' and id > (select id from g77_mark));
  end if;
  raise notice 'PASS: the parceiro sets the terms, a stranger changes nothing, and duration, buffer and place are audited';
end $$;

set role anon;
select tests_logout();
do $$
begin
  if pg_temp.refusal($q$update services set duration_minutes = 45 where id = '94770000-0000-0000-0000-000000000001'$q$) <> '42501:-' then
    raise exception 'FAIL: a visitor could update a service';
  end if;
  raise notice 'PASS: a visitor cannot set an offering''s terms';
end $$;
reset role;

-- ---- 3. «em casa do cliente» waits for the switch ---------------------------
do $$
begin
  if (select is_on from platform_switches where key = 'home_visits_open') is distinct from false then
    raise exception 'FAIL: home_visits_open is missing or not off';
  end if;
  if has_function_privilege('anon', 'home_visits_open()', 'execute')
     or not has_function_privilege('authenticated', 'home_visits_open()', 'execute') then
    raise exception 'FAIL: home_visits_open() is a visitor''s to call, or not a signed-in writer''s';
  end if;
  raise notice 'PASS: platform_switches.home_visits_open exists and is off';
end $$;

set role authenticated;
select tests_login_as('91770000-0000-0000-0000-000000000001');
do $$
begin
  if pg_temp.refusal($q$update services set service_place = 'at_client'
                         where id = '94770000-0000-0000-0000-000000000002'$q$) <> '23514:services_home_visits_closed' then
    raise exception 'FAIL: a parceiro moved an offering to the client''s home while the switch is off';
  end if;
  if pg_temp.refusal($q$insert into services (provider_id, category_id, name, price_mode, price_minor, service_place)
                        select shop, (select category_id from providers where id = shop), 'Novo ao domicílio',
                               'exact', 1000, 'at_client' from g77$q$) <> '23514:services_home_visits_closed' then
    raise exception 'FAIL: a parceiro created an offering at the client''s home while the switch is off';
  end if;
  raise notice 'PASS: a parceiro cannot choose «em casa do cliente» while home_visits_open is off';
end $$;
select tests_login_as('91770000-0000-0000-0000-000000000009');
update services set service_place = 'at_client' where id = '94770000-0000-0000-0000-000000000002';
select tests_login_as('91770000-0000-0000-0000-000000000001');
do $$
begin
  -- Set by an administrator: the owner keeps saving it while the switch is off.
  if pg_temp.refusal($q$update services set price_minor = 950000, duration_minutes = 60
                         where id = '94770000-0000-0000-0000-000000000002'$q$) <> 'ok' then
    raise exception 'FAIL: an offering already at the client''s home could not be saved while the switch is off';
  end if;
  raise notice 'PASS: an administrator may set «em casa do cliente», and the owner keeps saving that offering';
end $$;
reset role;
update platform_switches set is_on = true where key = 'home_visits_open';
set role authenticated;
select tests_login_as('91770000-0000-0000-0000-000000000001');
do $$
begin
  if pg_temp.refusal($q$update services set service_place = 'at_client'
                         where id = '94770000-0000-0000-0000-000000000001'$q$) <> 'ok' then
    raise exception 'FAIL: a parceiro could not choose «em casa do cliente» once the switch is on';
  end if;
  update services set service_place = 'at_provider' where id = '94770000-0000-0000-0000-000000000001';
  raise notice 'PASS: once the switch is on, the parceiro chooses «em casa do cliente»';
end $$;
reset role;
update platform_switches set is_on = false where key = 'home_visits_open';

-- ---- 4. opening hours: shape, caps and the coalesce trap ---------------------
set role authenticated;
select tests_login_as('91770000-0000-0000-0000-000000000001');
insert into provider_working_hours (provider_id, weekday, opens, closes)
select shop, 1, '08:00'::time, '12:00'::time from g77 union all
select shop, 1, '13:00', '15:00' from g77 union all
select shop, 1, '15:00', '18:00' from g77 union all          -- touches, does not overlap
select shop, 2, '08:00', '24:00' from g77;                   -- to the end of the day
do $$
begin
  if pg_temp.refusal($q$insert into provider_working_hours (provider_id, weekday, opens, closes)
                        select shop, 3, '12:00', '12:00' from g77$q$) <> '23514:provider_working_hours_order'
     or pg_temp.refusal($q$insert into provider_working_hours (provider_id, weekday, opens, closes)
                        select shop, 3, '14:00', '09:00' from g77$q$) <> '23514:provider_working_hours_order'
     or pg_temp.refusal($q$insert into provider_working_hours (provider_id, weekday, opens, closes)
                        select shop, 3, '09:07', '10:00' from g77$q$) <> '23514:provider_working_hours_minute'
     or pg_temp.refusal($q$insert into provider_working_hours (provider_id, weekday, opens, closes)
                        select shop, 8, '09:00', '10:00' from g77$q$) <> '23514:provider_working_hours_weekday' then
    raise exception 'FAIL: an interval of the wrong shape was accepted, or refused under another name';
  end if;
  -- A 4th interval on Monday.
  if pg_temp.refusal($q$insert into provider_working_hours (provider_id, weekday, opens, closes)
                        select shop, 1, '19:00', '20:00' from g77$q$) <> '23514:provider_working_hours_per_day' then
    raise exception 'FAIL: a 4th interval on one day was accepted';
  end if;
  -- Moving a Tuesday interval onto Monday is a 4th interval too.
  if pg_temp.refusal($q$update provider_working_hours set weekday = 1, opens = '19:00', closes = '20:00'
                         where weekday = 2$q$) <> '23514:provider_working_hours_per_day' then
    raise exception 'FAIL: an update made a 4th interval on one day';
  end if;
  -- Two rows of the parceiro's own hours (service_id null) that overlap.
  if pg_temp.refusal($q$insert into provider_working_hours (provider_id, weekday, opens, closes)
                        select shop, 2, '10:00', '11:00' from g77$q$) <> '23P01:provider_working_hours_no_overlap' then
    raise exception 'FAIL: two overlapping intervals of the parceiro''s own hours were accepted (the coalesce trap)';
  end if;
  raise notice 'PASS: opening hours: opens < closes on five-minute marks, at most 3 a day, no overlap in the parceiro''s own hours';
end $$;

-- An offering's own hours are another scope: the same times are fine there,
-- but they clash within it.
insert into provider_working_hours (provider_id, service_id, weekday, opens, closes)
select shop, '94770000-0000-0000-0000-000000000002'::uuid, 6, '08:00'::time, '12:00'::time from g77 union all
select shop, '94770000-0000-0000-0000-000000000002', 2, '10:00', '11:00' from g77;
do $$
begin
  if pg_temp.refusal($q$insert into provider_working_hours (provider_id, service_id, weekday, opens, closes)
                        select shop, '94770000-0000-0000-0000-000000000002', 6, '11:00', '13:00' from g77$q$)
       <> '23P01:provider_working_hours_no_overlap' then
    raise exception 'FAIL: two overlapping intervals of one offering were accepted';
  end if;
  -- Another parceiro's offering is not a scope of this one.
  if pg_temp.refusal($q$insert into provider_working_hours (provider_id, service_id, weekday, opens, closes)
                        select shop, '94770000-0000-0000-0000-000000000009', 6, '08:00', '12:00' from g77$q$)
       <> '23514:provider_working_hours_service' then
    raise exception 'FAIL: hours for another parceiro''s offering were accepted';
  end if;
  raise notice 'PASS: an offering''s own hours are their own scope, and belong to its parceiro';
end $$;

-- The owner's unpublished business has hours too.
insert into provider_working_hours (provider_id, weekday, opens, closes)
select hidden, 1, '09:00', '17:00' from g77;

-- The stranger: reads the public shop's hours, writes none of them.
select tests_login_as('91770000-0000-0000-0000-000000000002');
do $$
declare v_n int;
begin
  if (select count(*) from provider_working_hours where provider_id = (select shop from g77)) <> 6 then
    raise exception 'FAIL: a signed-in user does not read a public parceiro''s hours';
  end if;
  if exists (select 1 from provider_working_hours where provider_id = (select hidden from g77)) then
    raise exception 'FAIL: a signed-in user reads an unpublished parceiro''s hours';
  end if;
  if pg_temp.refusal($q$insert into provider_working_hours (provider_id, weekday, opens, closes)
                        select shop, 4, '09:00', '10:00' from g77$q$) <> '42501:-' then
    raise exception 'FAIL: another parceiro added hours to this one';
  end if;
  update provider_working_hours set closes = '23:00' where provider_id = (select shop from g77);
  get diagnostics v_n = row_count;
  if v_n <> 0 then raise exception 'FAIL: another parceiro changed this one''s hours'; end if;
  delete from provider_working_hours where provider_id = (select shop from g77);
  get diagnostics v_n = row_count;
  if v_n <> 0 then raise exception 'FAIL: another parceiro removed this one''s hours'; end if;
  raise notice 'PASS: another parceiro reads a public parceiro''s hours and changes none';
end $$;

-- A client: reads, cannot write.
select tests_login_as('91770000-0000-0000-0000-000000000003');
do $$
begin
  if pg_temp.refusal($q$insert into provider_working_hours (provider_id, weekday, opens, closes)
                        select shop, 4, '09:00', '10:00' from g77$q$) <> '42501:-' then
    raise exception 'FAIL: a client added opening hours';
  end if;
  raise notice 'PASS: a client cannot write opening hours';
end $$;

-- An administrator writes any parceiro's hours.
select tests_login_as('91770000-0000-0000-0000-000000000009');
insert into provider_working_hours (provider_id, weekday, opens, closes)
select other, 7, '10:00', '14:00' from g77;
update provider_working_hours set closes = '19:00' where provider_id = (select shop from g77) and weekday = 1 and opens = '15:00';
reset role;

set role anon;
select tests_logout();
do $$
begin
  if (select count(*) from provider_working_hours where provider_id = (select shop from g77)) <> 6
     or (select count(*) from provider_working_hours where provider_id = (select other from g77)) <> 1 then
    raise exception 'FAIL: a visitor does not read public parceiros'' hours';
  end if;
  if exists (select 1 from provider_working_hours where provider_id = (select hidden from g77)) then
    raise exception 'FAIL: a visitor reads an unpublished parceiro''s hours';
  end if;
  if pg_temp.refusal($q$insert into provider_working_hours (provider_id, weekday, opens, closes)
                        select shop, 4, '09:00', '10:00' from g77$q$) <> '42501:-'
     or pg_temp.refusal($q$delete from provider_working_hours$q$) <> '42501:-' then
    raise exception 'FAIL: a visitor wrote opening hours';
  end if;
  raise notice 'PASS: a visitor reads public parceiros'' hours only, and writes none';
end $$;
reset role;

do $$
begin
  if (select closes from provider_working_hours where provider_id = (select shop from g77) and weekday = 1 and opens = '15:00')
     <> '19:00' then
    raise exception 'FAIL: the administrator''s change did not land';
  end if;
  raise notice 'PASS: an administrator writes any parceiro''s hours';
end $$;

-- ---- 5. time off: shape and caps ---------------------------------------------
set role authenticated;
select tests_login_as('91770000-0000-0000-0000-000000000001');
insert into provider_time_off (provider_id, starts_at, ends_at, note)
select shop, now() + interval '10 days', now() + interval '17 days', 'Férias da equipa' from g77;
insert into provider_time_off (provider_id, service_id, starts_at, ends_at)
select shop, '94770000-0000-0000-0000-000000000002', now() + interval '2 days', now() + interval '3 days' from g77;
do $$
begin
  if pg_temp.refusal($q$insert into provider_time_off (provider_id, starts_at, ends_at)
                        select shop, now() + interval '2 days', now() + interval '1 day' from g77$q$) <> '23514:provider_time_off_order'
     or pg_temp.refusal($q$insert into provider_time_off (provider_id, starts_at, ends_at)
                        select shop, now() + interval '1 day', now() + interval '1 day' from g77$q$) <> '23514:provider_time_off_order'
     or pg_temp.refusal($q$insert into provider_time_off (provider_id, starts_at, ends_at)
                        select shop, now() + interval '1 day', now() + interval '368 days' from g77$q$) <> '23514:provider_time_off_length'
     or pg_temp.refusal($q$insert into provider_time_off (provider_id, starts_at, ends_at)
                        select shop, now() - interval '3 days', now() - interval '1 day' from g77$q$) <> '23514:provider_time_off_past'
     or pg_temp.refusal($q$insert into provider_time_off (provider_id, starts_at, ends_at, note)
                        select shop, now() + interval '1 day', now() + interval '2 days', repeat('x', 301) from g77$q$) <> '23514:provider_time_off_note'
     or pg_temp.refusal($q$insert into provider_time_off (provider_id, service_id, starts_at, ends_at)
                        select shop, '94770000-0000-0000-0000-000000000009', now() + interval '1 day', now() + interval '2 days' from g77$q$)
          <> '23514:provider_time_off_service' then
    raise exception 'FAIL: time off of the wrong shape was accepted, or refused under another name';
  end if;
  -- 366 days is the longest allowed; one that began and still runs is fine.
  if pg_temp.refusal($q$insert into provider_time_off (provider_id, starts_at, ends_at)
                        select shop, now() + interval '400 days', now() + interval '766 days' from g77$q$) <> 'ok'
     or pg_temp.refusal($q$insert into provider_time_off (provider_id, starts_at, ends_at)
                        select shop, now() - interval '1 day', now() + interval '1 hour' from g77$q$) <> 'ok' then
    raise exception 'FAIL: a 366-day period, or one already running, was refused';
  end if;
  raise notice 'PASS: time off: ends after it starts, at most 366 days, ends in the future, a short note, its own parceiro''s offering';
end $$;
reset role;

-- The cap: 200 periods still to come. Past ones do not count; they are
-- put in with the guard off, as time makes them.
alter table provider_time_off disable trigger provider_time_off_guard;
insert into provider_time_off (provider_id, starts_at, ends_at)
select shop, now() - interval '30 days' + g * interval '1 minute', now() - interval '20 days' from g77, generate_series(1, 5) g;
alter table provider_time_off enable trigger provider_time_off_guard;
set role authenticated;
select tests_login_as('91770000-0000-0000-0000-000000000001');
insert into provider_time_off (provider_id, starts_at, ends_at)
select shop, now() + g * interval '1 day', now() + g * interval '1 day' + interval '1 hour'
  from g77, generate_series(1, 200 - (select count(*)::int from provider_time_off
                                       where provider_id = (select shop from g77) and ends_at > now())) g;
do $$
declare v_id uuid;
begin
  if pg_temp.refusal($q$insert into provider_time_off (provider_id, starts_at, ends_at)
                        select shop, now() + interval '300 days', now() + interval '301 days' from g77$q$) <> '23514:provider_time_off_limit' then
    raise exception 'FAIL: a 201st period still to come was accepted';
  end if;
  -- Editing the note of one of the 200 is not a 201st.
  select id into v_id from provider_time_off where provider_id = (select shop from g77) and ends_at > now() and note is null limit 1;
  if pg_temp.refusal(format('update provider_time_off set note = %L where id = %L', 'Ajuste', v_id)) <> 'ok' then
    raise exception 'FAIL: editing one of 200 periods was refused as a 201st';
  end if;
  raise notice 'PASS: at most 200 periods still to come per parceiro; past ones do not count';
end $$;
-- With 200 to come, a past period's note is still editable: the edit adds
-- nothing to come. Moving it to end in the future would be a 201st.
do $$
declare v_past uuid;
begin
  select id into v_past from provider_time_off where provider_id = (select shop from g77) and ends_at < now() limit 1;
  if pg_temp.refusal(format('update provider_time_off set note = %L where id = %L', 'Nota antiga', v_past)) <> 'ok' then
    raise exception 'FAIL: with 200 periods to come, editing a past period''s note was refused';
  end if;
  if pg_temp.refusal(format('update provider_time_off set ends_at = now() + interval ''400 days'' where id = %L', v_past))
     <> '23514:provider_time_off_limit' then
    raise exception 'FAIL: with 200 periods to come, a past period moved into the future was accepted as a 201st';
  end if;
  raise notice 'PASS: at 200 to come, a past note stays editable and a past period cannot come back as a 201st';
end $$;
-- Free one place for what follows.
delete from provider_time_off where provider_id = (select shop from g77) and starts_at > now() + interval '150 days'
                                and note is null and service_id is null
                                and starts_at < now() + interval '399 days';
reset role;

-- A past period's note can still be edited: its times did not change.
create temp table g77_past on commit drop as
select id from provider_time_off where provider_id = (select shop from g77) and ends_at < now() limit 1;
grant select on g77_past to authenticated;
set role authenticated;
select tests_login_as('91770000-0000-0000-0000-000000000001');
do $$
begin
  if pg_temp.refusal($q$update provider_time_off set note = 'Já passou' where id = (select id from g77_past)$q$) <> 'ok'
     or pg_temp.refusal($q$update provider_time_off set ends_at = now() - interval '1 hour'
                           where id = (select id from g77_past)$q$) <> '23514:provider_time_off_past' then
    raise exception 'FAIL: a past period''s note could not be edited, or it was moved to end in the past again';
  end if;
  if (select note from provider_time_off where id = (select id from g77_past)) is distinct from 'Já passou' then
    raise exception 'FAIL: the note of a past period did not change';
  end if;
  raise notice 'PASS: a past period keeps its note editable, and cannot be moved to end in the past';
end $$;
reset role;

-- ---- 6. time off is private ----------------------------------------------------
select tests_login_as('91770000-0000-0000-0000-000000000002');
set role authenticated;
do $$
declare v_n int;
begin
  if exists (select 1 from provider_time_off) then
    raise exception 'FAIL: another parceiro reads this one''s time off';
  end if;
  if pg_temp.refusal($q$insert into provider_time_off (provider_id, starts_at, ends_at)
                        select shop, now() + interval '1 day', now() + interval '2 days' from g77$q$) <> '42501:-' then
    raise exception 'FAIL: another parceiro added time off to this one';
  end if;
  delete from provider_time_off;
  get diagnostics v_n = row_count;
  if v_n <> 0 then raise exception 'FAIL: another parceiro removed this one''s time off'; end if;
  raise notice 'PASS: another parceiro neither reads nor writes this one''s time off';
end $$;
select tests_login_as('91770000-0000-0000-0000-000000000003');
do $$
begin
  if exists (select 1 from provider_time_off) then
    raise exception 'FAIL: a client reads a parceiro''s time off';
  end if;
  raise notice 'PASS: a client reads no time off';
end $$;
select tests_login_as('91770000-0000-0000-0000-000000000001');
do $$
begin
  if (select count(*) from provider_time_off where note = 'Férias da equipa') <> 1 then
    raise exception 'FAIL: the owner does not read their own time off';
  end if;
  raise notice 'PASS: the owner reads their own time off';
end $$;
select tests_login_as('91770000-0000-0000-0000-000000000009');
do $$
begin
  if (select count(*) from provider_time_off where note = 'Férias da equipa') <> 1 then
    raise exception 'FAIL: an administrator does not read a parceiro''s time off';
  end if;
  insert into provider_time_off (provider_id, starts_at, ends_at)
  select other, now() + interval '5 days', now() + interval '6 days' from g77;
  raise notice 'PASS: an administrator reads and writes any parceiro''s time off';
end $$;
reset role;

set role anon;
select tests_logout();
do $$
begin
  if pg_temp.refusal($q$select count(*) from provider_time_off$q$) <> '42501:-' then
    raise exception 'FAIL: a visitor may read provider_time_off';
  end if;
  raise notice 'PASS: a visitor has no access to time off at all';
end $$;
reset role;

-- No function a visitor may call, and no view, reads it: the note never
-- reaches a public query.
do $$
declare v_bad text;
begin
  select string_agg(p.proname, ', ') into v_bad
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.prosrc ilike '%provider_time_off%'
     and p.prorettype <> 'trigger'::regtype
     and has_function_privilege('anon', p.oid, 'execute');
  if v_bad is not null then
    raise exception 'FAIL: a function a visitor may call reads provider_time_off: %', v_bad;
  end if;
  select string_agg(c.relname, ', ') into v_bad
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind in ('v', 'm')
     and pg_get_viewdef(c.oid) ilike '%provider_time_off%';
  if v_bad is not null then
    raise exception 'FAIL: a view reads provider_time_off: %', v_bad;
  end if;
  raise notice 'PASS: no visitor-callable function and no view reads time off';
end $$;

-- ---- 7. grants, exactly ------------------------------------------------------
do $$
declare
  v_got text;
  v_want text;
begin
  for v_got, v_want in
    select string_agg(r || ':' || p, ',' order by r, p) filter (where has_table_privilege(r, t, p)), w
      from (values ('provider_working_hours', 'anon:SELECT,authenticated:DELETE,authenticated:INSERT,authenticated:SELECT,authenticated:UPDATE'),
                   ('provider_time_off',      'authenticated:DELETE,authenticated:INSERT,authenticated:SELECT,authenticated:UPDATE')) x(t, w)
     cross join unnest(array['anon', 'authenticated']) r
     cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) p
     group by t, w
  loop
    if v_got is distinct from v_want then
      raise exception 'FAIL: grants are %, not %', v_got, v_want;
    end if;
  end loop;
  if not (has_table_privilege('service_role', 'provider_working_hours', 'select')
          and has_table_privilege('service_role', 'provider_time_off', 'delete')) then
    raise exception 'FAIL: service_role lost its grants';
  end if;
  if not (select relrowsecurity from pg_class where oid = 'provider_working_hours'::regclass)
     or not (select relrowsecurity from pg_class where oid = 'provider_time_off'::regclass) then
    raise exception 'FAIL: RLS is off on a 0077 table';
  end if;
  raise notice 'PASS: both 0077 tables carry exactly the grants of D3 and D4, under RLS';
end $$;

-- The lock a week's save takes before its DELETE: a signed-in writer's and
-- the server's, never a visitor's, and never a definer.
do $$
begin
  if has_function_privilege('anon', 'provider_working_hours_lock(uuid)', 'execute')
     or not has_function_privilege('authenticated', 'provider_working_hours_lock(uuid)', 'execute')
     or not has_function_privilege('service_role', 'provider_working_hours_lock(uuid)', 'execute')
     or (select prosecdef from pg_proc where oid = 'provider_working_hours_lock(uuid)'::regprocedure) then
    raise exception 'FAIL: provider_working_hours_lock() has the wrong grants, or runs as its owner';
  end if;
  raise notice 'PASS: the hours lock is callable by authenticated and service_role only, as the caller';
end $$;

rollback;
