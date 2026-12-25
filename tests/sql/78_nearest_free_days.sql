-- =====================================================================
-- The nearest free days a search offers, bounded (0075, slice 78).
--
--   * nearest_free_days returns at most 3 days, after the day asked and
--     within 60 days of it, never before today, in order;
--   * each day it returns is really free for at least one of the spaces
--     (checked against the bookings, as the system, after the fact), and
--     a day taken or blocked for every space is never returned;
--   * the answer is the same for a visitor, a signed-in client and the
--     venue's own owner: it is the public fact, and none of them gets
--     more than days (a visitor and the client still read no booking);
--   * spaces the public may not see (unpublished listing, owner
--     suspended, inactive space) give nothing, and only the first 50 ids
--     are read.
--
-- Seedless, as the real roles, one transaction rolled back (now() is
-- fixed throughout).
-- =====================================================================
\set ON_ERROR_STOP on
begin;

select tests_user('91780000-0000-0000-0000-0000000000b1', 'dono@g78.ao',    'provider');
select tests_user('91780000-0000-0000-0000-0000000000b2', 'oculto@g78.ao',  'provider');
select tests_user('91780000-0000-0000-0000-0000000000b3', 'cliente@g78.ao', 'client');

do $$
declare
  v_pub uuid := tests_provider('91780000-0000-0000-0000-0000000000b1', 'venue', 'g78');
  v_hid uuid := tests_provider('91780000-0000-0000-0000-0000000000b2', 'venue', 'g78h', false);
  v_today date := (now() at time zone 'Africa/Luanda')::date;
  v_day date := (now() at time zone 'Africa/Luanda')::date + 10;
  v_r1 uuid; v_r2 uuid; v_full uuid; v_hid_r uuid;
begin
  select id into v_r1 from resources where provider_id = v_pub;
  insert into resources (provider_id, name, capacity) values (v_pub, 'Segundo salão', 50) returning id into v_r2;
  insert into resources (provider_id, name, capacity) values (v_pub, 'Salão cheio', 80) returning id into v_full;
  select id into v_hid_r from resources where provider_id = v_hid;

  -- Space 1: the day asked (+10) confirmed, +11 confirmed, +12 blocked.
  insert into bookings (provider_id, client_id, resource_id, status, starts_at, ends_at)
  values (v_pub, '91780000-0000-0000-0000-0000000000b3', v_r1, 'confirmed',
          ((v_day) + time '15:00') at time zone 'Africa/Luanda',
          ((v_day) + time '23:00') at time zone 'Africa/Luanda'),
         (v_pub, '91780000-0000-0000-0000-0000000000b3', v_r1, 'confirmed',
          ((v_day + 1) + time '10:00') at time zone 'Africa/Luanda',
          ((v_day + 1) + time '12:00') at time zone 'Africa/Luanda');
  insert into bookings (provider_id, resource_id, status, starts_at, ends_at, blocks_calendar)
  values (v_pub, v_r1, 'blocked',
          ((v_day + 2) + time '00:00') at time zone 'Africa/Luanda',
          ((v_day + 2) + time '23:59') at time zone 'Africa/Luanda', true);
  -- Space 2: taken on +13 only.
  insert into bookings (provider_id, client_id, resource_id, status, starts_at, ends_at)
  values (v_pub, '91780000-0000-0000-0000-0000000000b3', v_r2, 'confirmed',
          ((v_day + 3) + time '18:00') at time zone 'Africa/Luanda',
          ((v_day + 3) + time '23:00') at time zone 'Africa/Luanda');
  -- The full space: blocked from the day after the one asked through +58
  -- days after it, so inside the 60-day window only +59 and +60 are free;
  -- and its whole window blocked on a later day asked (see below).
  insert into bookings (provider_id, resource_id, status, starts_at, ends_at, blocks_calendar)
  values (v_pub, v_full, 'blocked',
          ((v_day + 1) + time '00:00') at time zone 'Africa/Luanda',
          ((v_day + 58) + time '23:59:59') at time zone 'Africa/Luanda', true),
         (v_pub, v_full, 'blocked',
          ((v_day + 100) + time '00:00') at time zone 'Africa/Luanda',
          ((v_day + 200) + time '23:59:59') at time zone 'Africa/Luanda', true);

  perform set_config('tests.g78_day', v_day::text, false);
  perform set_config('tests.g78_r1', v_r1::text, false);
  perform set_config('tests.g78_r2', v_r2::text, false);
  perform set_config('tests.g78_full', v_full::text, false);
  perform set_config('tests.g78_hid', v_hid_r::text, false);
end $$;

-- What every role must be told: the same days, the public fact. Called as
-- each role in turn; raises on the first difference. An ordinary
-- (invoker) function, so it runs as whoever calls it; gone at rollback.
create function tests_g78_answers(p_who text) returns void language plpgsql as $$
declare
  v_today date := (now() at time zone 'Africa/Luanda')::date;
  v_day date := current_setting('tests.g78_day')::date;
  v_r1 uuid := current_setting('tests.g78_r1')::uuid;
  v_r2 uuid := current_setting('tests.g78_r2')::uuid;
  v_full uuid := current_setting('tests.g78_full')::uuid;
  v_hid uuid := current_setting('tests.g78_hid')::uuid;
  v_days date[];
  v_many uuid[];
begin
  -- Space 1 alone: +11 taken, +12 blocked, so +13, +14, +15. Never the
  -- day asked itself, which was the question.
  select array_agg(d order by d) into v_days from nearest_free_days(array[v_r1], v_day) d;
  if v_days is distinct from array[v_day + 3, v_day + 4, v_day + 5] then
    raise exception 'FAIL (%): space 1 after day 10 should be free on 13, 14, 15; got %', p_who, v_days;
  end if;

  -- Either space is enough: space 2 is free on 11 and 12, space 1 on 13.
  select array_agg(d order by d) into v_days from nearest_free_days(array[v_r1, v_r2], v_day) d;
  if v_days is distinct from array[v_day + 1, v_day + 2, v_day + 3] then
    raise exception 'FAIL (%): two spaces should share their free days; got %', p_who, v_days;
  end if;

  -- Bounded to 60 days: the full space is free only on +59 and +60 inside
  -- the window, so two days, and nothing from +61 on although it is free.
  select array_agg(d order by d) into v_days from nearest_free_days(array[v_full], v_day) d;
  if v_days is distinct from array[v_day + 59, v_day + 60] then
    raise exception 'FAIL (%): the full space should give only +59 and +60 within 60 days; got %', p_who, v_days;
  end if;
  -- Blocked for its whole window: no day at all, rather than one months away.
  if exists (select 1 from nearest_free_days(array[v_full], v_day + 100)) then
    raise exception 'FAIL (%): a space taken for 60 days after the day asked has a free day', p_who;
  end if;

  -- Never before today, and never more than 3.
  select array_agg(d order by d) into v_days from nearest_free_days(array[v_r2], v_today - 30) d;
  if v_days is distinct from array[v_today, v_today + 1, v_today + 2] then
    raise exception 'FAIL (%): a past day should give today onwards; got %', p_who, v_days;
  end if;

  -- Spaces the public may not see, or nothing at all, tell nothing.
  if exists (select 1 from nearest_free_days(array[v_hid], v_today)) then
    raise exception 'FAIL (%): an unpublished listing''s space has public free days', p_who;
  end if;
  if exists (select 1 from nearest_free_days('{}'::uuid[], v_today))
     or exists (select 1 from nearest_free_days(null, v_today))
     or exists (select 1 from nearest_free_days(array[v_r1], null)) then
    raise exception 'FAIL (%): no spaces, or no day, should give no days', p_who;
  end if;

  -- Only the first 50 ids are read: space 2 as the 51st is ignored, so
  -- the answer is space 1's alone.
  select array_agg(gen_random_uuid()) into v_many from generate_series(1, 49);
  select array_agg(d order by d) into v_days from nearest_free_days(v_many || v_r1 || v_r2, v_day) d;
  if v_days is distinct from array[v_day + 3, v_day + 4, v_day + 5] then
    raise exception 'FAIL (%): a 51st space was read; got %', p_who, v_days;
  end if;
end $$;
grant execute on function tests_g78_answers(text) to anon, authenticated;

-- ---- 1. as a visitor -----------------------------------------------------------
set local role anon;
select tests_logout();
do $$
begin
  if exists (select 1 from bookings) then
    raise exception 'FAIL: a visitor reads booking rows';
  end if;
  perform tests_g78_answers('anon');
  -- Kept for section 4, which checks these days against the bookings.
  perform set_config('tests.g78_given',
    (select array_agg(d order by d) from nearest_free_days(array[current_setting('tests.g78_r1')::uuid],
                                                           current_setting('tests.g78_day')::date) d)::text, false);
  raise notice 'PASS: a visitor gets at most 3 free days within 60 days, and nothing about bookings';
end $$;
reset role;

-- ---- 2. as a signed-in client ----------------------------------------------------
-- The client has bookings with this venue and sees them; the answer is
-- still only days, the same days.
set local role authenticated;
select tests_login_as('91780000-0000-0000-0000-0000000000b3');
do $$
begin
  if exists (select 1 from bookings where status = 'blocked') then
    raise exception 'FAIL: a client reads the venue''s calendar blocks';
  end if;
  perform tests_g78_answers('client');
  raise notice 'PASS: a signed-in client is told the same days, no more';
end $$;
reset role;

-- ---- 3. as the venue's owner -----------------------------------------------------
set local role authenticated;
select tests_login_as('91780000-0000-0000-0000-0000000000b1');
do $$
begin
  perform tests_g78_answers('owner');
  raise notice 'PASS: the owner is told the same public days';
end $$;
reset role;

-- ---- 4. every day returned is really free --------------------------------------
-- As the system, which sees every booking: each day the function gave the
-- visitor for space 1 (section 1) has no occupying booking overlapping the
-- whole day, and every day it skipped before the first is taken.
do $$
declare
  v_day date := current_setting('tests.g78_day')::date;
  v_given date[] := current_setting('tests.g78_given')::date[];
  v_bad date;
begin

  select g into v_bad
    from unnest(v_given) g
   where not exists (
     select 1 from unnest(array[current_setting('tests.g78_r1')::uuid]) s(id)
      where not exists (
        select 1 from bookings b
         where b.resource_id = s.id and b.status = any (booking_occupying_statuses())
           and tstzrange(b.starts_at, b.ends_at)
               && tstzrange((g + time '00:00') at time zone 'Africa/Luanda',
                            (g + time '23:59:59') at time zone 'Africa/Luanda')))
   limit 1;
  if v_bad is not null then
    raise exception 'FAIL: % was offered as free but is taken', v_bad;
  end if;
  if cardinality(v_given) <> 3 then
    raise exception 'FAIL: expected 3 days for space 1, got %', v_given;
  end if;
  -- The days skipped before the first one given are taken (11 and 12).
  if exists (
    select 1 from generate_series(v_day + 1, v_given[1] - 1, interval '1 day') g
     where not exists (
       select 1 from bookings b
        where b.resource_id = current_setting('tests.g78_r1')::uuid
          and b.status = any (booking_occupying_statuses())
          and tstzrange(b.starts_at, b.ends_at)
              && tstzrange((g::date + time '00:00') at time zone 'Africa/Luanda',
                           (g::date + time '23:59:59') at time zone 'Africa/Luanda'))) then
    raise exception 'FAIL: a free day before the first one given was skipped';
  end if;
  raise notice 'PASS: every day offered is free in the bookings, every day skipped is taken';
end $$;

-- ---- 5. off the site: an inactive space, a suspended owner ----------------------
update resources set is_active = false where id = current_setting('tests.g78_r2')::uuid;
update profiles set status = 'suspended' where id = '91780000-0000-0000-0000-0000000000b1';
set local role anon;
select tests_logout();
do $$
declare v_today date := (now() at time zone 'Africa/Luanda')::date;
begin
  if exists (select 1 from nearest_free_days(array[current_setting('tests.g78_r2')::uuid], v_today)) then
    raise exception 'FAIL: an inactive space has free days';
  end if;
  if exists (select 1 from nearest_free_days(array[current_setting('tests.g78_r1')::uuid], v_today)) then
    raise exception 'FAIL: a suspended owner''s space has public free days';
  end if;
  raise notice 'PASS: an inactive space, and a listing off the site, have no public free days';
end $$;
reset role;

-- ---- 6. who may call it -----------------------------------------------------------
do $$
begin
  if has_function_privilege('anon', 'nearest_free_days(uuid[], date)', 'execute') is not true
     or has_function_privilege('authenticated', 'nearest_free_days(uuid[], date)', 'execute') is not true then
    raise exception 'FAIL: the public cannot ask for the nearest free days';
  end if;
  if not (select prosecdef from pg_proc where oid = 'nearest_free_days(uuid[], date)'::regprocedure) then
    raise exception 'FAIL: nearest_free_days must be SECURITY DEFINER, or a visitor would see every day free';
  end if;
  raise notice 'PASS: visitors and signed-in users may ask; the function reads bookings as its owner';
end $$;

rollback;
