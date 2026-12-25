-- =====================================================================
-- Operational notices and jobs (0067, slice 35b), per role.
--
--   * grants: platform_settings is closed to visitors; a signed-in
--     account may read it and change its one value only under RLS
--     (administrators); nobody adds or removes the row; the purge and
--     the trigger functions are not callable by session roles;
--   * the setting: a client reads nothing and changes nothing; an
--     administrator reads and changes it, within its bounds, and the
--     change is in the audit trail under their name;
--   * suspension: only an administrator gives a reason; suspending sends
--     exactly one email (a second identical update sends none), carrying
--     the reason and nothing internal; the emailed reason cannot be
--     rewritten while suspended; reinstating sends one, and clears the
--     reason; erasure sends nothing, and an erased account is never
--     reactivated or suspended from a session;
--   * the newsletter purge deletes rows unsubscribed more than 30 days
--     ago (and their consent trail), leaves everything else, and is
--     safe twice and on an empty table;
--   * a client's dispute opens exactly one help request, linked to the
--     statement, with the deadline from the setting; 'received' opens
--     none; the client reads it, the supplier does not; nobody files or
--     re-points a request at a dispute; the team's email carries the
--     deadline; the 'daily' job has a heartbeat.
--
-- Seedless, as the real roles, one transaction rolled back (now() is
-- fixed throughout).
-- =====================================================================
\set ON_ERROR_STOP on
begin;

select tests_user('91670000-0000-0000-0000-000000000001', 'cliente@g67.ao', 'client');
select tests_user('91670000-0000-0000-0000-000000000002', 'outro@g67.ao',   'client');
select tests_user('91670000-0000-0000-0000-000000000004', 'dona@g67.ao',    'provider');
select tests_user('91670000-0000-0000-0000-000000000009', 'admin@g67.ao',   'admin');
update profiles set full_name = 'Cliente G67' where id = '91670000-0000-0000-0000-000000000001';

do $$
declare
  v_pub uuid := tests_provider('91670000-0000-0000-0000-000000000004', 'venue', 'g67');
  v_booking uuid; v_booking2 uuid; v_att bigint; v_att2 bigint; v_att3 bigint;
begin
  insert into bookings (provider_id, client_id, resource_id, status, starts_at, ends_at, cancellation_reason)
  select v_pub, '91670000-0000-0000-0000-000000000001', r.id, 'cancelled_provider',
         now() + interval '20 days', now() + interval '21 days', 'Avaria no gerador.'
    from resources r where r.provider_id = v_pub
  returning id into v_booking;
  insert into bookings (provider_id, client_id, resource_id, status, starts_at, ends_at, cancellation_reason)
  select v_pub, '91670000-0000-0000-0000-000000000001', r.id, 'cancelled_provider',
         now() + interval '30 days', now() + interval '31 days', 'Obras no salão.'
    from resources r where r.provider_id = v_pub
  returning id into v_booking2;

  insert into refund_attestations (booking_id, amount_minor, method, reference, sent_by)
  values (v_booking, 4500000, 'transferencia', 'TRF-1', '91670000-0000-0000-0000-000000000004')
  returning id into v_att;
  insert into refund_attestations (booking_id, amount_minor, method, sent_by)
  values (v_booking, 100000, 'numerario', '91670000-0000-0000-0000-000000000004')
  returning id into v_att2;
  insert into refund_attestations (booking_id, amount_minor, method, sent_by)
  values (v_booking2, 200000, 'multicaixa_express', '91670000-0000-0000-0000-000000000004')
  returning id into v_att3;

  perform set_config('tests.g67_booking', v_booking::text, false);
  perform set_config('tests.g67_att', v_att::text, false);
  perform set_config('tests.g67_att2', v_att2::text, false);
  perform set_config('tests.g67_att3', v_att3::text, false);
end $$;

-- ---- 1. grants --------------------------------------------------------------
do $$
declare v_bad text;
begin
  if not (select relrowsecurity from pg_class where oid = 'public.platform_settings'::regclass) then
    raise exception 'FAIL: platform_settings has no row-level security';
  end if;
  select string_agg(p, ', ') into v_bad
    from unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE']) p
   where has_table_privilege('anon', 'platform_settings', p)
      or case when p = 'DELETE' then false
              else has_any_column_privilege('anon', 'platform_settings', p) end;
  if v_bad is not null then
    raise exception 'FAIL: a visitor holds % on platform_settings', v_bad;
  end if;
  if has_table_privilege('authenticated', 'platform_settings', 'INSERT')
     or has_any_column_privilege('authenticated', 'platform_settings', 'INSERT')
     or has_table_privilege('authenticated', 'platform_settings', 'DELETE')
     or has_table_privilege('authenticated', 'platform_settings', 'UPDATE') then
    raise exception 'FAIL: a signed-in account may add, remove or rewrite the settings row';
  end if;
  if not has_column_privilege('authenticated', 'platform_settings', 'dispute_response_hours', 'UPDATE')
     or has_column_privilege('authenticated', 'platform_settings', 'singleton', 'UPDATE')
     or has_column_privilege('authenticated', 'platform_settings', 'id', 'UPDATE') then
    raise exception 'FAIL: authenticated should update dispute_response_hours and nothing else';
  end if;
  if (select count(*) from pg_policies where schemaname = 'public' and tablename = 'platform_settings'
                                         and cmd in ('INSERT', 'DELETE', 'ALL')) <> 0 then
    raise exception 'FAIL: platform_settings has an insert or delete policy';
  end if;

  select string_agg(r || ':' || f, ', ') into v_bad
    from unnest(array['anon', 'authenticated']) r
   cross join unnest(array['purge_unsubscribed_newsletter()', 'enqueue_account_notification()',
                           'open_dispute_help_request()', 'dispute_help_message(bigint, text)',
                           'profiles_suspension_reason()', 'support_requests_guard_dispute()']) f
   where has_function_privilege(r, f, 'execute');
  if v_bad is not null then
    raise exception 'FAIL: session roles can call 0067 functions: %', v_bad;
  end if;
  if not has_function_privilege('service_role', 'purge_unsubscribed_newsletter()', 'execute') then
    raise exception 'FAIL: the daily job cannot call the purge';
  end if;
  raise notice 'PASS: platform_settings is admin-only under RLS, one column updatable; 0067 functions closed to session roles';
end $$;

-- ---- 2. the setting -----------------------------------------------------------
set local role anon;
select tests_logout();
do $$
begin
  begin
    perform 1 from platform_settings;
    raise exception 'FAIL: a visitor read platform_settings';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS: a visitor cannot read the settings';
end $$;
reset role;

set local role authenticated;
select tests_login_as('91670000-0000-0000-0000-000000000001');
do $$
declare v_n integer;
begin
  if exists (select 1 from platform_settings) then
    raise exception 'FAIL: a client reads platform_settings';
  end if;
  update platform_settings set dispute_response_hours = 1;
  get diagnostics v_n = row_count;
  if v_n <> 0 then raise exception 'FAIL: a client changed the dispute deadline'; end if;
  begin
    insert into platform_settings (dispute_response_hours) values (1);
    raise exception 'FAIL: a client added a settings row';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS: a client neither reads nor changes the settings';
end $$;
reset role;

set local role authenticated;
select tests_login_as('91670000-0000-0000-0000-000000000009');
do $$
declare v_n integer;
begin
  if (select dispute_response_hours from platform_settings) <> 48 then
    raise exception 'FAIL: the default deadline is not 48 hours';
  end if;
  begin
    update platform_settings set dispute_response_hours = 0;
    raise exception 'FAIL: a zero-hour deadline was accepted';
  exception when check_violation then null;
  end;
  begin
    update platform_settings set dispute_response_hours = 721;
    raise exception 'FAIL: a deadline over 30 days was accepted';
  exception when check_violation then null;
  end;
  begin
    update platform_settings set singleton = true;
    raise exception 'FAIL: an administrator updated a column outside the grant';
  exception when insufficient_privilege then null;
  end;
  begin
    delete from platform_settings;
    raise exception 'FAIL: an administrator deleted the settings row';
  exception when insufficient_privilege then null;
  end;
  update platform_settings set dispute_response_hours = 72;
  get diagnostics v_n = row_count;
  if v_n <> 1 then raise exception 'FAIL: an administrator could not change the deadline'; end if;
  raise notice 'PASS: an administrator reads and changes the deadline, within 1..720 hours';
end $$;
reset role;

do $$
begin
  if not exists (select 1 from audit_log
                  where target_type = 'setting' and actor_id = '91670000-0000-0000-0000-000000000009'
                    and before ->> 'dispute_response_hours' = '48' and after ->> 'dispute_response_hours' = '72') then
    raise exception 'FAIL: the deadline change is not in the audit trail under the administrator';
  end if;
  update platform_settings set dispute_response_hours = 48;
  raise notice 'PASS: the change is audited under the administrator''s name';
end $$;

-- ---- 3. suspension -------------------------------------------------------------
set local role authenticated;
select tests_login_as('91670000-0000-0000-0000-000000000002');
do $$
begin
  begin
    update profiles set suspension_reason = 'Escrevi eu.' where id = auth.uid();
    raise exception 'FAIL: a user gave themselves a suspension reason';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS: only an administrator gives a suspension reason';
end $$;
reset role;

-- An internal note about the person, which must never reach the email.
insert into admin_notes (author_id, target_type, target_id, body)
values ('91670000-0000-0000-0000-000000000009', 'profile', '91670000-0000-0000-0000-000000000001',
        'NOTA INTERNA: confirmar com o banco antes de reactivar.');

set local role authenticated;
select tests_login_as('91670000-0000-0000-0000-000000000009');
update profiles set status = 'suspended', suspension_reason = 'Pagamentos pedidos fora da plataforma.'
 where id = '91670000-0000-0000-0000-000000000001' and status is distinct from 'suspended';
-- The same form again: the app's update matches nothing; a raw replay of it
-- changes no status, so it writes no audit row and sends nothing.
update profiles set status = 'suspended', suspension_reason = 'Pagamentos pedidos fora da plataforma.'
 where id = '91670000-0000-0000-0000-000000000001' and status is distinct from 'suspended';
update profiles set status = 'suspended', suspension_reason = 'Pagamentos pedidos fora da plataforma.'
 where id = '91670000-0000-0000-0000-000000000001';
-- A rewritten reason while still suspended is refused: it would send no
-- email, yet the console would show it as the reason sent.
do $$
begin
  begin
    update profiles set suspension_reason = 'Pagamentos pedidos fora da NGUEZA.'
     where id = '91670000-0000-0000-0000-000000000001';
    raise exception 'FAIL: an administrator rewrote an emailed suspension reason';
  exception when check_violation then
    if sqlerrm not like '%fixed once emailed%' then raise; end if;
  end;
  if (select suspension_reason from profiles where id = '91670000-0000-0000-0000-000000000001')
     <> 'Pagamentos pedidos fora da plataforma.' then
    raise exception 'FAIL: the reason on the account is not the one emailed';
  end if;
  raise notice 'PASS: the reason emailed stays the reason shown until the suspension ends';
end $$;
reset role;

do $$
declare v_ctx jsonb; v_n integer;
begin
  select count(*) into v_n from notification_outbox
   where kind = 'account_suspended' and recipient_id = '91670000-0000-0000-0000-000000000001';
  if v_n <> 1 then raise exception 'FAIL: % suspension emails, expected exactly one', v_n; end if;
  select context into v_ctx from notification_outbox
   where kind = 'account_suspended' and recipient_id = '91670000-0000-0000-0000-000000000001';
  if v_ctx ->> 'reason' <> 'Pagamentos pedidos fora da plataforma.' then
    raise exception 'FAIL: the email does not carry the reason: %', v_ctx;
  end if;
  if (select array_agg(k order by k) from jsonb_object_keys(v_ctx) k) <> array['full_name', 'profile_id', 'reason'] then
    raise exception 'FAIL: the suspension email''s context holds more than name and reason: %', v_ctx;
  end if;
  if v_ctx::text ilike '%NOTA INTERNA%' or v_ctx::text ilike '%admin@g67%' then
    raise exception 'FAIL: the suspension email carries an internal note or the administrator';
  end if;
  if (select to_email::text from notification_outbox where kind = 'account_suspended'
         and recipient_id = '91670000-0000-0000-0000-000000000001') <> 'cliente@g67.ao' then
    raise exception 'FAIL: the suspension email is not addressed to the person';
  end if;
  raise notice 'PASS: one suspension email, with the reason, nothing internal; replays send none';
end $$;

set local role authenticated;
select tests_login_as('91670000-0000-0000-0000-000000000001');
do $$
begin
  if (select suspension_reason from profiles where id = auth.uid()) is null then
    raise exception 'FAIL: the person cannot read their own suspension reason';
  end if;
  raise notice 'PASS: the person reads their own reason';
end $$;
reset role;

set local role authenticated;
select tests_login_as('91670000-0000-0000-0000-000000000009');
update profiles set status = 'active', suspension_reason = null
 where id = '91670000-0000-0000-0000-000000000001' and status is distinct from 'active';
-- Reinstating without clearing the reason still clears it.
update profiles set status = 'suspended', suspension_reason = 'Segunda suspensão.'
 where id = '91670000-0000-0000-0000-000000000002';
update profiles set status = 'active' where id = '91670000-0000-0000-0000-000000000002';
reset role;

do $$
declare v_n integer;
begin
  select count(*) into v_n from notification_outbox
   where kind = 'account_reinstated' and recipient_id = '91670000-0000-0000-0000-000000000001';
  if v_n <> 1 then raise exception 'FAIL: % reinstatement emails, expected one', v_n; end if;
  if (select context ? 'reason' and context ->> 'reason' is not null from notification_outbox
       where kind = 'account_reinstated' and recipient_id = '91670000-0000-0000-0000-000000000001') then
    raise exception 'FAIL: the reinstatement email carries the old reason';
  end if;
  if exists (select 1 from profiles where id in ('91670000-0000-0000-0000-000000000001',
                                                  '91670000-0000-0000-0000-000000000002')
                                       and suspension_reason is not null) then
    raise exception 'FAIL: a reinstated account kept its suspension reason';
  end if;
  if (select count(*) from notification_outbox where recipient_id = '91670000-0000-0000-0000-000000000002'
                                                and kind in ('account_suspended', 'account_reinstated')) <> 2 then
    raise exception 'FAIL: the second account did not get one email each way';
  end if;
  raise notice 'PASS: reinstating sends one email and clears the reason';
end $$;

-- A suspension reason belongs to a suspension, whoever writes it.
do $$
begin
  update profiles set suspension_reason = 'Sem suspensão.' where id = '91670000-0000-0000-0000-000000000004';
  if (select suspension_reason from profiles where id = '91670000-0000-0000-0000-000000000004') is not null then
    raise exception 'FAIL: an active account holds a suspension reason';
  end if;
  begin
    update profiles set status = 'suspended', suspension_reason = 'x'
     where id = '91670000-0000-0000-0000-000000000004';
    raise exception 'FAIL: a two-character reason was accepted';
  exception when check_violation then null;
  end;
  raise notice 'PASS: only a suspended account holds a reason, of 3 to 1000 characters';
end $$;

-- Erasure ('deleted') writes to nobody.
do $$
begin
  update profiles set status = 'suspended', suspension_reason = 'Antes de apagar.'
   where id = '91670000-0000-0000-0000-000000000004';
  update profiles set status = 'deleted' where id = '91670000-0000-0000-0000-000000000004';
  if (select count(*) from notification_outbox where recipient_id = '91670000-0000-0000-0000-000000000004'
                                                and kind in ('account_suspended', 'account_reinstated')) <> 1 then
    raise exception 'FAIL: erasing a suspended account sent an email';
  end if;
  raise notice 'PASS: erasure sends nothing';
end $$;

-- An erased account stays erased, whatever an administrator posts.
set local role authenticated;
select tests_login_as('91670000-0000-0000-0000-000000000009');
do $$
declare v_status text; v_constraint text;
begin
  foreach v_status in array array['active', 'suspended'] loop
    begin
      update profiles set status = v_status, suspension_reason = 'Reabrir uma conta apagada.'
       where id = '91670000-0000-0000-0000-000000000004' and status is distinct from v_status;
      raise exception 'FAIL: an administrator moved an erased account to %', v_status;
    exception when check_violation then
      -- The refusal names its constraint, which lib/admin turns into 'deleted'.
      get stacked diagnostics v_constraint = constraint_name;
      if v_constraint is distinct from 'admin_status_deleted' then
        raise exception 'FAIL: the refusal names %, not admin_status_deleted', v_constraint;
      end if;
    end;
  end loop;
  raise notice 'PASS: an erased account is never reactivated or suspended from a session';
end $$;
reset role;

do $$
begin
  if (select status from profiles where id = '91670000-0000-0000-0000-000000000004') <> 'deleted' then
    raise exception 'FAIL: the erased account left deleted';
  end if;
  if exists (select 1 from notification_outbox where recipient_id = '91670000-0000-0000-0000-000000000004'
                                                and kind = 'account_reinstated') then
    raise exception 'FAIL: an erased account was sent a reinstatement email';
  end if;
  -- A server path can still correct a mistake by hand.
  update profiles set status = 'active' where id = '91670000-0000-0000-0000-000000000004';
  delete from notification_outbox where recipient_id = '91670000-0000-0000-0000-000000000004';
  raise notice 'PASS: a server path may still undo an erasure by hand';
end $$;

-- ---- 4. the newsletter purge -----------------------------------------------------
do $$
declare v_old uuid;
begin
  delete from newsletter_subscribers;
  insert into newsletter_subscribers (email, status, unsubscribed_at, source)
  values ('saiu-ha-31@g67.ao', 'unsubscribed', now() - interval '31 days', 'footer')
  returning id into v_old;
  insert into newsletter_consent_events (subscriber_id, action) values (v_old, 'subscribed'), (v_old, 'unsubscribed');
  insert into newsletter_subscribers (email, status, unsubscribed_at, confirmed_at, source) values
    ('saiu-ha-29@g67.ao',   'unsubscribed', now() - interval '29 days', null,  'footer'),
    ('saiu-hoje@g67.ao',    'unsubscribed', now(),                      null,  'footer'),
    ('confirmado@g67.ao',   'confirmed',    null,                       now(), 'footer'),
    ('pendente@g67.ao',     'pending',      null,                       null,  'footer'),
    ('devolvido@g67.ao',    'bounced',      null,                       null,  'footer');
  -- Marked unsubscribed by hand, without a time: counts from its last change.
  insert into newsletter_subscribers (email, status, unsubscribed_at, source, created_at, updated_at)
  values ('sem-data@g67.ao', 'unsubscribed', null, 'import', now() - interval '90 days', now() - interval '45 days');
  -- Old rows of every other status are kept, however old.
  update newsletter_subscribers set created_at = now() - interval '400 days'
   where email in ('confirmado@g67.ao', 'pendente@g67.ao', 'devolvido@g67.ao');
  perform set_config('tests.g67_old_sub', v_old::text, false);
end $$;

set local role anon;
do $$
begin
  begin
    perform purge_unsubscribed_newsletter();
    raise exception 'FAIL: a visitor ran the purge';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;
set local role authenticated;
select tests_login_as('91670000-0000-0000-0000-000000000009');
do $$
begin
  begin
    perform purge_unsubscribed_newsletter();
    raise exception 'FAIL: an administrator''s session ran the purge (it is the daily job''s)';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

set local role service_role;
do $$
declare v_n integer; v_left text;
begin
  v_n := purge_unsubscribed_newsletter();
  select string_agg(email::text, ',' order by email) into v_left from newsletter_subscribers where email like '%@g67.ao';
  if v_left <> 'confirmado@g67.ao,devolvido@g67.ao,pendente@g67.ao,saiu-ha-29@g67.ao,saiu-hoje@g67.ao' then
    raise exception 'FAIL: the purge left %', v_left;
  end if;
  if v_n <> 2 then
    raise exception 'FAIL: the purge reported % rows', v_n;
  end if;
  if purge_unsubscribed_newsletter() <> 0 then
    raise exception 'FAIL: a second run deleted more';
  end if;
  raise notice 'PASS: the purge deletes rows unsubscribed over 30 days ago and keeps the rest; a second run deletes nothing';
end $$;
reset role;

do $$
begin
  if exists (select 1 from newsletter_consent_events where subscriber_id = current_setting('tests.g67_old_sub')::uuid) then
    raise exception 'FAIL: the purged row''s consent trail stayed behind';
  end if;
  delete from newsletter_subscribers;
end $$;
set local role service_role;
do $$
begin
  if purge_unsubscribed_newsletter() <> 0 then
    raise exception 'FAIL: the purge on an empty table did not return 0';
  end if;
  raise notice 'PASS: the consent trail goes with the row; an empty table purges to 0';
end $$;
reset role;

-- ---- 5. the daily job's heartbeat ----------------------------------------------------
do $$
begin
  insert into job_runs (job, started_at, finished_at, ok)
  values ('daily', now() - interval '25 hours', now() - interval '25 hours', true);
  if not (select healthy from job_health() where check_name = 'daily') then
    raise exception 'FAIL: a daily job that ran 25 hours ago is unhealthy';
  end if;
  if (select detail from job_health() where check_name = 'daily') <> 'último sucesso há 25 h' then
    raise exception 'FAIL: the daily detail reads %', (select detail from job_health() where check_name = 'daily');
  end if;
  delete from job_runs where job = 'daily';
  insert into job_runs (job, started_at, finished_at, ok)
  values ('daily', now() - interval '50 hours', now() - interval '50 hours', true);
  if (select healthy from job_health() where check_name = 'daily') then
    raise exception 'FAIL: a daily job last successful 50 hours ago is healthy';
  end if;
  delete from job_runs where job = 'daily';
  if (select detail from job_health() where check_name = 'daily') <> 'nunca correu com sucesso' then
    raise exception 'FAIL: a daily job that never ran is not reported';
  end if;
  begin
    insert into job_runs (job, started_at) values ('weekly', now());
    raise exception 'FAIL: an unknown job name was accepted';
  exception when check_violation then null;
  end;
  raise notice 'PASS: the daily job is healthy for 49 hours after a success, and reported when it never ran';
end $$;

-- ---- 6. a dispute opens a help request ----------------------------------------------
set local role authenticated;
select tests_login_as('91670000-0000-0000-0000-000000000001');
do $$
begin
  -- A client cannot take a dispute's slot by filing a request that names it.
  begin
    insert into support_requests (profile_id, email, topic, message, refund_attestation_id, respond_by)
    values (auth.uid(), 'cliente@g67.ao', 'pagamento', 'Pedido que tenta ocupar o lugar da disputa.',
            current_setting('tests.g67_att')::bigint, now() + interval '1 hour');
    raise exception 'FAIL: a client filed a help request linked to a dispute';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into support_requests (profile_id, email, topic, message, respond_by)
    values (auth.uid(), 'cliente@g67.ao', 'pagamento', 'Pedido com prazo escolhido por mim.', now() + interval '1 hour');
    raise exception 'FAIL: a client set a deadline on their own request';
  exception when insufficient_privilege then null;
  end;
  -- The form itself writes as the server since 0080 (slice e11), so a
  -- session role writes no help request at all.
  begin
    insert into support_requests (profile_id, email, topic, message)
    values (auth.uid(), 'cliente@g67.ao', 'reserva', 'Uma pergunta normal sobre a reserva.');
    raise exception 'FAIL: a client wrote a help request straight to the table';
  exception when insufficient_privilege then null;
  end;

  update refund_attestations set client_response = 'received'
   where id = current_setting('tests.g67_att2')::bigint;
  update refund_attestations set client_response = 'disputed', client_note = 'Não chegou nada à minha conta.'
   where id = current_setting('tests.g67_att')::bigint;
  raise notice 'PASS: a client cannot link a request to a dispute or set its deadline, nor write one at all';
end $$;
reset role;

do $$
declare r record; v_n integer;
begin
  select count(*) into v_n from support_requests where refund_attestation_id is not null;
  if v_n <> 1 then raise exception 'FAIL: % help requests for one dispute (and one received), expected 1', v_n; end if;
  select * into r from support_requests where refund_attestation_id = current_setting('tests.g67_att')::bigint;
  if r.respond_by <> now() + interval '48 hours' then
    raise exception 'FAIL: the deadline is %, expected 48 hours from the dispute', r.respond_by;
  end if;
  if r.profile_id <> '91670000-0000-0000-0000-000000000001' or r.email::text <> 'cliente@g67.ao'
     or r.topic <> 'pagamento' or r.status <> 'open'
     or r.booking_ref <> upper(left(current_setting('tests.g67_booking'), 8)) then
    raise exception 'FAIL: the dispute''s request is not the client''s, about payment, open, with the booking: %', row_to_json(r);
  end if;
  if r.message not like '%Não chegou nada à minha conta.%' or r.message not like '%Fornecedor g67%' then
    raise exception 'FAIL: the request does not say what the client said: %', r.message;
  end if;
  if not exists (select 1 from notification_outbox
                  where kind = 'support_request_new' and recipient_id = '91670000-0000-0000-0000-000000000009'
                    and (context ->> 'dispute')::boolean and (context ->> 'respond_by')::timestamptz = r.respond_by) then
    raise exception 'FAIL: the team''s email does not carry the dispute and its deadline';
  end if;
  if not exists (select 1 from notification_outbox where kind = 'refund_disputed'
                    and source_id = current_setting('tests.g67_att')) then
    raise exception 'FAIL: the supplier is no longer told of the dispute';
  end if;
  raise notice 'PASS: the dispute opened one request, the client''s, with a 48-hour deadline; the team is emailed it';
end $$;

-- The client sees the deadline; the supplier sees no help request.
set local role authenticated;
select tests_login_as('91670000-0000-0000-0000-000000000001');
do $$
begin
  if (select count(*) from support_requests where refund_attestation_id = current_setting('tests.g67_att')::bigint) <> 1 then
    raise exception 'FAIL: the client cannot read the help request their dispute opened';
  end if;
  raise notice 'PASS: the client reads their dispute''s request';
end $$;
reset role;
set local role authenticated;
select tests_login_as('91670000-0000-0000-0000-000000000004');
do $$
begin
  if exists (select 1 from support_requests) then
    raise exception 'FAIL: the supplier reads the client''s help request';
  end if;
  raise notice 'PASS: the supplier does not';
end $$;
reset role;

-- An administrator works the request but cannot re-point it; the link is unique.
set local role authenticated;
select tests_login_as('91670000-0000-0000-0000-000000000009');
do $$
declare v_id uuid := (select id from support_requests where refund_attestation_id = current_setting('tests.g67_att')::bigint);
begin
  begin
    update support_requests set refund_attestation_id = current_setting('tests.g67_att2')::bigint where id = v_id;
    raise exception 'FAIL: an administrator re-pointed a dispute''s request';
  exception when check_violation then null;
  end;
  begin
    update support_requests set respond_by = null where id = v_id;
    raise exception 'FAIL: a dispute''s request lost its deadline';
  exception when check_violation then null;
  end;
  -- Reset the answer and dispute again (an administrator may): still one request.
  update refund_attestations set client_response = null, client_note = null, responded_at = null
   where id = current_setting('tests.g67_att')::bigint;
  update refund_attestations set client_response = 'disputed', responded_at = now()
   where id = current_setting('tests.g67_att')::bigint;
  update support_requests set status = 'resolved', resolved_at = now(), resolved_by = auth.uid() where id = v_id;
  raise notice 'PASS: an administrator resolves it but cannot re-point it or drop its deadline; a second dispute of one statement opens nothing more';
end $$;
reset role;

do $$
begin
  if (select count(*) from support_requests where refund_attestation_id = current_setting('tests.g67_att')::bigint) <> 1 then
    raise exception 'FAIL: disputing one statement twice opened two requests';
  end if;
  begin
    insert into support_requests (email, topic, message, refund_attestation_id, respond_by)
    values ('x@g67.ao', 'pagamento', 'Segundo pedido para a mesma disputa.', current_setting('tests.g67_att')::bigint, now());
    raise exception 'FAIL: a second request for one dispute was accepted';
  exception when unique_violation then null;
  end;
  begin
    insert into support_requests (email, topic, message, refund_attestation_id)
    values ('x@g67.ao', 'pagamento', 'Pedido de disputa sem prazo nenhum.', current_setting('tests.g67_att3')::bigint);
    raise exception 'FAIL: a dispute request without a deadline was accepted';
  exception when check_violation then null;
  end;
  raise notice 'PASS: one request per dispute, by a unique constraint; a dispute request always has a deadline';
end $$;

-- A changed setting applies to the next dispute.
update platform_settings set dispute_response_hours = 24;
set local role authenticated;
select tests_login_as('91670000-0000-0000-0000-000000000001');
update refund_attestations set client_response = 'disputed' where id = current_setting('tests.g67_att3')::bigint;
reset role;
do $$
begin
  if (select respond_by from support_requests where refund_attestation_id = current_setting('tests.g67_att3')::bigint)
     <> now() + interval '24 hours' then
    raise exception 'FAIL: the next dispute did not take the new 24-hour deadline';
  end if;
  if (select respond_by from support_requests where refund_attestation_id = current_setting('tests.g67_att')::bigint)
     <> now() + interval '48 hours' then
    raise exception 'FAIL: changing the setting moved an open request''s deadline';
  end if;
  raise notice 'PASS: a changed deadline applies to the next dispute, not to requests already open';
end $$;

rollback;
