-- =====================================================================
-- The nearest free days, and the quote request window (0071, slice 43c).
--
--   * next_free_days: as a visitor, who sees no booking at all, the day a
--     space is taken is skipped and the next free days come back in
--     order; a blocked day counts as taken; with two spaces a day is free
--     when either is; spaces of listings the public may not see
--     (unpublished, or the owner suspended), and inactive spaces, give
--     nothing; never a day before today; at most 7;
--   * it returns days only: a visitor still reads no booking row;
--   * quote_request_days() is what quote_requests.expires_at defaults to,
--     and the public may read it (the visitor's explainer says it).
--
-- Seedless, as the real roles, one transaction rolled back (now() is
-- fixed throughout).
-- =====================================================================
\set ON_ERROR_STOP on
begin;

select tests_user('91710000-0000-0000-0000-0000000000b1', 'dono@g43cf.ao',   'provider');
select tests_user('91710000-0000-0000-0000-0000000000b2', 'oculto@g43cf.ao', 'provider');
select tests_user('91710000-0000-0000-0000-0000000000b3', 'cliente@g43cf.ao', 'client');

do $$
declare
  v_pub uuid := tests_provider('91710000-0000-0000-0000-0000000000b1', 'venue', 'g43cf');
  v_hid uuid := tests_provider('91710000-0000-0000-0000-0000000000b2', 'venue', 'g43cfh', false);
  v_today date := (now() at time zone 'Africa/Luanda')::date;
  v_r1 uuid; v_r2 uuid; v_hid_r uuid;
begin
  select id into v_r1 from resources where provider_id = v_pub;
  insert into resources (provider_id, name, capacity) values (v_pub, 'Segundo salão', 50) returning id into v_r2;
  select id into v_hid_r from resources where provider_id = v_hid;

  -- Space 1: taken on day +10 (confirmed) and day +11 (blocked).
  insert into bookings (provider_id, client_id, resource_id, status, starts_at, ends_at)
  values (v_pub, '91710000-0000-0000-0000-0000000000b3', v_r1, 'confirmed',
          ((v_today + 10) + time '15:00') at time zone 'Africa/Luanda',
          ((v_today + 10) + time '23:00') at time zone 'Africa/Luanda');
  insert into bookings (provider_id, resource_id, status, starts_at, ends_at, blocks_calendar)
  values (v_pub, v_r1, 'blocked',
          ((v_today + 11) + time '00:00') at time zone 'Africa/Luanda',
          ((v_today + 11) + time '23:59') at time zone 'Africa/Luanda', true);
  -- Space 2: taken on day +12 only.
  insert into bookings (provider_id, client_id, resource_id, status, starts_at, ends_at)
  values (v_pub, '91710000-0000-0000-0000-0000000000b3', v_r2, 'confirmed',
          ((v_today + 12) + time '10:00') at time zone 'Africa/Luanda',
          ((v_today + 12) + time '18:00') at time zone 'Africa/Luanda');

  perform set_config('tests.g43cf_r1', v_r1::text, false);
  perform set_config('tests.g43cf_r2', v_r2::text, false);
  perform set_config('tests.g43cf_hid', v_hid_r::text, false);
end $$;

-- ---- 1. as a visitor ---------------------------------------------------------
set local role anon;
select tests_logout();
do $$
declare
  v_today date := (now() at time zone 'Africa/Luanda')::date;
  v_r1 uuid := current_setting('tests.g43cf_r1')::uuid;
  v_r2 uuid := current_setting('tests.g43cf_r2')::uuid;
  v_hid uuid := current_setting('tests.g43cf_hid')::uuid;
  v_days date[];
begin
  if exists (select 1 from bookings) then
    raise exception 'FAIL: a visitor reads booking rows';
  end if;

  select array_agg(d order by d) into v_days from next_free_days(array[v_r1], v_today + 10, 3) d;
  if v_days is distinct from array[v_today + 12, v_today + 13, v_today + 14] then
    raise exception 'FAIL: space 1 from day 10 should be free on 12, 13, 14; got %', v_days;
  end if;

  -- Either space free is enough: day 10 and 11 have space 2, day 12 has space 1.
  select array_agg(d order by d) into v_days from next_free_days(array[v_r1, v_r2], v_today + 10, 3) d;
  if v_days is distinct from array[v_today + 10, v_today + 11, v_today + 12] then
    raise exception 'FAIL: two spaces should share their free days; got %', v_days;
  end if;

  -- A hidden listing's space, or nothing at all, has no free days to tell.
  if exists (select 1 from next_free_days(array[v_hid], v_today, 3)) then
    raise exception 'FAIL: an unpublished listing''s space has public free days';
  end if;
  if exists (select 1 from next_free_days('{}'::uuid[], v_today, 3))
     or exists (select 1 from next_free_days(null, v_today, 3)) then
    raise exception 'FAIL: no spaces should give no days';
  end if;

  -- Never before today, never more than 7.
  select array_agg(d order by d) into v_days from next_free_days(array[v_r1], v_today - 30, 2) d;
  if v_days is distinct from array[v_today, v_today + 1] then
    raise exception 'FAIL: a past start should begin today; got %', v_days;
  end if;
  if (select count(*) from next_free_days(array[v_r1], v_today, 50)) <> 7 then
    raise exception 'FAIL: more than 7 days returned';
  end if;

  if quote_request_days() <> 14 then
    raise exception 'FAIL: a visitor reads the quote window as %', quote_request_days();
  end if;
  raise notice 'PASS: a visitor gets the nearest free days of public spaces, and nothing about bookings';
end $$;
reset role;

-- ---- 2. an inactive space has no free days ------------------------------------
update resources set is_active = false where id = current_setting('tests.g43cf_r2')::uuid;
set local role authenticated;
select tests_login_as('91710000-0000-0000-0000-0000000000b3');
do $$
declare v_today date := (now() at time zone 'Africa/Luanda')::date;
begin
  if exists (select 1 from next_free_days(array[current_setting('tests.g43cf_r2')::uuid], v_today, 3)) then
    raise exception 'FAIL: an inactive space has free days';
  end if;
  raise notice 'PASS: a signed-in user may ask; an inactive space has none';
end $$;
reset role;

-- ---- 2b. a listing the public may not see has no free days ----------------------
-- provider_is_public decides, as for every public read: here the owner's
-- account is suspended, so the published, verified listing is off the site
-- and its space tells nothing (later rules of that function, such as a
-- moderation hide, apply the same way).
update profiles set status = 'suspended' where id = '91710000-0000-0000-0000-0000000000b1';
set local role anon;
select tests_logout();
do $$
declare v_today date := (now() at time zone 'Africa/Luanda')::date;
begin
  if exists (select 1 from next_free_days(array[current_setting('tests.g43cf_r1')::uuid], v_today, 3)) then
    raise exception 'FAIL: a suspended owner''s space has public free days';
  end if;
  raise notice 'PASS: a listing off the site (owner suspended) has no public free days';
end $$;
reset role;
update profiles set status = 'active' where id = '91710000-0000-0000-0000-0000000000b1';

-- ---- 3. the quote window is the column default --------------------------------
do $$
declare v_default text;
begin
  select pg_get_expr(d.adbin, d.adrelid) into v_default
    from pg_attrdef d join pg_attribute a on a.attrelid = d.adrelid and a.attnum = d.adnum
   where d.adrelid = 'public.quote_requests'::regclass and a.attname = 'expires_at';
  if v_default not like '%quote_request_days()%' then
    raise exception 'FAIL: quote_requests.expires_at does not default through quote_request_days(): %', v_default;
  end if;
  if has_function_privilege('anon', 'next_free_days(uuid[], date, integer)', 'execute') is not true
     or has_function_privilege('authenticated', 'next_free_days(uuid[], date, integer)', 'execute') is not true then
    raise exception 'FAIL: the public cannot ask for free days';
  end if;
  raise notice 'PASS: the quote window has one source, read by the default and the page';
end $$;

rollback;
