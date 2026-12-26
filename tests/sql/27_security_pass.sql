-- =====================================================================
-- The security pass (0081, slice e11), per role, each case the internal
-- review reproduced. Every assertion here fails on a database without
-- 0081.
--
--   1. a listing cannot be born verified or published, nor its verifier
--      written by its owner;
--   2. a manual block names no client;
--   3. a review needs the author's own completed booking at that
--      business, and carries no reply;
--   4. an offer is born 'submitted';
--   5. a legal acceptance names only the person's own booking, and is
--      timed by the database;
--   6. no session role writes a help request;
--   7. quote requests: 10 an hour per account;
--   8. newsletter: a visitor writes neither token nor profile;
--   9. events: a visitor writes none, an account only its own booking
--      request, naming its own booking, once;
--  10. object keys carry their booking's or business's prefix;
--  11. a suspended account writes nothing, and still reads;
--  12. with admin_requires_aal2 on, an aal1 administrator is no
--      administrator, and no session role can turn it off;
--  13. definer functions answer only what the caller may know;
--  14. scheduled and admin jobs are not callable by visitors;
--  15. every SECURITY DEFINER function searches pg_temp last, and a temp
--      table cannot make anyone an administrator.
--
-- Seedless, as the real roles, one transaction rolled back.
-- =====================================================================
\set ON_ERROR_STOP on
begin;

-- The statement must fail with this SQLSTATE (and, when given, this
-- constraint), as whoever runs it.
create function pg_temp.refused(p_sql text, p_code text, p_label text, p_constraint text default null)
returns void language plpgsql as $f$
declare
  v_state text;
  v_constraint text;
begin
  begin
    execute p_sql;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_constraint = constraint_name;
    if v_state <> p_code or (p_constraint is not null and v_constraint is distinct from p_constraint) then
      raise exception 'FAIL: % — refused with % (%), expected % (%)', p_label, v_state, v_constraint, p_code, p_constraint;
    end if;
    raise notice 'PASS: %', p_label;
    return;
  end;
  raise exception 'FAIL: % — it was allowed', p_label;
end $f$;

select tests_user('91800000-0000-0000-0000-000000000001', 'dona@e11.ao',     'provider');
select tests_user('91800000-0000-0000-0000-000000000002', 'outra@e11.ao',    'provider');
select tests_user('91800000-0000-0000-0000-000000000003', 'escondida@e11.ao','provider');
select tests_user('91800000-0000-0000-0000-000000000010', 'ana@e11.ao',      'client');
select tests_user('91800000-0000-0000-0000-000000000011', 'joao@e11.ao',     'client');
select tests_user('91800000-0000-0000-0000-000000000012', 'mallory@e11.ao',  'client');
select tests_user('91800000-0000-0000-0000-000000000099', 'admin@e11.ao',    'admin');
update profiles set full_name = 'João Baptista' where id = '91800000-0000-0000-0000-000000000011';
update profiles set full_name = 'Sara Mendes'   where id = '91800000-0000-0000-0000-000000000003';
update profiles set full_name = 'Ana Paula'     where id = '91800000-0000-0000-0000-000000000010';
update profiles set full_name = 'Administração NGUEZA' where id = '91800000-0000-0000-0000-000000000099';

-- P: public venue of dona; Q: public venue of outra; H: unpublished venue
-- of escondida. Bookings: Ana's completed one at P, Ana's confirmed one
-- at P, Ana's awaiting_payment one at P.
do $$
declare
  v_p uuid := tests_provider('91800000-0000-0000-0000-000000000001', 'venue', 'e11p');
  v_q uuid := tests_provider('91800000-0000-0000-0000-000000000002', 'venue', 'e11q');
  v_h uuid := tests_provider('91800000-0000-0000-0000-000000000003', 'venue', 'e11h', false);
  v_rp uuid; v_rq uuid; v_rh uuid; v_id uuid;
begin
  select id into v_rp from resources where provider_id = v_p;
  select id into v_rq from resources where provider_id = v_q;
  select id into v_rh from resources where provider_id = v_h;
  perform set_config('tests.e11_p', v_p::text, false);
  perform set_config('tests.e11_q', v_q::text, false);
  perform set_config('tests.e11_h', v_h::text, false);
  perform set_config('tests.e11_rp', v_rp::text, false);
  perform set_config('tests.e11_rq', v_rq::text, false);
  perform set_config('tests.e11_rh', v_rh::text, false);

  insert into bookings (provider_id, client_id, resource_id, status, starts_at, ends_at)
  values (v_p, '91800000-0000-0000-0000-000000000010', v_rp, 'completed', now() - interval '20 days', now() - interval '20 days' + interval '6 hours')
  returning id into v_id;
  perform set_config('tests.e11_done', v_id::text, false);
  insert into bookings (provider_id, client_id, resource_id, status, starts_at, ends_at)
  values (v_p, '91800000-0000-0000-0000-000000000010', v_rp, 'confirmed', now() + interval '40 days', now() + interval '40 days 6 hours')
  returning id into v_id;
  perform set_config('tests.e11_conf', v_id::text, false);
  insert into bookings (provider_id, client_id, resource_id, status, starts_at, ends_at)
  values (v_p, '91800000-0000-0000-0000-000000000010', v_rp, 'awaiting_payment', now() + interval '50 days', now() + interval '50 days 6 hours')
  returning id into v_id;
  perform set_config('tests.e11_await', v_id::text, false);
  -- A block on the hidden venue, for resource_is_free.
  insert into bookings (provider_id, resource_id, status, starts_at, ends_at)
  values (v_h, v_rh, 'blocked', '2027-04-10 00:00+01', '2027-04-10 23:59+01');
end $$;

-- ---- 1. a listing is born unverified and unpublished -----------------------
set local role authenticated;
select tests_login_as('91800000-0000-0000-0000-000000000012');
select pg_temp.refused(format(
  $s$insert into providers (owner_id, supplier_type, slug, name, category_id, location_id, verification_status, verified_at, is_published)
     select auth.uid(), 'venue', 'e11-self-verified', 'Auto verificado', category_id, location_id, 'verified', now(), true
       from providers where id = %L$s$, current_setting('tests.e11_p')),
  '42501', 'a new account cannot register a business that is already verified and published',
  'providers_new_listing_unverified');
select pg_temp.refused(format(
  $s$insert into providers (owner_id, supplier_type, slug, name, category_id, location_id, verified_by)
     select auth.uid(), 'venue', 'e11-verified-by', 'Verificado por', category_id, location_id, auth.uid()
       from providers where id = %L$s$, current_setting('tests.e11_p')),
  '42501', 'nor one that names who verified it', 'providers_new_listing_unverified');
do $$
begin
  insert into providers (owner_id, supplier_type, slug, name, category_id, location_id)
  select auth.uid(), 'venue', 'e11-plain', 'Mallory Eventos', category_id, location_id
    from providers where id = current_setting('tests.e11_p')::uuid;
  raise notice 'PASS: a new account still registers an ordinary, unverified business';
end $$;
select pg_temp.refused($s$update providers set verified_by = auth.uid(), verified_at = now() where slug = 'e11-plain'$s$,
  '42501', 'an owner cannot write who verified its business, or when', 'providers_verification_record');
select pg_temp.refused($s$update providers set verification_status = 'verified' where slug = 'e11-plain'$s$,
  '42501', 'nor verify it (0011, still)');
reset role;

-- ---- 2. a manual block names no client --------------------------------------
set local role authenticated;
select tests_login_as('91800000-0000-0000-0000-000000000001');
select pg_temp.refused(format(
  $s$insert into bookings (provider_id, resource_id, client_id, status, starts_at, ends_at, notes)
     values (%L, %L, '91800000-0000-0000-0000-000000000011', 'blocked', '2027-03-01 00:00+01', '2027-03-01 23:59+01',
             'Pague o sinal para o IBAN AO06 XXXX')$s$, current_setting('tests.e11_p'), current_setting('tests.e11_rp')),
  '42501', 'a parceiro cannot block a date in another person''s name');
do $$
begin
  insert into bookings (provider_id, resource_id, status, starts_at, ends_at)
  values (current_setting('tests.e11_p')::uuid, current_setting('tests.e11_rp')::uuid, 'blocked',
          '2027-03-01 00:00+01', '2027-03-01 23:59+01');
  raise notice 'PASS: a parceiro still blocks its own date, with no client';
end $$;
reset role;
-- Not even an administrator or the server (the CHECK).
select pg_temp.refused(format(
  $s$insert into bookings (provider_id, resource_id, client_id, status, starts_at, ends_at)
     values (%L, %L, '91800000-0000-0000-0000-000000000011', 'blocked', '2027-03-02 00:00+01', '2027-03-02 23:59+01')$s$,
  current_setting('tests.e11_p'), current_setting('tests.e11_rp')),
  '23514', 'no block names a client, whoever writes it', 'bookings_block_has_no_client');

-- ---- 3. reviews --------------------------------------------------------------
set local role authenticated;
select tests_login_as('91800000-0000-0000-0000-000000000010');
select pg_temp.refused(format(
  $s$insert into reviews (provider_id, author_id, booking_id, rating_overall, comment)
     values (%L, auth.uid(), %L, 1, 'Péssimo')$s$, current_setting('tests.e11_q'), current_setting('tests.e11_done')),
  '42501', 'a client cannot review another business on its own completed booking');
select pg_temp.refused(format(
  $s$insert into reviews (provider_id, author_id, booking_id, rating_overall)
     values (%L, auth.uid(), %L, 1)$s$, current_setting('tests.e11_p'), current_setting('tests.e11_conf')),
  '42501', 'nor review on a booking that has not completed');
select pg_temp.refused(format(
  $s$insert into reviews (provider_id, author_id, booking_id, rating_overall, provider_reply, provider_replied_at)
     values (%L, auth.uid(), %L, 1, 'Sim, admitimos que somos burlões.', now())$s$,
  current_setting('tests.e11_p'), current_setting('tests.e11_done')),
  '42501', 'nor write the business''s reply into its own review');
do $$
begin
  insert into reviews (provider_id, author_id, booking_id, rating_overall, comment)
  values (current_setting('tests.e11_p')::uuid, auth.uid(), current_setting('tests.e11_done')::uuid, 5, 'Excelente.');
  raise notice 'PASS: a client still reviews the business of its own completed booking';
end $$;
reset role;

-- ---- 4. an offer is born submitted -------------------------------------------
set local role authenticated;
select tests_login_as('91800000-0000-0000-0000-000000000011');
do $$
declare v_id uuid;
begin
  insert into quote_requests (client_id, category_id, location_id, description)
  select auth.uid(), category_id, location_id, 'Preciso de um salão para 80 pessoas.'
    from providers where id = current_setting('tests.e11_p')::uuid
  returning id into v_id;
  perform set_config('tests.e11_qr', v_id::text, false);
end $$;
select tests_login_as('91800000-0000-0000-0000-000000000001');
select pg_temp.refused(format(
  $s$insert into quote_offers (quote_request_id, provider_id, price_minor, message, status)
     values (%L, %L, 100, 'pre-aceite', 'accepted')$s$, current_setting('tests.e11_qr'), current_setting('tests.e11_p')),
  '42501', 'a parceiro cannot make an offer that is already accepted');
do $$
begin
  insert into quote_offers (quote_request_id, provider_id, price_minor, message)
  values (current_setting('tests.e11_qr')::uuid, current_setting('tests.e11_p')::uuid, 4500000, 'Temos a data.');
  raise notice 'PASS: a parceiro still makes an ordinary offer';
end $$;
reset role;

-- ---- 5. legal acceptances -------------------------------------------------------
-- The cancellation policy in force (0041's provisional version), the one
-- a booking accepts.
set local role authenticated;
select tests_login_as('91800000-0000-0000-0000-000000000011');
select pg_temp.refused(format(
  $s$insert into legal_acceptances (profile_id, document_id, context, booking_id)
     select auth.uid(), id, 'booking', %L from legal_current where kind = 'cancellation'$s$, current_setting('tests.e11_done')),
  '42501', 'a person cannot attach an acceptance to someone else''s booking');
insert into legal_acceptances (profile_id, document_id, context, accepted_at)
select auth.uid(), id, 'booking', '2020-01-01' from legal_current where kind = 'cancellation';
reset role;
do $$
begin
  if exists (select 1 from legal_acceptances
              where profile_id = '91800000-0000-0000-0000-000000000011' and accepted_at < now() - interval '1 minute') then
    raise exception 'FAIL: an acceptance kept the time the person sent';
  end if;
  raise notice 'PASS: an acceptance carries the database''s time, not the one the person sent';
end $$;

-- ---- 6. help requests ---------------------------------------------------------------
delete from notification_outbox where kind = 'support_request_new';
set local role anon;
select tests_logout();
select pg_temp.refused($s$insert into support_requests (email, topic, message) values ('x@example.com', 'outro', 'spam spam spam spam spam')$s$,
  '42501', 'a visitor cannot write a help request straight to the table');
reset role;
set local role authenticated;
select tests_login_as('91800000-0000-0000-0000-000000000010');
select pg_temp.refused($s$insert into support_requests (profile_id, email, topic, message) values (auth.uid(), 'ana@e11.ao', 'outro', 'spam spam spam spam spam')$s$,
  '42501', 'nor can an account');
reset role;
do $$
begin
  if exists (select 1 from notification_outbox where kind = 'support_request_new') then
    raise exception 'FAIL: a refused help request mailed the administrators';
  end if;
  insert into support_requests (email, topic, message) values ('pessoa@e11.ao', 'outro', 'Preciso de ajuda com a conta.');
  if not exists (select 1 from notification_outbox where kind = 'support_request_new') then
    raise exception 'FAIL: the server''s help request did not reach the administrators';
  end if;
  raise notice 'PASS: the server still files a help request, and the administrators hear of it';
end $$;

-- ---- 7. quote requests: 10 an hour per account ------------------------------------
delete from rate_limit_hits where bucket like 'quote:%';
set local role authenticated;
select tests_login_as('91800000-0000-0000-0000-000000000012');
do $$
declare i int;
begin
  for i in 1..10 loop
    insert into quote_requests (client_id, category_id, location_id, description)
    select auth.uid(), category_id, location_id, 'Pedido número ' || i || ' de orçamento.'
      from providers where id = current_setting('tests.e11_p')::uuid;
  end loop;
  raise notice 'PASS: an account posts 10 quote requests in an hour';
end $$;
select pg_temp.refused(format(
  $s$insert into quote_requests (client_id, category_id, location_id, description)
     select auth.uid(), category_id, location_id, 'O décimo primeiro, em excesso.' from providers where id = %L$s$,
  current_setting('tests.e11_p')),
  '23514', 'and not an eleventh', 'quote_requests_rate_limited');
reset role;
do $$
begin
  if exists (select 1 from notification_outbox where context ->> 'description' like '%décimo primeiro%') then
    raise exception 'FAIL: a refused quote request mailed parceiros';
  end if;
  raise notice 'PASS: the refused request mailed nobody';
end $$;

-- ---- 8. newsletter ---------------------------------------------------------------------
set local role anon;
select tests_logout();
select pg_temp.refused($s$insert into newsletter_subscribers (email, status, source, confirm_token)
                         values ('vitima@e11.ao', 'pending', 'footer', repeat('ab', 24))$s$,
  '42501', 'a visitor cannot choose a subscriber''s confirmation token');
select pg_temp.refused($s$insert into newsletter_subscribers (email, status, source, unsubscribe_token)
                         values ('vitima@e11.ao', 'pending', 'footer', repeat('cd', 24))$s$,
  '42501', 'nor its unsubscribe token');
select pg_temp.refused($s$insert into newsletter_subscribers (email, status, source, profile_id)
                         values ('vitima@e11.ao', 'pending', 'footer', '91800000-0000-0000-0000-000000000010')$s$,
  '42501', 'nor attach it to someone''s account');
insert into newsletter_subscribers (email, status, source) values ('visitante@e11.ao', 'pending', 'footer');
do $$ begin raise notice 'PASS: a visitor still joins the list with the form''s fields'; end $$;
reset role;

-- ---- 9. events ----------------------------------------------------------------------------
set local role anon;
select tests_logout();
select pg_temp.refused(format($s$insert into events (name, provider_id) select 'phone_revealed', %L from generate_series(1, 1000)$s$,
  current_setting('tests.e11_p')), '42501', 'a visitor cannot add contact reveals straight to the table');
reset role;
set local role authenticated;
select tests_login_as('91800000-0000-0000-0000-000000000010');
select pg_temp.refused(format($s$insert into events (name, provider_id, profile_id) values ('phone_revealed', %L, auth.uid())$s$,
  current_setting('tests.e11_p')), '42501', 'nor can an account add any event but its booking request');
select pg_temp.refused($s$insert into events (name, profile_id) values ('booking_requested', '91800000-0000-0000-0000-000000000011')$s$,
  '42501', 'nor one in someone else''s name');
-- The denominator of the same ratio: a booking request counts only for
-- the account's own booking, at the business the event names, once.
select pg_temp.refused(format($s$insert into events (name, profile_id, provider_id, props)
                                  select 'booking_requested', auth.uid(), %L, '{"party_size": 999}' from generate_series(1, 500)$s$,
  current_setting('tests.e11_q')), '42501', 'nor a booking request that names no booking');
select pg_temp.refused(format($s$insert into events (name, profile_id, provider_id, props)
                                  values ('booking_requested', auth.uid(), %L, jsonb_build_object('booking_id', gen_random_uuid()))$s$,
  current_setting('tests.e11_p')), '42501', 'nor one naming a booking that is not the account''s');
select pg_temp.refused(format($s$insert into events (name, profile_id, provider_id, props)
                                  values ('booking_requested', auth.uid(), %L, jsonb_build_object('booking_id', %L))$s$,
  current_setting('tests.e11_q'), current_setting('tests.e11_await')), '42501', 'nor one at a business other than the booking''s');
select pg_temp.refused(format($s$insert into events (name, profile_id, provider_id, props, created_at)
                                  values ('booking_requested', auth.uid(), %L, jsonb_build_object('booking_id', %L), now() - interval '40 days')$s$,
  current_setting('tests.e11_p'), current_setting('tests.e11_await')), '42501', 'nor one dated by the account');
insert into events (name, profile_id, provider_id, props)
values ('booking_requested', auth.uid(), current_setting('tests.e11_p')::uuid,
        jsonb_build_object('booking_id', current_setting('tests.e11_await')));
do $$ begin raise notice 'PASS: an account still records the booking request of its own booking'; end $$;
select pg_temp.refused(format($s$insert into events (name, profile_id, provider_id, props)
                                  values ('booking_requested', auth.uid(), %L, jsonb_build_object('booking_id', %L))$s$,
  current_setting('tests.e11_p'), current_setting('tests.e11_await')), '23505', 'and only once per booking', 'events_one_booking_request');
reset role;

-- ---- 10. object keys ------------------------------------------------------------------------
set local role authenticated;
select tests_login_as('91800000-0000-0000-0000-000000000010');
select pg_temp.refused(format(
  $s$insert into payment_documents (booking_id, uploaded_by, external_id) values (%L, auth.uid(), %L)$s$,
  current_setting('tests.e11_await'), current_setting('tests.e11_q') || '/demo-identity.pdf'),
  '23514', 'a payment proof cannot point at another business''s identity papers', 'payment_documents_key_in_booking_prefix');
do $$
begin
  insert into payment_documents (booking_id, uploaded_by, external_id)
  values (current_setting('tests.e11_await')::uuid, auth.uid(), current_setting('tests.e11_await') || '/' || gen_random_uuid());
  raise notice 'PASS: a payment proof under its booking''s prefix is still taken';
end $$;
select tests_login_as('91800000-0000-0000-0000-000000000001');
select pg_temp.refused(format(
  $s$insert into provider_documents (provider_id, kind, external_id) values (%L, 'identity', %L)$s$,
  current_setting('tests.e11_p'), current_setting('tests.e11_q') || '/demo-identity.pdf'),
  '23514', 'a verification paper cannot point at another business''s object', 'provider_documents_key_in_provider_prefix');
reset role;

-- ---- 11. a suspended account writes nothing ----------------------------------------------------
update profiles set status = 'suspended', suspension_reason = 'Teste e11'
 where id in ('91800000-0000-0000-0000-000000000011', '91800000-0000-0000-0000-000000000002');
set local role authenticated;
select tests_login_as('91800000-0000-0000-0000-000000000011');
select pg_temp.refused(format(
  $s$insert into quote_requests (client_id, category_id, location_id, description)
     select auth.uid(), category_id, location_id, 'Ainda escrevo, suspenso.' from providers where id = %L$s$,
  current_setting('tests.e11_p')), '42501', 'a suspended client cannot post a quote request');
select pg_temp.refused(format(
  $s$insert into bookings (provider_id, client_id, resource_id, status, starts_at, ends_at)
     values (%L, auth.uid(), %L, 'requested', now() + interval '60 days', now() + interval '60 days 6 hours')$s$,
  current_setting('tests.e11_p'), current_setting('tests.e11_rp')), '42501', 'nor request a booking');
do $$
begin
  if not exists (select 1 from quote_requests where client_id = auth.uid()) then
    raise exception 'FAIL: a suspended client no longer reads its own requests';
  end if;
  raise notice 'PASS: and still reads its own';
end $$;
select tests_login_as('91800000-0000-0000-0000-000000000002');
do $$
declare v_n int;
begin
  update providers set description = 'Ainda edito.' where id = current_setting('tests.e11_q')::uuid;
  get diagnostics v_n = row_count;
  if v_n <> 0 then raise exception 'FAIL: a suspended parceiro edited its listing'; end if;
  raise notice 'PASS: a suspended parceiro cannot edit its listing';
end $$;
reset role;
update profiles set status = 'active', suspension_reason = null
 where id in ('91800000-0000-0000-0000-000000000011', '91800000-0000-0000-0000-000000000002');

-- ---- 12. administrators on an aal2 session, when the owner turns it on ------------------------
do $$
begin
  if has_column_privilege('authenticated', 'platform_settings', 'admin_requires_aal2', 'UPDATE')
     or has_column_privilege('anon', 'platform_settings', 'admin_requires_aal2', 'UPDATE') then
    raise exception 'FAIL: a session role can change admin_requires_aal2';
  end if;
  if (select admin_requires_aal2 from platform_settings) then
    raise exception 'FAIL: admin_requires_aal2 is on by default (it would lock administrators out)';
  end if;
  raise notice 'PASS: admin_requires_aal2 is off by default and only the owner''s SQL changes it';
end $$;
set local role authenticated;
select tests_login_as_aal('91800000-0000-0000-0000-000000000099', 'aal1');
do $$ begin
  if not is_admin() then raise exception 'FAIL: with the flag off an aal1 administrator lost its rights'; end if;
end $$;
reset role;
update platform_settings set admin_requires_aal2 = true;
set local role authenticated;
select tests_login_as_aal('91800000-0000-0000-0000-000000000099', 'aal1');
do $$
declare v_n int;
begin
  if is_admin() then raise exception 'FAIL: with the flag on an aal1 session is still an administrator'; end if;
  update providers set verification_status = 'suspended' where id = current_setting('tests.e11_p')::uuid;
  get diagnostics v_n = row_count;
  if v_n <> 0 then raise exception 'FAIL: an aal1 administrator suspended a parceiro with the flag on'; end if;
  raise notice 'PASS: with the flag on, an aal1 administrator is an ordinary account';
end $$;
select tests_login_as_aal('91800000-0000-0000-0000-000000000099', 'aal2');
do $$ begin
  if not is_admin() then raise exception 'FAIL: an aal2 administrator is refused'; end if;
  raise notice 'PASS: and an aal2 administrator keeps its rights';
end $$;
reset role;
update platform_settings set admin_requires_aal2 = false;

-- ---- 13. definer functions answer only what the caller may know -----------------------------------
set local role anon;
select tests_logout();
do $$
begin
  if resource_is_free(current_setting('tests.e11_rh')::uuid, '2027-04-10 00:00+01', '2027-04-10 23:59+01') is not null
     or resource_is_free(current_setting('tests.e11_rh')::uuid, '2027-04-11 00:00+01', '2027-04-11 23:59+01') is not null then
    raise exception 'FAIL: a visitor reads the calendar of an unpublished space';
  end if;
  if resource_is_free(current_setting('tests.e11_rp')::uuid, '2027-04-10 00:00+01', '2027-04-10 23:59+01') is not true then
    raise exception 'FAIL: a visitor no longer reads a public space''s free date';
  end if;
  if review_display_name('91800000-0000-0000-0000-000000000099') <> 'Cliente NGUEZA'
     or review_display_name('91800000-0000-0000-0000-000000000003') <> 'Cliente NGUEZA' then
    raise exception 'FAIL: review_display_name names someone who wrote no published review';
  end if;
  if review_display_name('91800000-0000-0000-0000-000000000010') = 'Cliente NGUEZA' then
    raise exception 'FAIL: review_display_name no longer names a published review''s author';
  end if;
  raise notice 'PASS: a visitor reads public spaces'' calendars and reviewers'' names, nothing more';
end $$;
reset role;
do $$ begin
  if has_function_privilege('anon', 'quote_request_open_and_matches(uuid, uuid)', 'execute') then
    raise exception 'FAIL: a visitor can ask whether a client''s quote request is open';
  end if;
end $$;
set local role authenticated;
select tests_login_as('91800000-0000-0000-0000-000000000012');
select pg_temp.refused(format($s$select * from booking_fulfilment(%L, null)$s$, current_setting('tests.e11_h')),
  '23503', 'an account cannot read an unpublished business''s fulfilment model');
do $$
begin
  if resource_is_free(current_setting('tests.e11_rh')::uuid, '2027-04-10 00:00+01', '2027-04-10 23:59+01') is not null then
    raise exception 'FAIL: an unrelated account reads an unpublished space''s calendar';
  end if;
  if quote_request_open_and_matches(current_setting('tests.e11_qr')::uuid, current_setting('tests.e11_p')::uuid) then
    raise exception 'FAIL: an unrelated account learns that a request is open and matches a business';
  end if;
  raise notice 'PASS: an unrelated account learns neither';
end $$;
select tests_login_as('91800000-0000-0000-0000-000000000003');
do $$
begin
  if resource_is_free(current_setting('tests.e11_rh')::uuid, '2027-04-10 00:00+01', '2027-04-10 23:59+01') is not false then
    raise exception 'FAIL: the owner of an unpublished space no longer reads its own calendar';
  end if;
  perform * from booking_fulfilment(current_setting('tests.e11_h')::uuid, null);
  raise notice 'PASS: the owner still reads its own unpublished space and model';
end $$;
select tests_login_as('91800000-0000-0000-0000-000000000001');
do $$ begin
  if not quote_request_open_and_matches(current_setting('tests.e11_qr')::uuid, current_setting('tests.e11_p')::uuid) then
    raise exception 'FAIL: the matching parceiro no longer sees that the request is open';
  end if;
  raise notice 'PASS: the matching parceiro still does';
end $$;
reset role;

-- ---- 14. function grants ---------------------------------------------------------------------------
do $$
begin
  if has_function_privilege('anon', 'expire_stale_bookings()', 'execute')
     or has_function_privilege('authenticated', 'expire_stale_bookings()', 'execute')
     or has_function_privilege('anon', 'admin_provider_health()', 'execute') then
    raise exception 'FAIL: a scheduled or admin job is callable by a visitor or an account';
  end if;
  if not has_function_privilege('authenticated', 'admin_provider_health()', 'execute') then
    raise exception 'FAIL: the analytics page (an administrator, authenticated) can no longer call admin_provider_health()';
  end if;
  raise notice 'PASS: scheduled and admin jobs are not callable by visitors';
end $$;

-- ---- 15. pg_temp last ---------------------------------------------------------------------------------
do $$
declare v_bad text;
begin
  select string_agg(p.oid::regprocedure::text, ', ') into v_bad
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.prosecdef
     and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c ~ '^search_path=.*pg_temp');
  if v_bad is not null then
    raise exception 'FAIL: SECURITY DEFINER functions without pg_temp last in search_path: %', v_bad;
  end if;
  raise notice 'PASS: every SECURITY DEFINER function searches pg_temp last';
end $$;
set local role authenticated;
select tests_login_as('91800000-0000-0000-0000-000000000012');
create temp table profiles (id uuid, role text, status text);
insert into pg_temp.profiles values (auth.uid(), 'admin', 'active');
do $$ begin
  if is_admin() then raise exception 'FAIL: a temp table named profiles made an account an administrator'; end if;
  raise notice 'PASS: a temp table cannot make an account an administrator';
end $$;
reset role;

rollback;
