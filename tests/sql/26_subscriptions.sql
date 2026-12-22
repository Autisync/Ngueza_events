-- =====================================================================
-- Parceiro subscriptions and the launch free period (0070, slice 72),
-- per role.
--
--   * grants: visitors hold nothing on the plans or the subscriptions;
--     signed-in users read under RLS, add and change only the editable
--     columns, delete nothing; active_until is written by no session
--     role; subscription_state() is not a visitor's; the trigger
--     functions are nobody's;
--   * the free period, computed: three months from the later of launch
--     day and registration, in Luanda days, through the end of that day;
--     the month's end clamps; null while launch day is unset;
--   * the status: free_period while free or not started; active only
--     with a paid period; lapsed otherwise;
--   * a client reads no plan, no subscription and no state, and changes
--     nothing; a parceiro reads its own subscription and state only,
--     changes nothing, and sees launch day through subscription_state()
--     although RLS hides the settings row from it;
--   * an administrator manages plans (names unique whatever the case,
--     prices bigint cêntimos >= 0, closed periods), retires one, puts a
--     business on a plan (not on a retired one), and every change is in
--     the audit trail under their name;
--   * registration (providers.created_at), which the free period counts
--     from, is set and moved by no session role: a parceiro cannot push
--     its free period out, on update or on insert, nor can an
--     administrator's session; an unknown plan id gets a parceiro the RLS
--     refusal, not the "retired" wording;
--   * launch day: set once freely; moved only with a new written reason;
--     never cleared; a reason alone changes nothing; out of range is
--     refused; each setting and move is audited with its reason;
--   * 'lapsed' changes nothing a visitor sees.
--
-- Seedless, as the real roles, one transaction rolled back.
-- =====================================================================
\set ON_ERROR_STOP on
begin;

select tests_user('91720000-0000-0000-0000-000000000001', 'cliente@g72.ao', 'client');
select tests_user('91720000-0000-0000-0000-000000000004', 'dona@g72.ao',    'provider');
select tests_user('91720000-0000-0000-0000-000000000005', 'outra@g72.ao',   'provider');
select tests_user('91720000-0000-0000-0000-000000000009', 'admin@g72.ao',   'admin');

do $$
declare
  v_mine  uuid := tests_provider('91720000-0000-0000-0000-000000000004', 'venue',   'g72a');
  v_other uuid := tests_provider('91720000-0000-0000-0000-000000000005', 'service', 'g72b');
begin
  -- Registered before launch (1 Nov 2026) and after it (10 Jan 2027, 23:30
  -- in UTC: already 11 January in Luanda).
  update providers set created_at = timestamptz '2026-11-01 10:00+01' where id = v_mine;
  update providers set created_at = timestamptz '2027-01-10 23:30+00' where id = v_other;
  perform set_config('tests.g72_mine', v_mine::text, false);
  perform set_config('tests.g72_other', v_other::text, false);
end $$;

-- ---- 1. grants ----------------------------------------------------------------
do $$
declare v_bad text;
begin
  select string_agg(t || ':' || p, ', ') into v_bad
    from unnest(array['subscription_plans', 'provider_subscriptions']) t
   cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) p
   where has_table_privilege('anon', t, p)
      or (p in ('SELECT', 'INSERT', 'UPDATE', 'REFERENCES') and has_any_column_privilege('anon', t, p));
  if v_bad is not null then raise exception 'FAIL: a visitor holds %', v_bad; end if;

  select string_agg(t || ':' || p, ', ') into v_bad
    from unnest(array['subscription_plans', 'provider_subscriptions']) t
   cross join unnest(array['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) p
   where has_table_privilege('authenticated', t, p);
  if v_bad is not null then raise exception 'FAIL: a signed-in user holds table-wide %', v_bad; end if;

  if not has_table_privilege('authenticated', 'subscription_plans', 'SELECT')
     or not has_table_privilege('authenticated', 'provider_subscriptions', 'SELECT') then
    raise exception 'FAIL: signed-in users cannot read under RLS';
  end if;
  if has_column_privilege('authenticated', 'subscription_plans', 'id', 'INSERT')
     or has_column_privilege('authenticated', 'subscription_plans', 'created_at', 'UPDATE')
     or not has_column_privilege('authenticated', 'subscription_plans', 'price_minor', 'UPDATE')
     or not has_column_privilege('authenticated', 'subscription_plans', 'is_active', 'INSERT') then
    raise exception 'FAIL: the plan column grants are not name, price_minor, period_months, is_active';
  end if;
  if has_column_privilege('authenticated', 'provider_subscriptions', 'active_until', 'UPDATE')
     or has_column_privilege('authenticated', 'provider_subscriptions', 'active_until', 'INSERT')
     or has_column_privilege('authenticated', 'provider_subscriptions', 'provider_id', 'UPDATE')
     or not has_column_privilege('authenticated', 'provider_subscriptions', 'plan_id', 'UPDATE') then
    raise exception 'FAIL: a session role can write active_until, or move a subscription to another business';
  end if;
  if not has_column_privilege('authenticated', 'platform_settings', 'launch_on', 'UPDATE')
     or not has_column_privilege('authenticated', 'platform_settings', 'launch_change_reason', 'UPDATE')
     or has_any_column_privilege('anon', 'platform_settings', 'UPDATE') then
    raise exception 'FAIL: launch day is not an administrator''s column under RLS';
  end if;

  if has_function_privilege('anon', 'subscription_state(uuid)', 'execute') then
    raise exception 'FAIL: a visitor can call subscription_state()';
  end if;
  if not has_function_privilege('authenticated', 'subscription_state(uuid)', 'execute') then
    raise exception 'FAIL: a parceiro cannot call subscription_state()';
  end if;
  select string_agg(f, ', ') into v_bad
    from unnest(array['platform_settings_guard_launch()', 'provider_subscriptions_plan_active()']) f
   cross join unnest(array['anon', 'authenticated']) r
   where has_function_privilege(r, f, 'execute');
  if v_bad is not null then raise exception 'FAIL: session roles can call trigger function(s): %', v_bad; end if;
  if (select count(*) from pg_policies where schemaname = 'public'
         and tablename in ('subscription_plans', 'provider_subscriptions') and cmd = 'DELETE') > 0 then
    raise exception 'FAIL: a delete policy exists on the plans or subscriptions';
  end if;
  raise notice 'PASS: plans and subscriptions are closed to visitors, column-granted to accounts, active_until to nobody';
end $$;

-- ---- 2. the free period and the status, computed ---------------------------------
do $$
declare r record;
begin
  if (select f from subscription_free_period(now(), null) f) is not null
     and (select free_until from subscription_free_period(now(), null)) is not null then
    raise exception 'FAIL: a free period was computed without launch day';
  end if;
  select * into r from subscription_free_period(timestamptz '2026-11-01 10:00+01', date '2026-12-15');
  if r.free_last_day <> date '2027-03-15' or r.free_until <> timestamptz '2027-03-16 00:00+01' then
    raise exception 'FAIL: registered before launch: % / %', r.free_last_day, r.free_until;
  end if;
  select * into r from subscription_free_period(timestamptz '2027-01-10 23:30+00', date '2026-12-15');
  if r.free_last_day <> date '2027-04-11' then
    raise exception 'FAIL: registration is a day in Luanda (23:30 UTC is the next day there): %', r.free_last_day;
  end if;
  select * into r from subscription_free_period(timestamptz '2026-11-30 12:00+01', date '2026-11-30');
  if r.free_last_day <> date '2027-02-28' then
    raise exception 'FAIL: 30 November + 3 months is not clamped to 28 February: %', r.free_last_day;
  end if;
  select * into r from subscription_free_period(timestamptz '2026-12-15 12:00+01', date '2026-12-15');
  if r.free_last_day <> date '2027-03-15' then
    raise exception 'FAIL: registering on launch day: %', r.free_last_day;
  end if;

  if subscription_status(null, null, now()) <> 'free_period'
     or subscription_status(now() + interval '1 day', null, now()) <> 'free_period'
     or subscription_status(now() - interval '1 day', null, now()) <> 'lapsed'
     or subscription_status(now() - interval '1 day', now() + interval '1 day', now()) <> 'active'
     or subscription_status(now() - interval '1 day', now() - interval '1 hour', now()) <> 'lapsed'
     or subscription_status(now(), null, now()) <> 'lapsed' then
    raise exception 'FAIL: subscription_status() is wrong';
  end if;
  raise notice 'PASS: three months from the later of launch day and registration, in Luanda days; status free/active/lapsed';
end $$;

-- ---- 3. a visitor and a client ---------------------------------------------------
set local role anon;
select tests_logout();
do $$
begin
  begin
    perform 1 from subscription_plans;
    raise exception 'FAIL: a visitor read the plans';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from provider_subscriptions;
    raise exception 'FAIL: a visitor read the subscriptions';
  exception when insufficient_privilege then null;
  end;
  begin
    perform subscription_state(current_setting('tests.g72_mine')::uuid);
    raise exception 'FAIL: a visitor called subscription_state()';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS: a visitor reads no plan, no subscription, no state';
end $$;
reset role;

set local role authenticated;
select tests_login_as('91720000-0000-0000-0000-000000000001');
do $$
declare v_n integer;
begin
  if exists (select 1 from subscription_plans) or exists (select 1 from subscription_state(current_setting('tests.g72_mine')::uuid)) then
    raise exception 'FAIL: a client reads a plan or a business''s state';
  end if;
  begin
    insert into subscription_plans (name, price_minor, period_months) values ('Pirata', 0, 1);
    raise exception 'FAIL: a client created a plan';
  exception when insufficient_privilege then null;
  end;
  update platform_settings set launch_on = date '2026-12-15';
  get diagnostics v_n = row_count;
  if v_n <> 0 then raise exception 'FAIL: a client set launch day'; end if;
  raise notice 'PASS: a client reads and changes nothing';
end $$;
reset role;

-- ---- 4. an administrator manages plans -------------------------------------------
set local role authenticated;
select tests_login_as('91720000-0000-0000-0000-000000000009');
do $$
declare v_plan uuid; v_old uuid;
begin
  insert into subscription_plans (name, price_minor, period_months) values ('Essencial', 1500000, 1);
  insert into subscription_plans (name, price_minor, period_months) values ('Antigo', 900000, 12);
  -- RLS lets the administrator read the rows back (no RETURNING needed).
  select id into v_plan from subscription_plans where name = 'Essencial';
  select id into v_old from subscription_plans where name = 'Antigo';
  begin
    insert into subscription_plans (name, price_minor, period_months) values ('  essencial ', 1, 1);
    raise exception 'FAIL: two plans with the same name';
  exception when unique_violation then null;
  end;
  begin
    insert into subscription_plans (name, price_minor, period_months) values ('Negativo', -1, 1);
    raise exception 'FAIL: a negative price';
  exception when check_violation then null;
  end;
  begin
    insert into subscription_plans (name, price_minor, period_months) values ('Bimestral', 1, 2);
    raise exception 'FAIL: a two-month period';
  exception when check_violation then null;
  end;
  begin
    delete from subscription_plans where id = v_old;
    raise exception 'FAIL: an administrator deleted a plan';
  exception when insufficient_privilege then null;
  end;
  update subscription_plans set price_minor = 2000000 where id = v_plan;

  -- A business on a plan, then the plan retired: it stays; nobody new joins it.
  insert into provider_subscriptions (provider_id, plan_id) values (current_setting('tests.g72_mine')::uuid, v_old);
  update subscription_plans set is_active = false where id = v_old;
  begin
    insert into provider_subscriptions (provider_id, plan_id) values (current_setting('tests.g72_other')::uuid, v_old);
    raise exception 'FAIL: a business was put on a retired plan';
  exception when check_violation then
    if sqlerrm not like '%retired%' then raise; end if;
  end;
  update provider_subscriptions set plan_id = v_plan where provider_id = current_setting('tests.g72_mine')::uuid;
  begin
    update provider_subscriptions set plan_id = v_old where provider_id = current_setting('tests.g72_mine')::uuid;
    raise exception 'FAIL: a business was moved back onto a retired plan';
  exception when check_violation then null;
  end;
  begin
    update provider_subscriptions set active_until = now() + interval '1 year';
    raise exception 'FAIL: an administrator wrote active_until from a session';
  exception when insufficient_privilege then null;
  end;
  -- Nor an administrator's session moves a registration (a correction is
  -- a server path, with a written trail).
  begin
    update providers set created_at = created_at - interval '1 year'
     where id = current_setting('tests.g72_mine')::uuid;
    raise exception 'FAIL: an administrator moved a registration from a session';
  exception when insufficient_privilege then null;
  end;
  perform set_config('tests.g72_plan', v_plan::text, false);
  raise notice 'PASS: an administrator creates, reprices and retires plans, and puts a business on an active one';
end $$;
reset role;

do $$
begin
  if (select count(*) from audit_log where target_type = 'subscription_plan'
         and actor_id = '91720000-0000-0000-0000-000000000009') < 4 then
    raise exception 'FAIL: plan creation, repricing and retiring are not all audited';
  end if;
  if not exists (select 1 from audit_log where target_type = 'subscription_plan'
                    and before ->> 'price_minor' = '1500000' and after ->> 'price_minor' = '2000000') then
    raise exception 'FAIL: the repricing is not in the audit trail';
  end if;
  if (select count(*) from audit_log a join provider_subscriptions s on s.id = a.target_id
       where a.target_type = 'subscription' and a.actor_id = '91720000-0000-0000-0000-000000000009'
         and a.after ? 'plan_id') <> 2 then
    raise exception 'FAIL: putting a business on a plan, and changing it, are not both audited';
  end if;
  raise notice 'PASS: every plan change is in the audit trail under the administrator';
end $$;

-- ---- 5. a parceiro, before launch day -------------------------------------------
set local role authenticated;
select tests_login_as('91720000-0000-0000-0000-000000000004');
do $$
declare r record; v_n integer;
begin
  select * into r from subscription_state(current_setting('tests.g72_mine')::uuid);
  if r.status <> 'free_period' or r.launch_on is not null or r.free_last_day is not null or r.plan_name <> 'Essencial' then
    raise exception 'FAIL: before launch day the parceiro reads %', r;
  end if;
  if exists (select 1 from subscription_state(current_setting('tests.g72_other')::uuid)) then
    raise exception 'FAIL: a parceiro reads another business''s state';
  end if;
  if (select count(*) from provider_subscriptions) <> 1 then
    raise exception 'FAIL: a parceiro reads a subscription not its own';
  end if;
  if exists (select 1 from subscription_plans) then
    raise exception 'FAIL: a parceiro reads the plan list';
  end if;
  update provider_subscriptions set plan_id = null;
  get diagnostics v_n = row_count;
  if v_n <> 0 then raise exception 'FAIL: a parceiro changed its own plan'; end if;
  begin
    update provider_subscriptions set active_until = now() + interval '10 years';
    raise exception 'FAIL: a parceiro extended its paid period';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into provider_subscriptions (provider_id) values (current_setting('tests.g72_other')::uuid);
    raise exception 'FAIL: a parceiro created a subscription';
  exception when insufficient_privilege then null;
  end;
  -- An unknown (or retired) plan id gets the RLS refusal too, not the
  -- "retired" wording that would tell it which uuids are active plans.
  begin
    insert into provider_subscriptions (provider_id, plan_id)
    values (current_setting('tests.g72_mine')::uuid, gen_random_uuid());
    raise exception 'FAIL: a parceiro created a subscription with a plan';
  exception
    when insufficient_privilege then null;
    when check_violation then raise exception 'FAIL: a parceiro learnt whether a plan id is active (%)', sqlerrm;
  end;
  raise notice 'PASS: a parceiro reads its own state and subscription only, and changes nothing';
end $$;

-- The free period counts from registration: a parceiro cannot move its
-- own, on UPDATE or on INSERT of a new business.
do $$
declare v_before timestamptz; v_id uuid; v_at timestamptz;
begin
  select created_at into v_before from providers where id = current_setting('tests.g72_mine')::uuid;
  begin
    update providers set created_at = timestamptz '2099-01-01 00:00+01'
     where id = current_setting('tests.g72_mine')::uuid;
    raise exception 'FAIL: a parceiro moved its registration to 2099';
  exception when insufficient_privilege then null;
  end;
  if (select created_at from providers where id = current_setting('tests.g72_mine')::uuid) <> v_before then
    raise exception 'FAIL: the registration moved';
  end if;
  -- Changing other columns alongside an unchanged registration still works.
  update providers set created_at = created_at, description = 'Ainda o mesmo registo.'
   where id = current_setting('tests.g72_mine')::uuid;

  insert into providers (owner_id, supplier_type, slug, name, category_id, location_id, created_at)
  select auth.uid(), 'venue', 't-g72c-venue', 'Fornecedor g72c', p.category_id, p.location_id,
         timestamptz '2099-01-01 00:00+01'
    from providers p where p.id = current_setting('tests.g72_mine')::uuid
  returning id, created_at into v_id, v_at;
  if v_at <> now() then
    raise exception 'FAIL: a parceiro registered a business dated %', v_at;
  end if;
  raise notice 'PASS: a parceiro cannot move its registration, on update or on insert';
end $$;
reset role;

-- ---- 6. launch day ----------------------------------------------------------------
set local role authenticated;
select tests_login_as('91720000-0000-0000-0000-000000000009');
do $$
declare v_n integer;
begin
  begin
    update platform_settings set launch_on = date '2207-12-15';
    raise exception 'FAIL: a launch day in 2207';
  exception when check_violation then null;
  end;
  -- The first setting needs no reason.
  update platform_settings set launch_on = date '2026-12-15';
  get diagnostics v_n = row_count;
  if v_n <> 1 then raise exception 'FAIL: an administrator could not set launch day'; end if;

  begin
    update platform_settings set launch_on = date '2027-01-15';
    raise exception 'FAIL: launch day moved with no reason';
  exception when check_violation then
    if sqlerrm not like '%new reason%' then raise; end if;
  end;
  begin
    update platform_settings set launch_on = date '2027-01-15', launch_change_reason = '   ';
    raise exception 'FAIL: launch day moved with a blank reason';
  exception when check_violation then null;
  end;
  begin
    update platform_settings set launch_on = date '2027-01-15', launch_change_reason = 'curto';
    raise exception 'FAIL: launch day moved with a five-letter reason';
  exception when check_violation then null;
  end;
  update platform_settings set launch_on = date '2027-01-15',
                               launch_change_reason = 'Inauguração adiada um mês.';
  begin
    update platform_settings set launch_on = date '2026-12-15',
                                 launch_change_reason = 'Inauguração adiada um mês.';
    raise exception 'FAIL: launch day moved again with the last reason';
  exception when check_violation then null;
  end;
  begin
    update platform_settings set launch_on = null, launch_change_reason = 'Lançamento cancelado de vez.';
    raise exception 'FAIL: launch day cleared';
  exception when check_violation then
    if sqlerrm not like '%cleared%' then raise; end if;
  end;
  -- A reason with no move changes nothing.
  update platform_settings set launch_change_reason = 'Só para ver se fica.';
  if (select launch_change_reason from platform_settings) <> 'Inauguração adiada um mês.' then
    raise exception 'FAIL: a reason without a move was kept';
  end if;
  update platform_settings set launch_on = date '2026-12-15',
                               launch_change_reason = 'Afinal abre na data original.';
  raise notice 'PASS: launch day is set once freely, moves only with a new reason, is never cleared';
end $$;
reset role;

do $$
begin
  if not exists (select 1 from audit_log where target_type = 'setting'
                    and actor_id = '91720000-0000-0000-0000-000000000009'
                    and before -> 'launch_on' = 'null'::jsonb and after ->> 'launch_on' = '2026-12-15') then
    raise exception 'FAIL: the first setting of launch day is not audited';
  end if;
  if not exists (select 1 from audit_log where target_type = 'setting'
                    and before ->> 'launch_on' = '2026-12-15' and after ->> 'launch_on' = '2027-01-15'
                    and after ->> 'launch_change_reason' = 'Inauguração adiada um mês.') then
    raise exception 'FAIL: the move is not audited with its reason';
  end if;
  if (select count(*) from audit_log where target_type = 'setting' and after ? 'launch_on') <> 3 then
    raise exception 'FAIL: expected three launch-day entries (set, move, move back)';
  end if;
  raise notice 'PASS: every setting and move of launch day is audited, with the reason';
end $$;

-- ---- 7. the parceiro after launch day, through RLS -------------------------------
set local role authenticated;
select tests_login_as('91720000-0000-0000-0000-000000000004');
do $$
declare r record;
begin
  if exists (select 1 from platform_settings) then
    raise exception 'FAIL: a parceiro reads platform_settings';
  end if;
  select * into r from subscription_state(current_setting('tests.g72_mine')::uuid);
  if r.launch_on <> date '2026-12-15' or r.free_last_day <> date '2027-03-15' then
    raise exception 'FAIL: registered before launch, the parceiro reads %', r;
  end if;
  raise notice 'PASS: a parceiro sees launch day and its last free day through subscription_state()';
end $$;
reset role;

set local role authenticated;
select tests_login_as('91720000-0000-0000-0000-000000000005');
do $$
declare r record;
begin
  select * into r from subscription_state(current_setting('tests.g72_other')::uuid);
  if r.free_last_day <> date '2027-04-11' or r.plan_name is not null then
    raise exception 'FAIL: registered after launch, the parceiro reads %', r;
  end if;
  raise notice 'PASS: a parceiro registered after launch day counts three months from its own registration';
end $$;
reset role;

-- ---- 8. 'lapsed' changes nothing a visitor sees ------------------------------------
set local role anon;
select tests_logout();
select set_config('tests.g72_seen', (select count(*) from providers
                                     where id in (current_setting('tests.g72_mine')::uuid,
                                                  current_setting('tests.g72_other')::uuid))::text, false);
reset role;

update platform_settings set launch_on = date '2026-01-01', launch_change_reason = 'Ensaio: lançamento há um ano.';
update providers set created_at = timestamptz '2026-01-01 10:00+01'
 where id in (current_setting('tests.g72_mine')::uuid, current_setting('tests.g72_other')::uuid);

do $$
begin
  if (select status from subscription_state(current_setting('tests.g72_mine')::uuid)) is not null then
    null;  -- run as the owner below; the superuser is not auth.uid()
  end if;
end $$;

set local role authenticated;
select tests_login_as('91720000-0000-0000-0000-000000000004');
do $$
begin
  if (select status from subscription_state(current_setting('tests.g72_mine')::uuid)) <> 'lapsed' then
    raise exception 'FAIL: a free period that ended a year ago is not lapsed';
  end if;
  raise notice 'PASS: a free period that ended reads lapsed';
end $$;
reset role;

set local role anon;
select tests_logout();
do $$
begin
  if (select count(*) from providers
       where id in (current_setting('tests.g72_mine')::uuid, current_setting('tests.g72_other')::uuid))
     <> current_setting('tests.g72_seen')::int then
    raise exception 'FAIL: a lapsed subscription changed what a visitor sees';
  end if;
  if current_setting('tests.g72_seen')::int = 0 then
    raise exception 'FAIL: the fixture businesses were not public to begin with';
  end if;
  raise notice 'PASS: lapsed hides no listing';
end $$;
reset role;

rollback;
