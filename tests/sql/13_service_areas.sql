-- =====================================================================
-- Where a supplier works, and whose street is shown (0051, slice 55).
--
--   * the street, latitude and longitude are not readable as columns by
--     visitors or signed-in users; provider_address() returns them by
--     address_visibility, plus the owner and administrators;
--   * every other providers column stays readable, except the five
--     private ones 0058 closes (a column added later and not granted
--     would break the app quietly);
--   * provider_service_areas is public with its supplier, and only the
--     owner writes it;
--   * search's rule and quote matching agree: in the zone, or serving it.
--
-- Runs seedless, as the real anon and authenticated roles.
-- =====================================================================
\set ON_ERROR_STOP on
begin;

select tests_user('91550000-0000-0000-0000-000000000001', 'canalizador@g55.ao', 'provider');
select tests_user('91550000-0000-0000-0000-000000000002', 'cliente@g55.ao',     'client');
select tests_user('91550000-0000-0000-0000-000000000003', 'outro@g55.ao',       'client');
select tests_user('91550000-0000-0000-0000-000000000009', 'admin@g55.ao',       'admin');

-- A province with two municípios; the supplier lives in Viana.
insert into locations (id, parent_id, level, slug, name) values
  ('93550000-0000-0000-0000-000000000001', null, 'province', 't-g55-luanda', 'Luanda (g55)');
insert into locations (id, parent_id, level, slug, name) values
  ('93550000-0000-0000-0000-000000000002', '93550000-0000-0000-0000-000000000001', 'municipality', 't-g55-viana',   'Viana (g55)'),
  ('93550000-0000-0000-0000-000000000003', '93550000-0000-0000-0000-000000000001', 'municipality', 't-g55-cacuaco', 'Cacuaco (g55)'),
  ('93550000-0000-0000-0000-000000000004', '93550000-0000-0000-0000-000000000001', 'municipality', 't-g55-belas',   'Belas (g55)');

create temp table g55 on commit drop as
select tests_provider('91550000-0000-0000-0000-000000000001', 'venue', 'g55') as provider_id;
grant select on g55 to anon, authenticated;

update providers
   set location_id = '93550000-0000-0000-0000-000000000002',
       address_line = 'Rua da casa, 12', lat = -8.9, lng = 13.3,
       address_visibility = 'after_booking'
 where id = (select provider_id from g55);

-- The client's booking, accepted; the other client only asked.
insert into bookings (provider_id, client_id, resource_id, status, starts_at, ends_at)
select p.id, '91550000-0000-0000-0000-000000000002', r.id, 'accepted', '2027-03-10 10:00+01', '2027-03-10 18:00+01'
  from providers p join resources r on r.provider_id = p.id where p.id = (select provider_id from g55);
insert into bookings (provider_id, client_id, resource_id, status, starts_at, ends_at)
select p.id, '91550000-0000-0000-0000-000000000003', r.id, 'requested', '2027-03-11 10:00+01', '2027-03-11 18:00+01'
  from providers p join resources r on r.provider_id = p.id where p.id = (select provider_id from g55);

-- ---- 1. the columns -------------------------------------------------------
do $$
declare v_bad text;
begin
  select string_agg(r || '.' || c, ', ') into v_bad
    from unnest(array['anon', 'authenticated']) r, unnest(array['address_line', 'lat', 'lng']) c
   where has_column_privilege(r, 'providers', c, 'select');
  if v_bad is not null then raise exception 'FAIL: the street is readable as a column by %', v_bad; end if;

  -- Every other column is readable by authenticated: one added to providers
  -- later and left out of 0052's grant would fail queries quietly. The five
  -- private fields are read through provider_private() since 0058
  -- (tests/sql/16_provider_private_columns.sql), the two document flags
  -- through provider_document_flags() since 0068.
  select string_agg(column_name, ', ') into v_bad
    from information_schema.columns
   where table_schema = 'public' and table_name = 'providers'
     and column_name not in ('address_line', 'lat', 'lng',
                             'owner_id', 'email', 'social', 'verified_by', 'rejection_reason',
                             'documents_complete', 'documents_grace')
     and not has_column_privilege('authenticated', 'providers', column_name, 'select');
  if v_bad is not null then
    raise exception 'FAIL: providers columns not granted to authenticated (add them to the grant): %', v_bad;
  end if;

  -- And the list is exactly what was intended: nothing more is readable.
  select string_agg(column_name, ', ' order by column_name) into v_bad
    from information_schema.columns
   where table_schema = 'public' and table_name = 'providers'
     and has_column_privilege('authenticated', 'providers', column_name, 'select');
  if v_bad is distinct from
     'address_visibility, category_id, concurrency_limit, created_at, description, id, is_demo, '
     'is_published, location_id, name, phone, published_at, slug, submitted_at, supplier_type, '
     'updated_at, verification_status, verified_at, verified_badge, website, whatsapp, years_active_declared' then
    raise exception 'FAIL: authenticated reads these providers columns: %', v_bad;
  end if;
  raise notice 'PASS: the street is no column anyone reads; every other providers column but the private five is granted';
end $$;

-- ---- 2. provider_address, by visibility -------------------------------------
set role anon;
select tests_logout();
do $$
begin
  if exists (select 1 from provider_address((select provider_id from g55))) then
    raise exception 'FAIL: a visitor read an after_booking street';
  end if;
  raise notice 'PASS: a visitor does not see an after_booking street';
end $$;
reset role;

set role authenticated;
select tests_login_as('91550000-0000-0000-0000-000000000003');
do $$
begin
  if exists (select 1 from provider_address((select provider_id from g55))) then
    raise exception 'FAIL: a client whose request was not accepted read the street';
  end if;
  raise notice 'PASS: a request not yet accepted does not reveal the street';
end $$;
select tests_login_as('91550000-0000-0000-0000-000000000002');
do $$
begin
  if (select address_line from provider_address((select provider_id from g55))) is distinct from 'Rua da casa, 12' then
    raise exception 'FAIL: the client of an accepted booking cannot read the street';
  end if;
  raise notice 'PASS: the client of an accepted booking reads the street';
end $$;
select tests_login_as('91550000-0000-0000-0000-000000000001');
do $$
begin
  if not exists (select 1 from provider_address((select provider_id from g55))) then
    raise exception 'FAIL: the owner cannot read their own street';
  end if;
  raise notice 'PASS: the owner reads their own street';
end $$;
reset role;

update providers set address_visibility = 'area_only' where id = (select provider_id from g55);
set role authenticated;
select tests_login_as('91550000-0000-0000-0000-000000000002');
do $$
begin
  if exists (select 1 from provider_address((select provider_id from g55))) then
    raise exception 'FAIL: an area_only street reached a client';
  end if;
  raise notice 'PASS: area_only shows the street to nobody but the owner and administrators';
end $$;
select tests_login_as('91550000-0000-0000-0000-000000000009');
do $$
begin
  if not exists (select 1 from provider_address((select provider_id from g55))) then
    raise exception 'FAIL: an administrator cannot read the street';
  end if;
end $$;
reset role;

update providers set address_visibility = 'public' where id = (select provider_id from g55);
set role anon;
select tests_logout();
do $$
begin
  if not exists (select 1 from provider_address((select provider_id from g55))) then
    raise exception 'FAIL: a visitor cannot read a public street';
  end if;
  raise notice 'PASS: public premises show their street to visitors';
end $$;
reset role;

-- ---- 3. service areas: public with the supplier, written by the owner -----
set role authenticated;
select tests_login_as('91550000-0000-0000-0000-000000000001');
insert into provider_service_areas (provider_id, location_id)
select provider_id, '93550000-0000-0000-0000-000000000003' from g55;
select tests_login_as('91550000-0000-0000-0000-000000000003');
do $$
begin
  begin
    insert into provider_service_areas (provider_id, location_id)
    select provider_id, '93550000-0000-0000-0000-000000000004' from g55;
    raise exception 'FAIL: a stranger added an area to someone else''s listing';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS: only the owner writes a listing''s areas';
end $$;
reset role;

set role anon;
select tests_logout();
do $$
declare v_id uuid := (select provider_id from g55);
begin
  if (select count(*) from provider_service_areas where provider_id = v_id) <> 1 then
    raise exception 'FAIL: a visitor does not see a public supplier''s areas';
  end if;
  -- Located in Viana, serving Cacuaco: matches both, and the province.
  if not provider_serves_zone(v_id, '93550000-0000-0000-0000-000000000002', '93550000-0000-0000-0000-000000000003') then
    raise exception 'FAIL: a supplier serving Cacuaco does not match Cacuaco';
  end if;
  if not provider_serves_zone(v_id, '93550000-0000-0000-0000-000000000002', '93550000-0000-0000-0000-000000000001') then
    raise exception 'FAIL: a supplier in Viana does not match its province';
  end if;
  if provider_serves_zone(v_id, '93550000-0000-0000-0000-000000000002', '93550000-0000-0000-0000-000000000004') then
    raise exception 'FAIL: a supplier matched Belas, which it neither is in nor serves';
  end if;
  raise notice 'PASS: in the zone or serving it, either containing the other; nowhere else';
end $$;
reset role;

-- ---- 4. quote matching follows the areas ------------------------------------
set role authenticated;
select tests_login_as('91550000-0000-0000-0000-000000000002');
do $$
declare v_id uuid;
begin
  insert into quote_requests (client_id, category_id, location_id, description)
  values ('91550000-0000-0000-0000-000000000002',
          (select category_id from providers where id = (select provider_id from g55)),
          '93550000-0000-0000-0000-000000000003', 'Preciso de um salão em Cacuaco')
  returning id into v_id;
  perform set_config('tests.g55_request', v_id::text, true);
end $$;
select tests_login_as('91550000-0000-0000-0000-000000000001');
do $$
declare v_req uuid := current_setting('tests.g55_request')::uuid;
begin
  if not exists (select 1 from quote_requests where id = v_req) then
    raise exception 'FAIL: a supplier serving Cacuaco cannot read a Cacuaco request';
  end if;
  if not quote_request_open_and_matches(v_req, (select provider_id from g55)) then
    raise exception 'FAIL: quote_request_open_and_matches ignores service areas';
  end if;
  raise notice 'PASS: a supplier reads, and may answer, a request in an area it serves';
end $$;
reset role;
do $$
begin
  if not exists (select 1 from notification_outbox
                  where source_id = current_setting('tests.g55_request') and kind = 'quote_request_new'
                    and recipient_id = '91550000-0000-0000-0000-000000000001') then
    raise exception 'FAIL: the supplier serving the area was not told about the request';
  end if;
  raise notice 'PASS: the notification reaches a supplier through its service area';
end $$;

rollback;
