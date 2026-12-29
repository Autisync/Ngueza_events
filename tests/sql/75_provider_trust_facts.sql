-- =====================================================================
-- What a visitor may know about how a parceiro works (0073, slice 75),
-- per role.
--
--   * grants: anon, authenticated and the service role may call
--     provider_trust_facts; it is on the anon definer allowlist
--     (06_function_grants.sql);
--   * the sample rule, in the database: completed bookings and the
--     response time are null under 3 cases, the numbers from 3;
--   * what counts: completed bookings with a client (not a manual block,
--     not a confirmed booking still ahead); an answer is the first move
--     from 'requested' to 'accepted' or 'rejected', timed from the
--     request; a lapsed request counts as never answered; requests still
--     open, cancelled by the client or released as 'unavailable' do not
--     count; requests older than 365 days do not count;
--   * honesty: when half or more of the requests lapsed, no response time;
--   * the median rounds up to whole hours, and never says 0;
--   * no row at all for a parceiro a visitor cannot see (unpublished,
--     hidden by moderation, owner suspended);
--   * while a visitor still reads no booking and no booking event.
--
-- Seedless, as the real roles, one transaction rolled back (now() is
-- fixed throughout, so times are set on the rows).
-- =====================================================================
\set ON_ERROR_STOP on
begin;

select tests_user('91750000-0000-0000-0000-000000000001', 'cliente@g75.ao', 'client');
select tests_user('91750000-0000-0000-0000-000000000004', 'dona@g75.ao',    'provider');
select tests_user('91750000-0000-0000-0000-000000000005', 'outra@g75.ao',   'provider');

-- P: the parceiro under test (a service, so requests may overlap).
-- H: unpublished. S: its owner is suspended below.
do $$
declare
  v_p uuid := tests_provider('91750000-0000-0000-0000-000000000004', 'service', 'g75p');
  v_h uuid := tests_provider('91750000-0000-0000-0000-000000000005', 'service', 'g75h', false);
  v_s uuid := tests_provider('91750000-0000-0000-0000-000000000005', 'venue', 'g75s');
begin
  update providers set concurrency_limit = 1000 where id = v_p;
  perform set_config('tests.g75_p', v_p::text, false);
  perform set_config('tests.g75_h', v_h::text, false);
  perform set_config('tests.g75_s', v_s::text, false);
end $$;

-- A request made `ago` before now, whose first move out of 'requested'
-- went to `to_status` `after` the request (null: still open). The
-- booking_events rows are written as the trail would hold them.
create function pg_temp.g75_request(p_provider uuid, p_ago interval, p_to text, p_after interval)
returns uuid language plpgsql as $$
declare v_id uuid;
begin
  insert into bookings (provider_id, client_id, status, starts_at, ends_at, created_at)
  values (p_provider, '91750000-0000-0000-0000-000000000001', coalesce(p_to, 'requested'),
          now() + interval '60 days', now() + interval '60 days 4 hours', now() - p_ago)
  returning id into v_id;
  -- The insert trigger wrote one event (null -> the status) at now(),
  -- which provider_trust_facts ignores: it reads moves out of
  -- 'requested'. booking_events is append-only, so the answer is added
  -- beside it at its own time.
  if p_to is not null then
    insert into booking_events (booking_id, from_status, to_status, created_at)
    values (v_id, 'requested', p_to, now() - p_ago + p_after);
  end if;
  return v_id;
end $$;

create function pg_temp.g75_facts(p_provider uuid, out completed integer, out hours integer, out present boolean)
language plpgsql as $$
begin
  set local role anon;
  select t.completed_bookings, t.response_hours, true into completed, hours, present
    from provider_trust_facts(p_provider) t;
  reset role;
  present := coalesce(present, false);
end $$;

-- ---- 1. grants ---------------------------------------------------------------
do $$
begin
  if not has_function_privilege('anon', 'provider_trust_facts(uuid)', 'execute')
     or not has_function_privilege('authenticated', 'provider_trust_facts(uuid)', 'execute')
     or not has_function_privilege('service_role', 'provider_trust_facts(uuid)', 'execute') then
    raise exception 'FAIL: provider_trust_facts is not callable by visitors and accounts';
  end if;
  if not (select prosecdef from pg_proc where oid = 'provider_trust_facts(uuid)'::regprocedure) then
    raise exception 'FAIL: provider_trust_facts must be SECURITY DEFINER (anon reads no booking)';
  end if;
  raise notice 'PASS: visitors and accounts may call provider_trust_facts, a definer function';
end $$;

-- ---- 2. nothing yet: a row, both numbers null --------------------------------
do $$
declare r record;
begin
  select * into r from pg_temp.g75_facts(current_setting('tests.g75_p')::uuid);
  if not r.present or r.completed is not null or r.hours is not null then
    raise exception 'FAIL: a new public parceiro should read a row of nulls, got %', r;
  end if;
  raise notice 'PASS: a public parceiro with no history reads no numbers (not zero)';
end $$;

-- ---- 3. completed bookings: from 3, with a client, not ahead -----------------
do $$
declare
  v_p uuid := current_setting('tests.g75_p')::uuid;
  v_s uuid := current_setting('tests.g75_s')::uuid;
  r record;
  i integer;
begin
  for i in 1..2 loop
    insert into bookings (provider_id, client_id, status, starts_at, ends_at)
    values (v_p, '91750000-0000-0000-0000-000000000001', 'completed',
            now() - make_interval(days => 30 + i), now() - make_interval(days => 30 + i) + interval '4 hours');
  end loop;
  -- Not counted: confirmed but still ahead; cancelled by the client.
  insert into bookings (provider_id, client_id, status, starts_at, ends_at)
  values (v_p, '91750000-0000-0000-0000-000000000001', 'confirmed', now() + interval '20 days', now() + interval '20 days 4 hours'),
         (v_p, '91750000-0000-0000-0000-000000000001', 'cancelled_client', now() + interval '21 days', now() + interval '21 days 4 hours');
  select * into r from pg_temp.g75_facts(v_p);
  if r.completed is not null then
    raise exception 'FAIL: 2 completed bookings must not show (sample under 3), got %', r.completed;
  end if;

  insert into bookings (provider_id, client_id, status, starts_at, ends_at)
  values (v_p, '91750000-0000-0000-0000-000000000001', 'completed', now() - interval '40 days', now() - interval '40 days' + interval '4 hours');
  select * into r from pg_temp.g75_facts(v_p);
  if r.completed is distinct from 3 then
    raise exception 'FAIL: 3 completed bookings should read 3, got %', r.completed;
  end if;

  -- A manual block has no client: never a completed booking, however many.
  for i in 1..3 loop
    insert into bookings (provider_id, client_id, resource_id, status, starts_at, ends_at)
    select v_s, null, r2.id, 'blocked', now() + make_interval(days => 10 + i), now() + make_interval(days => 10 + i, hours => 4)
      from resources r2 where r2.provider_id = v_s;
  end loop;
  select * into r from pg_temp.g75_facts(v_s);
  if r.completed is not null then
    raise exception 'FAIL: manual blocks counted as completed bookings: %', r.completed;
  end if;
  raise notice 'PASS: completed bookings show from 3, with a client, never blocks or bookings ahead';
end $$;

-- ---- 4. response time: answers, lapses, what does not count ------------------
do $$
declare
  v_p uuid := current_setting('tests.g75_p')::uuid;
  r record;
begin
  -- Two answers: under the sample.
  perform pg_temp.g75_request(v_p, interval '10 days', 'accepted', interval '2 hours');
  perform pg_temp.g75_request(v_p, interval '9 days',  'rejected', interval '5 hours');
  -- None of these say anything about the parceiro's answers.
  perform pg_temp.g75_request(v_p, interval '8 days', null, null);                         -- still open
  perform pg_temp.g75_request(v_p, interval '7 days', 'cancelled_client', interval '1 hour');
  perform pg_temp.g75_request(v_p, interval '6 days', 'unavailable', interval '1 hour');
  perform pg_temp.g75_request(v_p, interval '400 days', 'accepted', interval '1 hour');    -- too old
  perform pg_temp.g75_request(v_p, interval '401 days', 'accepted', interval '1 hour');
  select * into r from pg_temp.g75_facts(v_p);
  if r.hours is not null then
    raise exception 'FAIL: 2 answered requests must not show a response time, got %', r.hours;
  end if;

  -- A third answer: the median of 2 h, 2.5 h, 5 h is 2.5 h, said as 3.
  perform pg_temp.g75_request(v_p, interval '5 days', 'accepted', interval '2 hours 30 minutes');
  select * into r from pg_temp.g75_facts(v_p);
  if r.hours is distinct from 3 then
    raise exception 'FAIL: median 2.5 h should round up to 3, got %', r.hours;
  end if;

  -- One lapse of four: [2, 2.5, 5, inf] → median 3.75 h → 4.
  perform pg_temp.g75_request(v_p, interval '4 days', 'expired', interval '48 hours');
  select * into r from pg_temp.g75_facts(v_p);
  if r.hours is distinct from 4 then
    raise exception 'FAIL: with one lapse in four the median is 3.75 h (4), got %', r.hours;
  end if;

  -- Half lapsed: [2, 2.5, 5, inf, inf, inf] → not finite → nothing.
  perform pg_temp.g75_request(v_p, interval '3 days', 'expired', interval '48 hours');
  perform pg_temp.g75_request(v_p, interval '2 days', 'expired', interval '48 hours');
  select * into r from pg_temp.g75_facts(v_p);
  if r.hours is not null then
    raise exception 'FAIL: a parceiro who let half the requests lapse must not read «responde normalmente», got %', r.hours;
  end if;

  -- Two infinities in the middle: [2, 2.5, 5, inf, inf, inf, inf, inf] → NaN or inf → nothing.
  perform pg_temp.g75_request(v_p, interval '1 day', 'expired', interval '48 hours');
  perform pg_temp.g75_request(v_p, interval '1 day', 'expired', interval '48 hours');
  select * into r from pg_temp.g75_facts(v_p);
  if r.hours is not null then
    raise exception 'FAIL: two lapses at the median must read nothing, got %', r.hours;
  end if;
  raise notice 'PASS: response time from 3 decided requests, lapses count against, the rest not at all';
end $$;

-- ---- 5. fast answers never read «0 horas» -----------------------------------
do $$
declare
  v_q uuid := tests_provider('91750000-0000-0000-0000-000000000004', 'service', 'g75q');
  r record;
begin
  update providers set concurrency_limit = 1000 where id = v_q;
  perform pg_temp.g75_request(v_q, interval '3 days', 'accepted', interval '5 minutes');
  perform pg_temp.g75_request(v_q, interval '2 days', 'accepted', interval '10 minutes');
  perform pg_temp.g75_request(v_q, interval '1 day',  'rejected', interval '0 minutes');
  select * into r from pg_temp.g75_facts(v_q);
  if r.hours is distinct from 1 then
    raise exception 'FAIL: answers within minutes should read 1 hour, got %', r.hours;
  end if;
  raise notice 'PASS: a median under an hour reads 1 hour, never 0';
end $$;

-- ---- 6. no row for a parceiro a visitor cannot see ---------------------------
do $$
declare
  v_p uuid := current_setting('tests.g75_p')::uuid;
  v_h uuid := current_setting('tests.g75_h')::uuid;
  v_s uuid := current_setting('tests.g75_s')::uuid;
begin
  if (select present from pg_temp.g75_facts(v_h)) then
    raise exception 'FAIL: an unpublished parceiro has trust facts';
  end if;
  if (select present from pg_temp.g75_facts('00000000-0000-0000-0000-000000000000')) then
    raise exception 'FAIL: a parceiro that does not exist has trust facts';
  end if;

  update profiles set status = 'suspended' where id = '91750000-0000-0000-0000-000000000005';
  if (select present from pg_temp.g75_facts(v_s)) then
    raise exception 'FAIL: a parceiro whose owner is suspended has trust facts';
  end if;

  -- Hidden by moderation (0066): the facts go with the page.
  if not (select present from pg_temp.g75_facts(v_p)) then
    raise exception 'FAIL: the public parceiro lost its row before it was hidden';
  end if;
  insert into content_hides (target_type, target_id, provider_id, reason)
  values ('provider', v_p, v_p, 'wrong_info');
  if (select present from pg_temp.g75_facts(v_p)) then
    raise exception 'FAIL: a parceiro hidden by moderation has trust facts';
  end if;
  raise notice 'PASS: no row for an unpublished, nonexistent, suspended or hidden parceiro';
end $$;

-- ---- 7. the visitor still reads no booking and no booking event --------------
do $$
declare v_b integer; v_e integer;
begin
  set local role anon;
  select count(*) into v_b from bookings where provider_id = current_setting('tests.g75_p')::uuid;
  select count(*) into v_e from booking_events;
  reset role;
  if v_b <> 0 or v_e <> 0 then
    raise exception 'FAIL: a visitor reads % bookings and % booking events', v_b, v_e;
  end if;
  raise notice 'PASS: the visitor reads the two numbers and no booking or event';
end $$;

rollback;
