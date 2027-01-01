-- =====================================================================
-- Who looked at a parceiro's page and who asked (0084, slice 92).
--
--   * the owner and an administrator get one row; another parceiro, a
--     client and a visitor get none, and a visitor may not even call it;
--   * viewers counts sessions once, leaves out views with no session and
--     views older than the span; requests leaves out the owner's blocks;
--   * the span is kept between 1 and 90 days.
--
-- Seedless, as the real roles, one transaction rolled back.
-- =====================================================================
\set ON_ERROR_STOP on
begin;

select tests_user('91840000-0000-0000-0000-0000000000b1', 'dono@g84.ao',    'provider');
select tests_user('91840000-0000-0000-0000-0000000000b2', 'outro@g84.ao',   'provider');
select tests_user('91840000-0000-0000-0000-0000000000b3', 'cliente@g84.ao', 'client');
select tests_user('91840000-0000-0000-0000-0000000000b4', 'admin@g84.ao',   'admin');

do $$
declare
  v_p uuid := tests_provider('91840000-0000-0000-0000-0000000000b1', 'venue', 'g84');
  v_r uuid;
begin
  select id into v_r from resources where provider_id = v_p;
  insert into events (name, session_id, provider_id, created_at) values
    ('provider_viewed', 'a', v_p, now()), ('provider_viewed', 'a', v_p, now() - interval '1 day'),
    ('provider_viewed', 'b', v_p, now() - interval '2 days'), ('provider_viewed', null, v_p, now()),
    ('phone_revealed', 'c', v_p, now()), ('provider_viewed', 'old', v_p, now() - interval '100 days');
  insert into bookings (provider_id, client_id, resource_id, status, starts_at, ends_at)
  values (v_p, '91840000-0000-0000-0000-0000000000b3', v_r, 'requested', now() + interval '20 days', now() + interval '20 days 5 hours');
  insert into bookings (provider_id, resource_id, status, starts_at, ends_at, blocks_calendar)
  values (v_p, v_r, 'blocked', now() + interval '30 days', now() + interval '30 days 5 hours', true);
  perform set_config('g84.p', v_p::text, true);
end $$;

set local role authenticated;
select tests_login_as('91840000-0000-0000-0000-0000000000b1');
do $$
declare v record; v_p uuid := current_setting('g84.p')::uuid;
begin
  select * into v from provider_attention(v_p, 30);
  if v.viewers is distinct from 2 then raise exception 'FAIL: two sessions, got %', v.viewers; end if;
  if v.requests is distinct from 1 then raise exception 'FAIL: one request with the block left out, got %', v.requests; end if;
  select * into v from provider_attention(v_p, 9999);
  if v.viewers is distinct from 2 then raise exception 'FAIL: the span went past 90 days'; end if;
  raise notice 'PASS: the owner reads two sessions and one request';
end $$;
reset role;

set local role authenticated;
select tests_login_as('91840000-0000-0000-0000-0000000000b4');
do $$
declare v record; v_p uuid := current_setting('g84.p')::uuid;
begin
  if (select count(*) from provider_attention(v_p, 30)) <> 1 then raise exception 'FAIL: an administrator reads nothing'; end if;
end $$;
reset role;

set local role authenticated;
select tests_login_as('91840000-0000-0000-0000-0000000000b2');
do $$
declare v record; v_p uuid := current_setting('g84.p')::uuid;
begin
  if exists (select 1 from provider_attention(v_p, 30)) then raise exception 'FAIL: another parceiro reads it'; end if;
end $$;
reset role;

set local role authenticated;
select tests_login_as('91840000-0000-0000-0000-0000000000b3');
do $$
declare v record; v_p uuid := current_setting('g84.p')::uuid;
begin
  if exists (select 1 from provider_attention(v_p, 30)) then raise exception 'FAIL: a client reads it'; end if;
  raise notice 'PASS: nobody else reads anything';
end $$;
reset role;

do $$ begin
  if has_function_privilege('anon', 'provider_attention(uuid, integer)', 'execute') then
    raise exception 'FAIL: a visitor may call provider_attention';
  end if;
  raise notice 'PASS: a visitor may not call it';
end $$;

rollback;
