-- =====================================================================
-- Each offering decides how it is booked (0053, slice 56).
--
--   * a new service takes its supplier's behaviour; only an administrator
--     changes it (or the per-service capacity);
--   * capacity_slot counts per offering, against its own limit;
--   * exclusive_slot needs a space and is decided by the exclusion
--     constraint; on_request holds nothing;
--   * a booking names a service of the same supplier, still on sale;
--   * a booking keeps its shape when its service is changed later;
--   * every refusal carries a constraint name the app maps.
--
-- Bookings without a service are tests/sql/01_constraint.sql and
-- tests/concurrency.sh, both unchanged. Runs seedless.
-- =====================================================================
\set ON_ERROR_STOP on
begin;

select tests_user('91560000-0000-0000-0000-000000000001', 'limpezas@g56.ao', 'provider');
select tests_user('91560000-0000-0000-0000-000000000002', 'salao@g56.ao',    'provider');
select tests_user('91560000-0000-0000-0000-000000000003', 'cliente@g56.ao',  'client');
select tests_user('91560000-0000-0000-0000-000000000009', 'admin@g56.ao',    'admin');

create temp table g56 on commit drop as
select tests_provider('91560000-0000-0000-0000-000000000001', 'service', 'g56') as svc,
       tests_provider('91560000-0000-0000-0000-000000000002', 'venue',   'g56') as ven;
grant select on g56 to authenticated;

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

-- ---- 1. a new service takes its supplier's behaviour ---------------------
set role authenticated;
select tests_login_as('91560000-0000-0000-0000-000000000001');
insert into services (id, provider_id, category_id, name, price_mode, price_minor, price_unit)
select '94560000-0000-0000-0000-000000000001', svc, (select category_id from providers where id = svc),
       'Limpeza (3 equipas)', 'exact', 100000, 'event' from g56;
insert into services (id, provider_id, category_id, name, price_mode, price_minor, price_unit)
select '94560000-0000-0000-0000-000000000002', svc, (select category_id from providers where id = svc),
       'Limpeza profunda', 'exact', 200000, 'event' from g56;
insert into services (id, provider_id, category_id, name, price_mode, price_minor, price_unit)
select '94560000-0000-0000-0000-000000000003', svc, (select category_id from providers where id = svc),
       'Obra por orçamento', 'on_request', null, 'event' from g56;
select tests_login_as('91560000-0000-0000-0000-000000000002');
insert into services (id, provider_id, category_id, name, price_mode, price_minor, price_unit)
select '94560000-0000-0000-0000-000000000011', ven, (select category_id from providers where id = ven),
       'Aluguer do salão', 'exact', 900000, 'event' from g56;
insert into services (id, provider_id, category_id, name, price_mode, price_minor, price_unit)
select '94560000-0000-0000-0000-000000000012', ven, (select category_id from providers where id = ven),
       'Fotografia do evento', 'exact', 300000, 'event' from g56;
do $$
begin
  if (select fulfilment_model from services where id = '94560000-0000-0000-0000-000000000011') <> 'exclusive_slot'
     or (select fulfilment_model from services where id = '94560000-0000-0000-0000-000000000001') <> 'capacity_slot' then
    raise exception 'FAIL: a new service did not take its supplier''s behaviour';
  end if;
  raise notice 'PASS: a new service takes its supplier''s behaviour (venue: whole date; service: time windows)';
end $$;

-- ---- 2. only an administrator changes it ----------------------------------
do $$
begin
  if pg_temp.refusal($q$update services set fulfilment_model = 'on_request'
                         where id = '94560000-0000-0000-0000-000000000011'$q$) <> '42501:-' then
    raise exception 'FAIL: a supplier changed how their offering is booked';
  end if;
  if pg_temp.refusal($q$insert into services (provider_id, category_id, name, price_mode, price_minor, price_unit, concurrency_limit)
                        select ven, (select category_id from providers where id = ven), 'X', 'exact', 1, 'event', 50 from g56$q$) <> '42501:-' then
    raise exception 'FAIL: a supplier created an offering with their own capacity';
  end if;
  raise notice 'PASS: a supplier cannot set or change an offering''s model or capacity';
end $$;
select tests_login_as('91560000-0000-0000-0000-000000000009');
update services set concurrency_limit = 3 where id = '94560000-0000-0000-0000-000000000001';
update services set fulfilment_model = 'on_request' where id = '94560000-0000-0000-0000-000000000003';
update services set fulfilment_model = 'capacity_slot' where id = '94560000-0000-0000-0000-000000000012';
do $$
begin
  if not exists (select 1 from audit_log where target_type = 'service'
                  and target_id = '94560000-0000-0000-0000-000000000001' and after ->> 'concurrency_limit' = '3') then
    raise exception 'FAIL: changing an offering''s capacity left no audit row';
  end if;
  raise notice 'PASS: an administrator sets model and capacity, and it is audited';
end $$;
reset role;

-- ---- 3. capacity_slot counts per offering ---------------------------------
-- S1: 3 at once. S2: no limit of its own, so the supplier's 1.
do $$
declare v_svc uuid := (select svc from g56); v_res text;
begin
  for i in 1..3 loop
    insert into bookings (provider_id, client_id, service_id, status, starts_at, ends_at)
    values (v_svc, '91560000-0000-0000-0000-000000000003', '94560000-0000-0000-0000-000000000001',
            'confirmed', '2027-05-10 09:00+01', '2027-05-10 12:00+01');
  end loop;
  v_res := pg_temp.refusal(format($q$insert into bookings (provider_id, client_id, service_id, status, starts_at, ends_at)
    values (%L, '91560000-0000-0000-0000-000000000003', '94560000-0000-0000-0000-000000000001',
            'confirmed', '2027-05-10 10:00+01', '2027-05-10 11:00+01')$q$, v_svc));
  if v_res <> '23P01:bookings_service_capacity' then
    raise exception 'FAIL: a 4th booking of a 3-at-once offering gave %', v_res;
  end if;
  -- S2 is not filled by S1's bookings, and holds its own 1.
  insert into bookings (provider_id, client_id, service_id, status, starts_at, ends_at)
  values (v_svc, '91560000-0000-0000-0000-000000000003', '94560000-0000-0000-0000-000000000002',
          'confirmed', '2027-05-10 09:00+01', '2027-05-10 12:00+01');
  v_res := pg_temp.refusal(format($q$insert into bookings (provider_id, client_id, service_id, status, starts_at, ends_at)
    values (%L, '91560000-0000-0000-0000-000000000003', '94560000-0000-0000-0000-000000000002',
            'confirmed', '2027-05-10 09:00+01', '2027-05-10 12:00+01')$q$, v_svc));
  if v_res <> '23P01:bookings_service_capacity' then
    raise exception 'FAIL: a 2nd booking of a 1-at-once offering gave %', v_res;
  end if;
  raise notice 'PASS: capacity counts per offering, against its own limit or the supplier''s';
end $$;

-- ---- 4. on_request holds nothing --------------------------------------------
do $$
declare v_svc uuid := (select svc from g56);
begin
  for i in 1..5 loop
    insert into bookings (provider_id, client_id, service_id, status, starts_at, ends_at)
    values (v_svc, '91560000-0000-0000-0000-000000000003', '94560000-0000-0000-0000-000000000003',
            'confirmed', '2027-05-10 09:00+01', '2027-05-10 12:00+01');
  end loop;
  if exists (select 1 from bookings where service_id = '94560000-0000-0000-0000-000000000003' and blocks_calendar) then
    raise exception 'FAIL: an on_request booking blocks the calendar';
  end if;
  raise notice 'PASS: an on_request booking holds nothing and counts against no capacity';
end $$;

-- ---- 5. a venue: the room by the constraint, photography by capacity ------
do $$
declare v_ven uuid := (select ven from g56);
        v_res uuid := (select id from resources where provider_id = (select ven from g56) limit 1);
        v_out text;
begin
  insert into bookings (provider_id, client_id, service_id, resource_id, status, starts_at, ends_at)
  values (v_ven, '91560000-0000-0000-0000-000000000003', '94560000-0000-0000-0000-000000000011', v_res,
          'confirmed', '2027-06-01 10:00+01', '2027-06-01 23:00+01');
  -- The room's booking does not use up the photographer.
  insert into bookings (provider_id, client_id, service_id, status, starts_at, ends_at)
  values (v_ven, '91560000-0000-0000-0000-000000000003', '94560000-0000-0000-0000-000000000012',
          'confirmed', '2027-06-01 10:00+01', '2027-06-01 23:00+01');
  v_out := pg_temp.refusal(format($q$insert into bookings (provider_id, client_id, service_id, resource_id, status, starts_at, ends_at)
    values (%L, '91560000-0000-0000-0000-000000000003', '94560000-0000-0000-0000-000000000011', %L,
            'confirmed', '2027-06-01 12:00+01', '2027-06-01 20:00+01')$q$, v_ven, v_res));
  if v_out <> '23P01:bookings_no_double_booking' then
    raise exception 'FAIL: a second booking of a held room gave %', v_out;
  end if;
  v_out := pg_temp.refusal(format($q$insert into bookings (provider_id, client_id, service_id, status, starts_at, ends_at)
    values (%L, '91560000-0000-0000-0000-000000000003', '94560000-0000-0000-0000-000000000011',
            'confirmed', '2027-06-02 10:00+01', '2027-06-02 12:00+01')$q$, v_ven));
  if v_out <> '23514:bookings_resource_required' then
    raise exception 'FAIL: a whole-date booking with no space gave %', v_out;
  end if;
  v_out := pg_temp.refusal(format($q$insert into bookings (provider_id, client_id, service_id, resource_id, status, starts_at, ends_at)
    values (%L, '91560000-0000-0000-0000-000000000003', '94560000-0000-0000-0000-000000000012', %L,
            'confirmed', '2027-06-03 10:00+01', '2027-06-03 12:00+01')$q$, v_ven, v_res));
  if v_out <> '23514:bookings_resource_forbidden' then
    raise exception 'FAIL: a time-window booking carrying a space gave %', v_out;
  end if;
  raise notice 'PASS: one supplier, two models: the room by the constraint, the photographer by capacity';
end $$;

-- ---- 6. a booking names a service of the same supplier ----------------------
do $$
declare v_out text;
begin
  v_out := pg_temp.refusal(format($q$insert into bookings (provider_id, client_id, service_id, status, starts_at, ends_at)
    values (%L, '91560000-0000-0000-0000-000000000003', '94560000-0000-0000-0000-000000000003',
            'confirmed', '2027-06-04 10:00+01', '2027-06-04 12:00+01')$q$, (select ven from g56)));
  if v_out <> '23514:bookings_service_provider' then
    raise exception 'FAIL: a venue booking named another supplier''s on_request service and gave %', v_out;
  end if;
  raise notice 'PASS: a booking cannot borrow another supplier''s offering to escape its rules';
end $$;

update services set is_active = false where id = '94560000-0000-0000-0000-000000000002';
set role authenticated;
select tests_login_as('91560000-0000-0000-0000-000000000003');
do $$
declare v_out text;
begin
  v_out := pg_temp.refusal(format($q$insert into bookings (provider_id, client_id, service_id, status, starts_at, ends_at)
    values (%L, '91560000-0000-0000-0000-000000000003', '94560000-0000-0000-0000-000000000002',
            'requested', '2027-07-01 10:00+01', '2027-07-01 12:00+01')$q$, (select svc from g56)));
  if v_out <> '23514:bookings_service_inactive' then
    raise exception 'FAIL: a client requested a service no longer offered, and got %', v_out;
  end if;
  raise notice 'PASS: a client cannot request an offering that is no longer on sale';
end $$;
reset role;

-- ---- 6b. pools: two offerings without a limit share the supplier's -------
-- A one-person supplier (limit 1) with two time-slot offerings and no
-- limit of their own: one booking at a time across both.
insert into services (id, provider_id, category_id, name, price_mode, price_minor, price_unit, fulfilment_model)
select '94560000-0000-0000-0000-000000000021', svc, (select category_id from providers where id = svc),
       'Montagem', 'exact', 1, 'event', 'capacity_slot' from g56;
insert into services (id, provider_id, category_id, name, price_mode, price_minor, price_unit, fulfilment_model)
select '94560000-0000-0000-0000-000000000022', svc, (select category_id from providers where id = svc),
       'Desmontagem', 'exact', 1, 'event', 'capacity_slot' from g56;
do $$
declare v_svc uuid := (select svc from g56); v_out text;
begin
  insert into bookings (provider_id, client_id, service_id, status, starts_at, ends_at)
  values (v_svc, '91560000-0000-0000-0000-000000000003', '94560000-0000-0000-0000-000000000021',
          'confirmed', '2027-08-01 09:00+01', '2027-08-01 12:00+01');
  v_out := pg_temp.refusal(format($q$insert into bookings (provider_id, client_id, service_id, status, starts_at, ends_at)
    values (%L, '91560000-0000-0000-0000-000000000003', '94560000-0000-0000-0000-000000000022',
            'confirmed', '2027-08-01 10:00+01', '2027-08-01 11:00+01')$q$, v_svc));
  if v_out <> '23P01:bookings_service_capacity' then
    raise exception 'FAIL: a one-person supplier held two offerings at once (%)', v_out;
  end if;
  v_out := pg_temp.refusal(format($q$insert into bookings (provider_id, client_id, status, starts_at, ends_at)
    values (%L, '91560000-0000-0000-0000-000000000003', 'confirmed', '2027-08-01 10:00+01', '2027-08-01 11:00+01')$q$, v_svc));
  if v_out <> '23P01:bookings_service_capacity' then
    raise exception 'FAIL: a booking with no service ignored the supplier''s pool (%)', v_out;
  end if;
  raise notice 'PASS: offerings without a limit of their own share the supplier''s, with bookings that name none';
end $$;

-- A booking that already holds is not re-judged: not by a proof of payment
-- (an update of expires_at), nor by a limit lowered afterwards.
do $$
declare v_svc uuid := (select svc from g56); v_id uuid;
begin
  insert into bookings (provider_id, client_id, service_id, status, starts_at, ends_at, total_minor)
  values (v_svc, '91560000-0000-0000-0000-000000000003', '94560000-0000-0000-0000-000000000001',
          'awaiting_payment', '2027-09-01 09:00+01', '2027-09-01 12:00+01', 100000) returning id into v_id;
  insert into bookings (provider_id, client_id, service_id, status, starts_at, ends_at, total_minor)
  values (v_svc, '91560000-0000-0000-0000-000000000003', '94560000-0000-0000-0000-000000000001',
          'awaiting_payment', '2027-09-01 09:00+01', '2027-09-01 12:00+01', 100000);
  update services set concurrency_limit = 1 where id = '94560000-0000-0000-0000-000000000001';
  -- What a proof of payment does (payments_hold_booking, 0031).
  update bookings set expires_at = now() + interval '1 day' where id = v_id;
  perform set_config('tests.g56_held', v_id::text, true);
end $$;
set role authenticated;
select tests_login_as('91560000-0000-0000-0000-000000000001');
do $$
declare v_n int;
begin
  update bookings set status = 'confirmed' where id = current_setting('tests.g56_held')::uuid;
  get diagnostics v_n = row_count;
  if v_n <> 1 then raise exception 'FAIL: a booking that already held could not be confirmed'; end if;
  raise notice 'PASS: a booking that already holds is not re-judged by later updates or a lowered limit';
end $$;
reset role;
select tests_logout();
update services set concurrency_limit = 3 where id = '94560000-0000-0000-0000-000000000001';

-- An offering cannot change model while bookings of it are open, even by
-- an administrator; and a supplier cannot move an offering elsewhere,
-- not even to another business of their own.
insert into services (id, provider_id, category_id, name, price_mode, price_minor, price_unit, fulfilment_model)
select '94560000-0000-0000-0000-000000000023', svc, (select category_id from providers where id = svc),
       'Folga', 'exact', 1, 'event', 'capacity_slot' from g56;
insert into bookings (provider_id, service_id, status, starts_at, ends_at)
select svc, '94560000-0000-0000-0000-000000000023', 'blocked', '2027-10-01 09:00+01', '2027-10-01 12:00+01' from g56;
select set_config('tests.g56_own_venue',
                  tests_provider('91560000-0000-0000-0000-000000000001', 'venue', 'g56b')::text, true);
set role authenticated;
select tests_login_as('91560000-0000-0000-0000-000000000009');
do $$
begin
  if pg_temp.refusal($q$update services set fulfilment_model = 'on_request'
                         where id = '94560000-0000-0000-0000-000000000001'$q$) <> '23514:services_fulfilment_in_use' then
    raise exception 'FAIL: an offering with open bookings changed its booking model';
  end if;
  -- A date the supplier blocked counts as open too.
  if pg_temp.refusal($q$update services set fulfilment_model = 'on_request'
                         where id = '94560000-0000-0000-0000-000000000023'$q$) <> '23514:services_fulfilment_in_use' then
    raise exception 'FAIL: an offering whose only open booking is a blocked date changed its booking model';
  end if;
  raise notice 'PASS: an offering with open bookings keeps its booking model, even for an administrator';
end $$;
select tests_login_as('91560000-0000-0000-0000-000000000001');
do $$
begin
  if pg_temp.refusal(format($q$update services set provider_id = %L where id = '94560000-0000-0000-0000-000000000002'$q$,
                            current_setting('tests.g56_own_venue'))) <> '42501:-' then
    raise exception 'FAIL: a supplier moved an offering to another business';
  end if;
  raise notice 'PASS: an offering stays with the business it was created for';
end $$;
reset role;
select tests_logout();

-- ---- 7. a booking keeps its shape when its service changes later -----------
update services set fulfilment_model = 'exclusive_slot' where id = '94560000-0000-0000-0000-000000000001';
do $$
declare v_id uuid; v_n int;
begin
  select id into v_id from bookings where service_id = '94560000-0000-0000-0000-000000000001' limit 1;
  update bookings set status = 'cancelled_client' where id = v_id;
  get diagnostics v_n = row_count;
  if v_n <> 1 or (select blocks_calendar from bookings where id = v_id) then
    raise exception 'FAIL: a booking was re-shaped, or refused, after its service changed model';
  end if;
  raise notice 'PASS: an existing booking keeps its shape when its service is changed later';
end $$;

-- ---- 8. a held space is named as such ---------------------------------------
do $$
declare v_ven uuid := (select ven from g56);
        v_res uuid := (select id from resources where provider_id = (select ven from g56) limit 1);
        v_id uuid;
begin
  insert into bookings (provider_id, client_id, resource_id, status, starts_at, ends_at)
  values (v_ven, '91560000-0000-0000-0000-000000000003', v_res, 'requested', '2027-06-01 14:00+01', '2027-06-01 18:00+01')
  returning id into v_id;
  perform set_config('tests.g56_request', v_id::text, true);
end $$;
-- The supplier accepts (guard_actor: it is theirs to accept).
set role authenticated;
select tests_login_as('91560000-0000-0000-0000-000000000002');
do $$
declare v_out text;
begin
  v_out := pg_temp.refusal(format($q$update bookings set status = 'accepted' where id = %L$q$,
                                  current_setting('tests.g56_request')));
  if v_out <> '23P01:bookings_held_date' then
    raise exception 'FAIL: accepting a request for a held space gave %', v_out;
  end if;
  raise notice 'PASS: accepting a request for a held space is refused as bookings_held_date';
end $$;
reset role;

rollback;
