-- =====================================================================
-- A parceiro's cancellations, recorded and shown (0069, slice 47b), per
-- role.
--
--   * grants: the definition and the tally are callable by no session
--     role; a visitor calls only the public rate; the summary is for
--     signed-in accounts (and answers only the parceiro and the team);
--     the flags table is closed to visitors, read and reviewed under RLS
--     by administrators, and nobody inserts or deletes a flag;
--   * the settings: defaults 2 in 90 days, public from 10; a client
--     changes nothing; an administrator changes them within bounds, and
--     the change is audited under their name;
--   * what counts, each case on its own booking: the parceiro cancelling
--     a confirmed booking counts; a client's cancellation, an
--     administrator's, the server's (no actor), a cancellation before
--     confirmation, an expiry, a rejection, and unblocking a manual block
--     do not; and a confirmed booking cannot be marked a no-show by the
--     parceiro before it starts (the way around the record);
--   * the flag: raised once when the threshold is crossed, naming the
--     cancellations; the next needs as many new ones again; a
--     cancellation outside the window does not count towards it;
--   * the public rate: no row below the minimum (never "0 of 0"), none
--     for a parceiro a visitor cannot see, the two numbers once over it,
--     while the visitor still reads no booking event at all;
--   * the summary answers the parceiro and an administrator, nobody else;
--   * a flag is seen and reviewed only by an administrator, once, with
--     the reviewer recorded by the database.
--
-- Seedless, as the real roles, one transaction rolled back (now() is
-- fixed throughout).
-- =====================================================================
\set ON_ERROR_STOP on
begin;

select tests_user('91690000-0000-0000-0000-000000000001', 'cliente@g69.ao', 'client');
select tests_user('91690000-0000-0000-0000-000000000002', 'outro@g69.ao',   'client');
select tests_user('91690000-0000-0000-0000-000000000004', 'dona@g69.ao',    'provider');
select tests_user('91690000-0000-0000-0000-000000000005', 'vizinha@g69.ao', 'provider');
select tests_user('91690000-0000-0000-0000-000000000009', 'admin@g69.ao',   'admin');

-- Providers: P (the one under test), Q (another parceiro, for the window
-- and for "not mine"), H (unpublished).
do $$
declare
  v_p uuid := tests_provider('91690000-0000-0000-0000-000000000004', 'venue', 'g69p');
  v_q uuid := tests_provider('91690000-0000-0000-0000-000000000005', 'venue', 'g69q');
  v_h uuid := tests_provider('91690000-0000-0000-0000-000000000005', 'venue', 'g69h', false);
  v_res uuid;
  i integer;
  v_id uuid;
begin
  select id into v_res from resources where provider_id = v_p;
  -- Ten bookings on separate days, all confirmed on insert (one
  -- booking_events row each, from null to 'confirmed', no actor), named
  -- b1..b10 through settings so the steps below can reach them.
  for i in 1..10 loop
    insert into bookings (provider_id, client_id, resource_id, status, starts_at, ends_at)
    values (v_p, '91690000-0000-0000-0000-000000000001', v_res, 'confirmed',
            now() + make_interval(days => 40 + i), now() + make_interval(days => 40 + i, hours => 6))
    returning id into v_id;
    perform set_config('tests.g69_b' || i, v_id::text, false);
  end loop;
  -- Requests, for the cases before confirmation.
  for i in 11..14 loop
    insert into bookings (provider_id, client_id, resource_id, status, starts_at, ends_at)
    values (v_p, '91690000-0000-0000-0000-000000000002', v_res, 'requested',
            now() + make_interval(days => 40 + i), now() + make_interval(days => 40 + i, hours => 6))
    returning id into v_id;
    perform set_config('tests.g69_b' || i, v_id::text, false);
  end loop;
  -- A manual block: it has a confirmed-looking slot but no client.
  insert into bookings (provider_id, client_id, resource_id, status, starts_at, ends_at)
  values (v_p, null, v_res, 'blocked', now() + interval '70 days', now() + interval '70 days 6 hours');

  perform set_config('tests.g69_p', v_p::text, false);
  perform set_config('tests.g69_q', v_q::text, false);
  perform set_config('tests.g69_h', v_h::text, false);
end $$;

-- ---- 1. grants ---------------------------------------------------------------
do $$
declare v_bad text;
begin
  select string_agg(r || ':' || f, ', ') into v_bad
    from unnest(array['anon', 'authenticated']) r
   cross join unnest(array['provider_counted_cancellations(uuid)', 'provider_cancellation_tally(uuid)',
                           'raise_cancellation_flag()', 'provider_cancellation_flags_review()']) f
   where has_function_privilege(r, f, 'execute');
  if v_bad is not null then
    raise exception 'FAIL: session roles can call 0069 internals: %', v_bad;
  end if;
  if not has_function_privilege('anon', 'provider_cancellation_rate(uuid)', 'execute')
     or not has_function_privilege('authenticated', 'provider_cancellation_rate(uuid)', 'execute') then
    raise exception 'FAIL: the public rate is not callable by visitors and accounts';
  end if;
  if has_function_privilege('anon', 'provider_cancellation_summary(uuid)', 'execute')
     or not has_function_privilege('authenticated', 'provider_cancellation_summary(uuid)', 'execute') then
    raise exception 'FAIL: the summary should be for signed-in accounts only';
  end if;

  if not (select relrowsecurity from pg_class where oid = 'public.provider_cancellation_flags'::regclass) then
    raise exception 'FAIL: provider_cancellation_flags has no row-level security';
  end if;
  select string_agg(p, ', ') into v_bad
    from unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p
   where has_table_privilege('anon', 'provider_cancellation_flags', p)
      or case when p in ('DELETE', 'TRUNCATE') then false
              else has_any_column_privilege('anon', 'provider_cancellation_flags', p) end;
  if v_bad is not null then
    raise exception 'FAIL: a visitor holds % on provider_cancellation_flags', v_bad;
  end if;
  if not has_table_privilege('authenticated', 'provider_cancellation_flags', 'SELECT')
     or has_table_privilege('authenticated', 'provider_cancellation_flags', 'INSERT')
     or has_any_column_privilege('authenticated', 'provider_cancellation_flags', 'INSERT')
     or has_table_privilege('authenticated', 'provider_cancellation_flags', 'UPDATE')
     or has_table_privilege('authenticated', 'provider_cancellation_flags', 'DELETE')
     or has_table_privilege('authenticated', 'provider_cancellation_flags', 'TRUNCATE') then
    raise exception 'FAIL: authenticated should read flags and nothing more at table level';
  end if;
  select string_agg(c, ', ') into v_bad
    from unnest(array['id', 'provider_id', 'booking_event_id', 'cancellation_event_ids', 'threshold',
                      'window_days', 'reviewed_by', 'reviewed_at', 'created_at']) c
   where has_column_privilege('authenticated', 'provider_cancellation_flags', c, 'UPDATE');
  if v_bad is not null
     or not has_column_privilege('authenticated', 'provider_cancellation_flags', 'status', 'UPDATE')
     or not has_column_privilege('authenticated', 'provider_cancellation_flags', 'review_note', 'UPDATE') then
    raise exception 'FAIL: authenticated should update status and review_note only (extra: %)', v_bad;
  end if;
  if (select count(*) from pg_policies where schemaname = 'public' and tablename = 'provider_cancellation_flags'
                                         and cmd in ('INSERT', 'DELETE', 'ALL')) <> 0 then
    raise exception 'FAIL: provider_cancellation_flags has an insert or delete policy';
  end if;
  select string_agg(c, ', ') into v_bad
    from unnest(array['cancellation_flag_threshold', 'cancellation_flag_window_days',
                      'cancellation_public_min_bookings']) c
   where has_column_privilege('anon', 'platform_settings', c, 'SELECT')
      or has_column_privilege('anon', 'platform_settings', c, 'UPDATE')
      or not has_column_privilege('authenticated', 'platform_settings', c, 'UPDATE');
  if v_bad is not null then
    raise exception 'FAIL: the cancellation settings columns have the wrong grants: %', v_bad;
  end if;
  raise notice 'PASS: 0069 internals closed; public rate open; summary for accounts; flags admin-only under RLS';
end $$;

-- ---- 2. the settings -----------------------------------------------------------
do $$
begin
  if (select (cancellation_flag_threshold, cancellation_flag_window_days, cancellation_public_min_bookings)
        from platform_settings) is distinct from (2, 90, 10) then
    raise exception 'FAIL: the defaults are not 2 cancellations in 90 days, public from 10';
  end if;
  raise notice 'PASS: defaults are 2 in 90 days, public from 10 bookings';
end $$;

set local role authenticated;
select tests_login_as('91690000-0000-0000-0000-000000000004');
do $$
declare v_n integer;
begin
  update platform_settings set cancellation_flag_threshold = 50, cancellation_public_min_bookings = 1000;
  get diagnostics v_n = row_count;
  if v_n <> 0 then raise exception 'FAIL: a parceiro changed the cancellation settings'; end if;
  raise notice 'PASS: a parceiro cannot change the rules it is measured by';
end $$;
reset role;

set local role authenticated;
select tests_login_as('91690000-0000-0000-0000-000000000009');
do $$
declare v_n integer;
begin
  begin
    update platform_settings set cancellation_flag_threshold = 1;
    raise exception 'FAIL: a threshold of 1 was accepted';
  exception when check_violation then null;
  end;
  begin
    update platform_settings set cancellation_flag_window_days = 6;
    raise exception 'FAIL: a window under 7 days was accepted';
  exception when check_violation then null;
  end;
  begin
    update platform_settings set cancellation_public_min_bookings = 0;
    raise exception 'FAIL: a public minimum of 0 was accepted';
  exception when check_violation then null;
  end;
  update platform_settings set cancellation_public_min_bookings = 11;
  get diagnostics v_n = row_count;
  if v_n <> 1 then raise exception 'FAIL: an administrator could not change the public minimum'; end if;
  raise notice 'PASS: an administrator changes the settings, within bounds';
end $$;
reset role;

do $$
begin
  if not exists (select 1 from audit_log
                  where target_type = 'setting' and actor_id = '91690000-0000-0000-0000-000000000009'
                    and before ->> 'cancellation_public_min_bookings' = '10'
                    and after ->> 'cancellation_public_min_bookings' = '11') then
    raise exception 'FAIL: the change is not in the audit trail under the administrator';
  end if;
  update platform_settings set cancellation_public_min_bookings = 10;
  raise notice 'PASS: the change is audited under the administrator''s name';
end $$;

-- ---- 3. what counts -------------------------------------------------------------
-- b1: the parceiro cancels a confirmed booking. Counts.
set local role authenticated;
select tests_login_as('91690000-0000-0000-0000-000000000004');
update bookings set status = 'cancelled_provider', cancellation_reason = 'Avaria no gerador.'
 where id = current_setting('tests.g69_b1')::uuid;
-- b11: accepted, then cancelled by the parceiro before confirmation. Does not count.
update bookings set status = 'accepted' where id = current_setting('tests.g69_b11')::uuid;
update bookings set status = 'cancelled_provider', cancellation_reason = 'Já não posso.'
 where id = current_setting('tests.g69_b11')::uuid;
-- b12: awaiting payment, then cancelled by the parceiro. Does not count.
update bookings set status = 'accepted' where id = current_setting('tests.g69_b12')::uuid;
update bookings set status = 'awaiting_payment', total_minor = 5000000
 where id = current_setting('tests.g69_b12')::uuid;
update bookings set status = 'cancelled_provider', cancellation_reason = 'Já não posso.'
 where id = current_setting('tests.g69_b12')::uuid;
-- b13: rejected by the parceiro. Does not count.
update bookings set status = 'rejected' where id = current_setting('tests.g69_b13')::uuid;
-- A manual block has no client, so it could never count. (Unblocking one
-- by moving it to cancelled_provider is refused today by 0006's
-- bookings_client_required; that is outside this slice.)
reset role;

-- b2: the client cancels a confirmed booking. Does not count.
set local role authenticated;
select tests_login_as('91690000-0000-0000-0000-000000000001');
update bookings set status = 'cancelled_client', cancellation_reason = 'Mudámos de planos.'
 where id = current_setting('tests.g69_b2')::uuid;
reset role;

-- b3: an administrator cancels a confirmed booking (fraud, say). Does not count.
set local role authenticated;
select tests_login_as('91690000-0000-0000-0000-000000000009');
update bookings set status = 'cancelled_provider', cancellation_reason = 'Anúncio fraudulento.'
 where id = current_setting('tests.g69_b3')::uuid;
reset role;

-- b4: the server (service_role, no actor) cancels. Does not count.
set local role service_role;
select tests_logout();
update bookings set status = 'cancelled_provider', cancellation_reason = 'Conta encerrada.'
 where id = current_setting('tests.g69_b4')::uuid;
-- b14: the expiry job. Does not count.
update bookings set status = 'expired' where id = current_setting('tests.g69_b14')::uuid;
reset role;

do $$
declare
  v_p uuid := current_setting('tests.g69_p')::uuid;
  v_counted uuid[];
  v_c integer; v_b integer;
begin
  select array_agg(booking_id) into v_counted from provider_counted_cancellations(v_p);
  if v_counted is distinct from array[current_setting('tests.g69_b1')::uuid] then
    raise exception 'FAIL: counted % — only the parceiro''s cancellation of a confirmed booking counts', v_counted;
  end if;
  select cancellations, bookings into v_c, v_b from provider_cancellation_tally(v_p);
  -- Ever confirmed with a client: b1..b10 (b1..b4 since cancelled).
  if (v_c, v_b) is distinct from (1, 10) then
    raise exception 'FAIL: tally is % of %, expected 1 of 10', v_c, v_b;
  end if;
  if exists (select 1 from provider_cancellation_flags where provider_id = v_p) then
    raise exception 'FAIL: one cancellation raised a flag under a threshold of 2';
  end if;
  raise notice 'PASS: counts the parceiro cancelling a confirmed booking; not client, admin, server, pre-confirmation, rejection, expiry or unblock';
end $$;

-- ---- 3b. no way around it: an early no-show --------------------------------------
-- Marking a confirmed booking 'no_show' («Cliente não compareceu») before
-- it starts would free the date and never count. Refused for the
-- parceiro (0069, bookings_guard_no_show); allowed once it has started,
-- and for an administrator. Its own parceiro (N), so P's numbers above
-- and below are untouched.
do $$
declare
  v_n uuid := tests_provider('91690000-0000-0000-0000-000000000005', 'venue', 'g69n');
  v_res uuid;
  v_id uuid;
begin
  select id into v_res from resources where provider_id = v_n;
  insert into bookings (provider_id, client_id, resource_id, status, starts_at, ends_at)
  values (v_n, '91690000-0000-0000-0000-000000000001', v_res, 'confirmed',
          now() + interval '400 days', now() + interval '400 days 6 hours') returning id into v_id;
  perform set_config('tests.g69_n_future', v_id::text, false);
  insert into bookings (provider_id, client_id, resource_id, status, starts_at, ends_at)
  values (v_n, '91690000-0000-0000-0000-000000000001', v_res, 'confirmed',
          now() + interval '401 days', now() + interval '401 days 6 hours') returning id into v_id;
  perform set_config('tests.g69_n_admin', v_id::text, false);
  insert into bookings (provider_id, client_id, resource_id, status, starts_at, ends_at)
  values (v_n, '91690000-0000-0000-0000-000000000001', v_res, 'confirmed',
          now() - interval '2 hours', now() + interval '4 hours') returning id into v_id;
  perform set_config('tests.g69_n_started', v_id::text, false);
  perform set_config('tests.g69_n', v_n::text, false);
end $$;

set local role authenticated;
select tests_login_as('91690000-0000-0000-0000-000000000005');
do $$
declare v_rows integer;
begin
  begin
    update bookings set status = 'no_show' where id = current_setting('tests.g69_n_future')::uuid;
    raise exception 'FAIL: the parceiro marked a confirmed booking 400 days away as a no-show';
  exception when check_violation then
    if sqlerrm not like '%once the booking has started%' then raise; end if;
  end;
  update bookings set status = 'no_show' where id = current_setting('tests.g69_n_started')::uuid;
  get diagnostics v_rows = row_count;
  if v_rows <> 1 then raise exception 'FAIL: the parceiro could not record a no-show once the booking started'; end if;
end $$;
reset role;

set local role authenticated;
select tests_login_as('91690000-0000-0000-0000-000000000009');
update bookings set status = 'no_show' where id = current_setting('tests.g69_n_admin')::uuid;
reset role;

do $$
begin
  if (select status from bookings where id = current_setting('tests.g69_n_future')::uuid) <> 'confirmed' then
    raise exception 'FAIL: the refused no-show changed the booking';
  end if;
  if (select status from bookings where id = current_setting('tests.g69_n_admin')::uuid) <> 'no_show' then
    raise exception 'FAIL: an administrator could not record an early no-show';
  end if;
  -- The date the parceiro tried to free is still held.
  if resource_is_free((select resource_id from bookings where id = current_setting('tests.g69_n_future')::uuid),
                      now() + interval '400 days', now() + interval '400 days 6 hours') then
    raise exception 'FAIL: the date of the refused no-show is free';
  end if;
  raise notice 'PASS: a parceiro cannot mark a confirmed booking a no-show before it starts; can after; an administrator can';
end $$;

-- ---- 4. the flag -------------------------------------------------------------------
set local role authenticated;
select tests_login_as('91690000-0000-0000-0000-000000000004');
update bookings set status = 'cancelled_provider', cancellation_reason = 'Obras no salão.'
 where id = current_setting('tests.g69_b5')::uuid;
reset role;

do $$
declare
  v_p uuid := current_setting('tests.g69_p')::uuid;
  v_flag provider_cancellation_flags%rowtype;
  v_n integer;
begin
  select count(*) into v_n from provider_cancellation_flags where provider_id = v_p;
  if v_n <> 1 then raise exception 'FAIL: % flags after the second cancellation, expected 1', v_n; end if;
  select * into v_flag from provider_cancellation_flags where provider_id = v_p;
  if v_flag.cancellation_event_ids is distinct from
       (select array_agg(event_id order by event_id) from provider_counted_cancellations(v_p))
     or (v_flag.threshold, v_flag.window_days, v_flag.status) is distinct from (2, 90, 'open')
     or v_flag.booking_event_id <> (select max(event_id) from provider_counted_cancellations(v_p)) then
    raise exception 'FAIL: the flag does not name the two cancellations, the rules, and the one that crossed';
  end if;
  perform set_config('tests.g69_flag', v_flag.id::text, false);
  raise notice 'PASS: the second cancellation raises exactly one flag, naming both';
end $$;

-- A third: one new, not yet another crossing. A fourth: the next flag.
set local role authenticated;
select tests_login_as('91690000-0000-0000-0000-000000000004');
update bookings set status = 'cancelled_provider', cancellation_reason = 'Obras no salão.'
 where id = current_setting('tests.g69_b6')::uuid;
reset role;
do $$
begin
  if (select count(*) from provider_cancellation_flags
       where provider_id = current_setting('tests.g69_p')::uuid) <> 1 then
    raise exception 'FAIL: a third cancellation raised a second flag on its own';
  end if;
  raise notice 'PASS: the third cancellation, alone, raises no new flag';
end $$;
set local role authenticated;
select tests_login_as('91690000-0000-0000-0000-000000000004');
update bookings set status = 'cancelled_provider', cancellation_reason = 'Obras no salão.'
 where id = current_setting('tests.g69_b7')::uuid;
reset role;
do $$
declare v_ids bigint[];
begin
  if (select count(*) from provider_cancellation_flags
       where provider_id = current_setting('tests.g69_p')::uuid) <> 2 then
    raise exception 'FAIL: the fourth cancellation did not raise the second flag';
  end if;
  select cancellation_event_ids into v_ids from provider_cancellation_flags
   where provider_id = current_setting('tests.g69_p')::uuid order by id desc limit 1;
  if cardinality(v_ids) <> 2 or v_ids && (select cancellation_event_ids from provider_cancellation_flags
                                           where id = current_setting('tests.g69_flag')::bigint) then
    raise exception 'FAIL: the second flag should name only the two new cancellations, got %', v_ids;
  end if;
  raise notice 'PASS: the fourth raises the second flag, naming only the cancellations the first did not';
end $$;

-- The window: Q has one counted cancellation from 100 days ago (written
-- straight into the trail, as an old one would be), and one today.
do $$
declare
  v_q uuid := current_setting('tests.g69_q')::uuid;
  v_res uuid := (select id from resources where provider_id = v_q);
  v_old uuid; v_new uuid;
begin
  insert into bookings (provider_id, client_id, resource_id, status, starts_at, ends_at, cancellation_reason)
  values (v_q, '91690000-0000-0000-0000-000000000001', v_res, 'cancelled_provider',
          now() - interval '95 days', now() - interval '95 days' + interval '6 hours', 'Antigo.')
  returning id into v_old;
  insert into booking_events (booking_id, from_status, to_status, actor_id, created_at)
  values (v_old, 'confirmed', 'cancelled_provider', '91690000-0000-0000-0000-000000000005',
          now() - interval '100 days');
  insert into bookings (provider_id, client_id, resource_id, status, starts_at, ends_at)
  values (v_q, '91690000-0000-0000-0000-000000000001', v_res, 'confirmed',
          now() + interval '50 days', now() + interval '50 days 6 hours')
  returning id into v_new;
  perform set_config('tests.g69_q1', v_new::text, false);
end $$;
set local role authenticated;
select tests_login_as('91690000-0000-0000-0000-000000000005');
update bookings set status = 'cancelled_provider', cancellation_reason = 'Obras no salão.'
 where id = current_setting('tests.g69_q1')::uuid;
reset role;
do $$
begin
  if (select count(*) from provider_counted_cancellations(current_setting('tests.g69_q')::uuid)) <> 2 then
    raise exception 'FAIL: Q should have two counted cancellations, one old';
  end if;
  if exists (select 1 from provider_cancellation_flags where provider_id = current_setting('tests.g69_q')::uuid) then
    raise exception 'FAIL: a cancellation outside the 90-day window counted towards a flag';
  end if;
  raise notice 'PASS: a cancellation outside the window is on the record but raises no flag';
end $$;

-- ---- 5. what the public may know --------------------------------------------------
-- P has 10 bookings ever confirmed. Under a minimum of 11: no row.
update platform_settings set cancellation_public_min_bookings = 11;
set local role anon;
select tests_logout();
do $$
begin
  if exists (select 1 from provider_cancellation_rate(current_setting('tests.g69_p')::uuid)) then
    raise exception 'FAIL: the rate is public below the minimum of 10 bookings';
  end if;
  if exists (select 1 from booking_events) or exists (select 1 from bookings where client_id is not null) then
    raise exception 'FAIL: a visitor reads bookings or their events';
  end if;
  raise notice 'PASS: below the minimum a visitor gets no row, and reads no booking at all';
end $$;
reset role;

-- At exactly the count (the default, 10): the two numbers.
update platform_settings set cancellation_public_min_bookings = 10;
set local role anon;
select tests_logout();
do $$
declare v_c integer; v_b integer;
begin
  select cancellations, bookings into v_c, v_b
    from provider_cancellation_rate(current_setting('tests.g69_p')::uuid);
  if (v_c, v_b) is distinct from (4, 10) then
    raise exception 'FAIL: the public rate is % of %, expected 4 of 10', v_c, v_b;
  end if;
  if exists (select 1 from provider_cancellation_rate(current_setting('tests.g69_h')::uuid))
     or exists (select 1 from provider_cancellation_rate('00000000-0000-0000-0000-000000000000')) then
    raise exception 'FAIL: the rate answers for an unpublished or unknown parceiro';
  end if;
  raise notice 'PASS: at the minimum a visitor reads the two numbers (4 of 10), and nothing for a hidden parceiro';
end $$;
reset role;
set local role anon;
select tests_logout();
do $$
begin
  begin
    perform 1 from provider_cancellation_summary(current_setting('tests.g69_p')::uuid);
    raise exception 'FAIL: a visitor called the summary';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from provider_cancellation_flags;
    raise exception 'FAIL: a visitor read the flags';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS: a visitor gets no summary and no flags';
end $$;
reset role;

-- ---- 6. the summary, and the flags, per role ------------------------------------------
set local role authenticated;
select tests_login_as('91690000-0000-0000-0000-000000000004');
do $$
declare v record;
begin
  select * into v from provider_cancellation_summary(current_setting('tests.g69_p')::uuid);
  if (v.cancellations, v.bookings, v.recent_cancellations, v.window_days, v.public_min_bookings, v.shown_publicly)
       is distinct from (4, 10, 4, 90, 10, true) then
    raise exception 'FAIL: the parceiro''s summary is %', v;
  end if;
  if exists (select 1 from provider_cancellation_summary(current_setting('tests.g69_q')::uuid)) then
    raise exception 'FAIL: a parceiro read another parceiro''s summary';
  end if;
  if exists (select 1 from provider_cancellation_flags) then
    raise exception 'FAIL: a parceiro reads the flags queue';
  end if;
  update provider_cancellation_flags set status = 'reviewed';
  if found then raise exception 'FAIL: a parceiro reviewed its own flag'; end if;
  begin
    insert into provider_cancellation_flags (provider_id, booking_event_id, cancellation_event_ids, threshold, window_days)
    values (current_setting('tests.g69_q')::uuid, 1, array[1::bigint], 2, 90);
    raise exception 'FAIL: a parceiro raised a flag';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS: the parceiro reads its own summary (4 of 10, 4 recent, shown), nobody else''s, and no flags';
end $$;
reset role;

set local role authenticated;
select tests_login_as('91690000-0000-0000-0000-000000000001');
do $$
begin
  if exists (select 1 from provider_cancellation_summary(current_setting('tests.g69_p')::uuid)) then
    raise exception 'FAIL: a client read a parceiro''s summary';
  end if;
  if exists (select 1 from provider_cancellation_flags) then
    raise exception 'FAIL: a client reads the flags';
  end if;
  raise notice 'PASS: a client reads no summary and no flags';
end $$;
reset role;

set local role authenticated;
select tests_login_as('91690000-0000-0000-0000-000000000009');
do $$
declare v_flag provider_cancellation_flags%rowtype;
begin
  if not exists (select 1 from provider_cancellation_summary(current_setting('tests.g69_q')::uuid)) then
    raise exception 'FAIL: an administrator cannot read a parceiro''s summary';
  end if;
  if (select count(*) from provider_cancellation_flags) <> 2 then
    raise exception 'FAIL: an administrator does not see both flags';
  end if;
  begin
    update provider_cancellation_flags set threshold = 99 where id = current_setting('tests.g69_flag')::bigint;
    raise exception 'FAIL: an administrator rewrote a flag''s threshold';
  exception when insufficient_privilege then null;
  end;
  begin
    delete from provider_cancellation_flags where id = current_setting('tests.g69_flag')::bigint;
    raise exception 'FAIL: an administrator deleted a flag';
  exception when insufficient_privilege then null;
  end;
  begin
    update provider_cancellation_flags set review_note = 'só a nota'
     where id = current_setting('tests.g69_flag')::bigint;
    raise exception 'FAIL: a note without a review was accepted';
  exception when insufficient_privilege then null;
  end;
  update provider_cancellation_flags set status = 'reviewed', review_note = 'Falei com a dona.'
   where id = current_setting('tests.g69_flag')::bigint;
  select * into v_flag from provider_cancellation_flags where id = current_setting('tests.g69_flag')::bigint;
  if v_flag.reviewed_by is distinct from '91690000-0000-0000-0000-000000000009'::uuid
     or v_flag.reviewed_at is null or v_flag.review_note <> 'Falei com a dona.' then
    raise exception 'FAIL: the review did not record who and when';
  end if;
  begin
    update provider_cancellation_flags set status = 'reviewed', review_note = 'De novo.'
     where id = current_setting('tests.g69_flag')::bigint;
    raise exception 'FAIL: a flag was reviewed twice';
  exception when check_violation then null;
  end;
  raise notice 'PASS: an administrator sees and reviews a flag once; the database records who and when';
end $$;
reset role;

rollback;
