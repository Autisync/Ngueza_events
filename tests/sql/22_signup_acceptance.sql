-- =====================================================================
-- Sign-up acceptance, whichever way the account was created (0065, slice 41c),
-- per role.
--
--   * age_confirmations: RLS on; a signed-in account reads only its own
--     row; no session role inserts, changes or removes one; visitors see
--     nothing;
--   * signup_requirements_missing(): what an account still lacks, of
--     terms, privacy and age; asked about someone else by a signed-in
--     user it answers "everything", never a fact about them; visitors
--     cannot call it;
--   * accept_signup_terms(): the screen's one write, for the caller only:
--     refuses a visitor, a suspended account, a version that is no longer
--     the one in force (signup_acceptance_stale) and a missing 18+
--     statement (signup_acceptance_age); records each missing kind once;
--     asks an older account only for what it lacks;
--   * the database refuses bookings, quote requests, quote offers,
--     reviews, reports (through file_report()) and supplier registration
--     from an account that has not accepted (signup_acceptance_required),
--     and lets it through afterwards; administrators and the server pass.
--
-- Seedless, as the real roles, one transaction rolled back.
-- =====================================================================
\set ON_ERROR_STOP on
begin;

-- g41c-1: created with Google, nothing recorded.
-- g41c-2: signed up by email before 0065: terms and privacy, no 18+ record.
-- g41c-3: a supplier who signed up by email after 0065 (everything).
-- g41c-4: another client, everything recorded.
-- g41c-9: an administrator with nothing recorded.
select tests_user('41c00000-0000-0000-0000-000000000001', 'google@g41c.ao', 'client', false);
select tests_user('41c00000-0000-0000-0000-000000000002', 'antigo@g41c.ao', 'client', false);
select tests_user('41c00000-0000-0000-0000-000000000003', 'dona@g41c.ao',   'provider');
select tests_user('41c00000-0000-0000-0000-000000000004', 'outra@g41c.ao',  'client');
select tests_user('41c00000-0000-0000-0000-000000000009', 'admin@g41c.ao',  'admin', false);
insert into legal_acceptances (profile_id, document_id, context)
select '41c00000-0000-0000-0000-000000000002', id, 'signup' from legal_current where kind in ('terms', 'privacy');

do $$
declare
  v_pub uuid := tests_provider('41c00000-0000-0000-0000-000000000003', 'venue', 'g41c');
  v_category uuid; v_location uuid; v_resource uuid; v_request uuid;
begin
  select category_id, location_id into v_category, v_location from providers where id = v_pub;
  select id into v_resource from resources where provider_id = v_pub;
  -- A request the supplier could answer, from the client who accepted.
  insert into quote_requests (client_id, category_id, location_id, description)
  values ('41c00000-0000-0000-0000-000000000004', v_category, v_location, 'Pedido de teste do slice 41c')
  returning id into v_request;
  perform set_config('tests.g41c_pub', v_pub::text, false);
  perform set_config('tests.g41c_resource', v_resource::text, false);
  perform set_config('tests.g41c_category', v_category::text, false);
  perform set_config('tests.g41c_location', v_location::text, false);
  perform set_config('tests.g41c_request', v_request::text, false);
end $$;

-- Re-asserted after each refusal: the account still lacks it all.
create function pg_temp.g41c_missing(p uuid) returns text[] language sql as $$
  select signup_requirements_missing(p)
$$;

-- ---- 1. grants -----------------------------------------------------------
do $$
declare v_bad text;
begin
  if not (select relrowsecurity from pg_class where oid = 'public.age_confirmations'::regclass) then
    raise exception 'FAIL: age_confirmations has no row-level security';
  end if;
  select string_agg(r || ':' || p, ', ') into v_bad
    from unnest(array['anon', 'authenticated']) r
   cross join unnest(array['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p
   where has_table_privilege(r, 'age_confirmations', p);
  if v_bad is not null then
    raise exception 'FAIL: session roles can write age_confirmations: %', v_bad;
  end if;
  if has_table_privilege('anon', 'age_confirmations', 'SELECT') then
    raise exception 'FAIL: a visitor can read age_confirmations';
  end if;
  if not has_table_privilege('authenticated', 'age_confirmations', 'SELECT') then
    raise exception 'FAIL: a signed-in account cannot read its own 18+ record';
  end if;
  if not has_table_privilege('service_role', 'age_confirmations', 'INSERT') then
    raise exception 'FAIL: the email sign-up (service_role) cannot record the 18+ statement';
  end if;

  if has_function_privilege('anon', 'signup_requirements_missing(uuid)', 'execute')
     or has_function_privilege('anon', 'accept_signup_terms(uuid[], boolean)', 'execute') then
    raise exception 'FAIL: a visitor can call a sign-up acceptance function';
  end if;
  if not (has_function_privilege('authenticated', 'signup_requirements_missing(uuid)', 'execute')
          and has_function_privilege('authenticated', 'accept_signup_terms(uuid[], boolean)', 'execute')
          and has_function_privilege('service_role', 'signup_requirements_missing(uuid)', 'execute')) then
    raise exception 'FAIL: the screen or the server lost a sign-up acceptance function';
  end if;
  if has_function_privilege('anon', 'require_signup_acceptance()', 'execute')
     or has_function_privilege('authenticated', 'require_signup_acceptance()', 'execute') then
    raise exception 'FAIL: the trigger function is callable by a session role';
  end if;
  raise notice 'PASS: age_confirmations is read-own for accounts, closed to visitors, and written by nobody but the server';
end $$;

-- ---- 2. what each account lacks ------------------------------------------
do $$
begin
  if pg_temp.g41c_missing('41c00000-0000-0000-0000-000000000001') <> array['terms', 'privacy', 'age'] then
    raise exception 'FAIL: a Google account lacks %, not everything', pg_temp.g41c_missing('41c00000-0000-0000-0000-000000000001');
  end if;
  if pg_temp.g41c_missing('41c00000-0000-0000-0000-000000000002') <> array['age'] then
    raise exception 'FAIL: an older email account lacks %, not only the 18+ statement', pg_temp.g41c_missing('41c00000-0000-0000-0000-000000000002');
  end if;
  if pg_temp.g41c_missing('41c00000-0000-0000-0000-000000000004') <> '{}' then
    raise exception 'FAIL: an account that accepted everything still lacks %', pg_temp.g41c_missing('41c00000-0000-0000-0000-000000000004');
  end if;
  raise notice 'PASS: everything for a Google account, only the 18+ statement for an older one, nothing once recorded';
end $$;

-- ---- 3. visitors -----------------------------------------------------------
set local role anon;
select tests_logout();
do $$
begin
  begin
    perform accept_signup_terms('{}', true);
    raise exception 'FAIL: a visitor called accept_signup_terms()';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from age_confirmations;
    raise exception 'FAIL: a visitor read age_confirmations';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS: a visitor can neither accept nor read who stated their age';
end $$;
reset role;

-- ---- 4. reading and writing the 18+ record ---------------------------------
set local role authenticated;
select tests_login_as('41c00000-0000-0000-0000-000000000004');
do $$
declare v_n int;
begin
  select count(*) into v_n from age_confirmations;
  if v_n <> 1 then raise exception 'FAIL: an account reads % 18+ records, not only its own', v_n; end if;
  if signup_requirements_missing('41c00000-0000-0000-0000-000000000003') <> array['terms', 'privacy', 'age'] then
    raise exception 'FAIL: asked about someone else, the function told the truth about them';
  end if;
  begin
    update age_confirmations set confirmed_at = now() - interval '9 years';
    raise exception 'FAIL: an account rewrote when it stated its age';
  exception when insufficient_privilege then null;
  end;
  begin
    delete from age_confirmations;
    raise exception 'FAIL: an account removed its 18+ record';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS: an account reads only its own 18+ record, learns nothing about others, and cannot change it';
end $$;

select tests_login_as('41c00000-0000-0000-0000-000000000001');
do $$
begin
  begin
    insert into age_confirmations (profile_id) values ('41c00000-0000-0000-0000-000000000001');
    raise exception 'FAIL: an account stated its age without the screen';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS: the 18+ statement is recorded only through accept_signup_terms()';
end $$;

-- ---- 5. the database refuses key writes before acceptance -----------------
do $$
declare
  v_pub uuid := current_setting('tests.g41c_pub')::uuid;
begin
  begin
    insert into bookings (provider_id, client_id, resource_id, starts_at, ends_at)
    values (v_pub, '41c00000-0000-0000-0000-000000000001', current_setting('tests.g41c_resource')::uuid,
            now() + interval '60 days', now() + interval '60 days 10 hours');
    raise exception 'FAIL: a booking from an account that has not accepted';
  exception when check_violation then
    if sqlerrm not like 'accept the terms%' then raise; end if;
  end;
  begin
    insert into quote_requests (client_id, category_id, location_id, description)
    values ('41c00000-0000-0000-0000-000000000001', current_setting('tests.g41c_category')::uuid,
            current_setting('tests.g41c_location')::uuid, 'Pedido sem aceitar os termos');
    raise exception 'FAIL: a quote request from an account that has not accepted';
  exception when check_violation then
    if sqlerrm not like 'accept the terms%' then raise; end if;
  end;
  begin
    insert into reviews (provider_id, author_id, rating_overall)
    values (v_pub, '41c00000-0000-0000-0000-000000000001', 5);
    raise exception 'FAIL: a review from an account that has not accepted';
  exception when check_violation then
    if sqlerrm not like 'accept the terms%' then raise; end if;
  end;
  begin
    insert into providers (owner_id, supplier_type, slug, name, category_id, location_id)
    values ('41c00000-0000-0000-0000-000000000001', 'venue', 'g41c-sem-termos', 'Sem Termos',
            current_setting('tests.g41c_category')::uuid, current_setting('tests.g41c_location')::uuid);
    raise exception 'FAIL: a supplier registration from an account that has not accepted';
  exception when check_violation then
    if sqlerrm not like 'accept the terms%' then raise; end if;
  end;
  -- file_report() runs as its owner, with the caller's auth.uid().
  begin
    perform file_report('provider', v_pub, 'wrong_info', null);
    raise exception 'FAIL: a report from an account that has not accepted';
  exception when check_violation then
    if sqlerrm not like 'accept the terms%' then raise; end if;
  end;
  raise notice 'PASS: bookings, quote requests, reviews, supplier registration and reports are refused before acceptance';
end $$;

-- The supplier side: a quote offer, from a supplier who lacks the 18+ statement.
reset role;
delete from age_confirmations where profile_id = '41c00000-0000-0000-0000-000000000003';
set local role authenticated;
select tests_login_as('41c00000-0000-0000-0000-000000000003');
do $$
begin
  begin
    insert into quote_offers (quote_request_id, provider_id, price_minor)
    values (current_setting('tests.g41c_request')::uuid, current_setting('tests.g41c_pub')::uuid, 100000);
    raise exception 'FAIL: a quote offer from a supplier who has not stated their age';
  exception when check_violation then
    if sqlerrm not like 'accept the terms%' then raise; end if;
  end;
  raise notice 'PASS: a quote offer is refused while the 18+ statement is missing, whatever else was accepted';
end $$;
reset role;
insert into age_confirmations (profile_id) values ('41c00000-0000-0000-0000-000000000003');

-- ---- 6. administrators pass ------------------------------------------------
set local role authenticated;
select tests_login_as('41c00000-0000-0000-0000-000000000009');
do $$
begin
  insert into bookings (provider_id, client_id, resource_id, status, starts_at, ends_at)
  values (current_setting('tests.g41c_pub')::uuid, null, current_setting('tests.g41c_resource')::uuid, 'blocked',
          now() + interval '90 days', now() + interval '90 days 10 hours');
  raise notice 'PASS: an administrator with nothing recorded is not stopped';
end $$;
reset role;

-- ---- 7. the screen's write -------------------------------------------------
set local role authenticated;
select tests_login_as('41c00000-0000-0000-0000-000000000001');
do $$
declare
  v_terms uuid := (select id from legal_current where kind = 'terms');
  v_privacy uuid := (select id from legal_current where kind = 'privacy');
  v_left text[];
begin
  -- Without the 18+ statement: refused, nothing recorded.
  begin
    perform accept_signup_terms(array[v_terms, v_privacy], false);
    raise exception 'FAIL: accepted without the 18+ statement';
  exception when check_violation then
    if sqlerrm not like '%18+%' then raise; end if;
  end;
  -- Not the versions in force (the screen showed something else): refused.
  begin
    perform accept_signup_terms(array[gen_random_uuid(), v_privacy], true);
    raise exception 'FAIL: accepted a terms version that is not in force';
  exception when check_violation then
    if sqlerrm not like '%not the one shown%' then raise; end if;
  end;
  if pg_temp.g41c_missing('41c00000-0000-0000-0000-000000000001') <> array['terms', 'privacy', 'age'] then
    raise exception 'FAIL: a refused acceptance recorded something';
  end if;

  v_left := accept_signup_terms(array[v_terms, v_privacy], true);
  if v_left <> '{}' then raise exception 'FAIL: still lacking % after accepting', v_left; end if;
  -- Twice: nothing more recorded.
  v_left := accept_signup_terms(array[v_terms, v_privacy], true);
  if (select count(*) from legal_acceptances where profile_id = '41c00000-0000-0000-0000-000000000001') <> 2
     or (select context from legal_acceptances where profile_id = '41c00000-0000-0000-0000-000000000001' limit 1) <> 'signup' then
    raise exception 'FAIL: the screen did not record terms and privacy once, as a sign-up';
  end if;
  if not exists (select 1 from age_confirmations where profile_id = '41c00000-0000-0000-0000-000000000001') then
    raise exception 'FAIL: the 18+ statement was not recorded';
  end if;

  -- Now the same booking goes through.
  insert into bookings (provider_id, client_id, resource_id, starts_at, ends_at)
  values (current_setting('tests.g41c_pub')::uuid, '41c00000-0000-0000-0000-000000000001',
          current_setting('tests.g41c_resource')::uuid,
          now() + interval '60 days', now() + interval '60 days 10 hours');
  raise notice 'PASS: the screen records terms, privacy and the 18+ statement once, refuses a stale version or no statement, and then the account books';
end $$;

select tests_login_as('41c00000-0000-0000-0000-000000000002');
do $$
begin
  if accept_signup_terms('{}', true) <> '{}' then raise exception 'FAIL: an older account still lacks something'; end if;
  if (select count(*) from legal_acceptances where profile_id = '41c00000-0000-0000-0000-000000000002') <> 2 then
    raise exception 'FAIL: an older account accepted the terms a second time';
  end if;
  raise notice 'PASS: an older account is asked only for the 18+ statement, and nothing else is recorded again';
end $$;
reset role;

-- ---- 8. a suspended account cannot accept ---------------------------------
update profiles set status = 'suspended' where id = '41c00000-0000-0000-0000-000000000004';
delete from age_confirmations where profile_id = '41c00000-0000-0000-0000-000000000004';
set local role authenticated;
select tests_login_as('41c00000-0000-0000-0000-000000000004');
do $$
begin
  begin
    perform accept_signup_terms('{}', true);
    raise exception 'FAIL: a suspended account accepted';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS: a suspended account cannot accept';
end $$;
reset role;

-- ---- 9. the server passes --------------------------------------------------
delete from legal_acceptances where profile_id = '41c00000-0000-0000-0000-000000000001';
set local role service_role;
select tests_login_as('41c00000-0000-0000-0000-000000000001');
do $$
begin
  insert into quote_requests (client_id, category_id, location_id, description)
  values ('41c00000-0000-0000-0000-000000000001', current_setting('tests.g41c_category')::uuid,
          current_setting('tests.g41c_location')::uuid, 'Escrito pelo servidor');
  raise notice 'PASS: the server (service_role) is not stopped by the trigger';
end $$;
reset role;

rollback;
