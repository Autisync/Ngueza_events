-- =====================================================================
-- Parceiro subscriptions and the launch free period (0070, slice 72),
-- per role.
--
--   * grants: visitors hold nothing on the plans or the subscriptions;
--     signed-in users read under RLS, add and change only the editable
--     columns, delete nothing; active_until is written by no session
--     role; subscription_state() is not a visitor's; the trigger
--     functions are nobody's; parceiro_joined_at() is no session role's
--     (it would say which businesses share an owner);
--   * the free period, computed: three months from the later of launch
--     day and the day the owner's account registered its first business,
--     in Luanda days, through the end of that day; the month's end
--     clamps; null while launch day is unset;
--   * one free period per account (owner decision of 24 December 2026):
--     a second business registered later shares its owner's; two owners
--     are independent; an account with one business counts from it; a
--     suspended, unpublished first business still counts; moving launch
--     day moves every account's period; a business moved to another
--     account takes that account's; an erased owner's businesses keep
--     theirs; the plan stays per business;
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
--   * 'lapsed' changes nothing a visitor sees;
--   * moving a business to another account and deleting one, which move
--     an account's first day, are in the audit trail under whoever did
--     it;
--   * the team's list (subscription_page) gives each business the same
--     state subscription_state() does, per status, and is no one's but an
--     administrator's; a status filter does not read every business
--     (counted in pg_stat_xact_user_tables).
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
  -- Registered before launch (1 Nov 2038) and after it (10 Jan 2039, 23:30
  -- in UTC: already 11 January in Luanda). Sections 3 to 7b live in
  -- 2038-39 so that every free period they read is still running on
  -- whatever day the suite runs (until March 2039): dated in 2026-27, the
  -- periods ended in March 2027 and «free_period» became «lapsed».
  -- Section 8 and the list's read counts set their own days in the past.
  update providers set created_at = timestamptz '2038-11-01 10:00+01' where id = v_mine;
  update providers set created_at = timestamptz '2039-01-10 23:30+00' where id = v_other;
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
  if has_function_privilege('anon', 'subscription_page(text, timestamptz, uuid, integer)', 'execute')
     or not has_function_privilege('authenticated', 'subscription_page(text, timestamptz, uuid, integer)', 'execute') then
    raise exception 'FAIL: subscription_page() is a visitor''s, or not a signed-in user''s (it answers administrators only)';
  end if;
  if has_function_privilege('anon', 'parceiro_joined_at(uuid)', 'execute')
     or has_function_privilege('authenticated', 'parceiro_joined_at(uuid)', 'execute') then
    raise exception 'FAIL: a session role can call parceiro_joined_at() and learn who owns what';
  end if;
  select string_agg(f, ', ') into v_bad
    from unnest(array['platform_settings_guard_launch()', 'provider_subscriptions_plan_active()',
                      'providers_guard_registered_at()', 'providers_audit_delete()']) f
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
  raise notice 'PASS: three months from the later of launch day and the account''s first registration, in Luanda days; status free/active/lapsed';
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
  update platform_settings set launch_on = date '2038-12-15';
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
  perform set_config('tests.g72_second', v_id::text, false);
  -- Before launch day the second business's period has not started either.
  if (select free_last_day from subscription_state(v_id)) is not null
     or (select status from subscription_state(v_id)) <> 'free_period' then
    raise exception 'FAIL: before launch day a second business reads a free period';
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
  update platform_settings set launch_on = date '2038-12-15';
  get diagnostics v_n = row_count;
  if v_n <> 1 then raise exception 'FAIL: an administrator could not set launch day'; end if;

  begin
    update platform_settings set launch_on = date '2039-01-15';
    raise exception 'FAIL: launch day moved with no reason';
  exception when check_violation then
    if sqlerrm not like '%new reason%' then raise; end if;
  end;
  begin
    update platform_settings set launch_on = date '2039-01-15', launch_change_reason = '   ';
    raise exception 'FAIL: launch day moved with a blank reason';
  exception when check_violation then null;
  end;
  begin
    update platform_settings set launch_on = date '2039-01-15', launch_change_reason = 'curto';
    raise exception 'FAIL: launch day moved with a five-letter reason';
  exception when check_violation then null;
  end;
  update platform_settings set launch_on = date '2039-01-15',
                               launch_change_reason = 'Inauguração adiada um mês.';
  begin
    update platform_settings set launch_on = date '2038-12-15',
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
  update platform_settings set launch_on = date '2038-12-15',
                               launch_change_reason = 'Afinal abre na data original.';
  raise notice 'PASS: launch day is set once freely, moves only with a new reason, is never cleared';
end $$;
reset role;

do $$
begin
  if not exists (select 1 from audit_log where target_type = 'setting'
                    and actor_id = '91720000-0000-0000-0000-000000000009'
                    and before -> 'launch_on' = 'null'::jsonb and after ->> 'launch_on' = '2038-12-15') then
    raise exception 'FAIL: the first setting of launch day is not audited';
  end if;
  if not exists (select 1 from audit_log where target_type = 'setting'
                    and before ->> 'launch_on' = '2038-12-15' and after ->> 'launch_on' = '2039-01-15'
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
  if r.launch_on <> date '2038-12-15' or r.free_last_day <> date '2039-03-15' then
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
  if r.free_last_day <> date '2039-04-11' or r.plan_name is not null then
    raise exception 'FAIL: registered after launch, the parceiro reads %', r;
  end if;
  raise notice 'PASS: an account whose first business came after launch day counts three months from that registration';
end $$;
reset role;

-- ---- 7b. one free period per account ---------------------------------------------
-- Launch day is 15 December 2038 here. Owner 4: its first business
-- 1 November 2038 (before launch), its second 1 February 2039 (after).
-- Owner 5: 11 January 2039 in Luanda (after launch), a second business
-- 20 May 2039. Owner 6: one business, 1 March 2039.
select tests_user('91720000-0000-0000-0000-000000000006', 'terceira@g72.ao', 'provider');
do $$
declare
  v_third uuid := tests_provider('91720000-0000-0000-0000-000000000006', 'service', 'g72d');
  v_fifth uuid := tests_provider('91720000-0000-0000-0000-000000000005', 'venue',   'g72e');
begin
  update providers set created_at = timestamptz '2039-02-01 10:00+01' where id = current_setting('tests.g72_second')::uuid;
  update providers set created_at = timestamptz '2039-03-01 10:00+01' where id = v_third;
  update providers set created_at = timestamptz '2039-05-20 10:00+01' where id = v_fifth;
  perform set_config('tests.g72_third', v_third::text, false);
  perform set_config('tests.g72_fifth', v_fifth::text, false);
  if parceiro_joined_at('91720000-0000-0000-0000-000000000004') <> timestamptz '2038-11-01 10:00+01'
     or parceiro_joined_at('91720000-0000-0000-0000-000000000005') <> timestamptz '2039-01-10 23:30+00'
     or parceiro_joined_at(gen_random_uuid()) is not null then
    raise exception 'FAIL: parceiro_joined_at() is not the first business''s registration';
  end if;
end $$;

-- The first business of owner 4 suspended and unpublished: it still
-- counts (a row that survives keeps its date; no reset by hiding it).
set local role authenticated;
select tests_login_as('91720000-0000-0000-0000-000000000009');
update providers set is_published = false, verification_status = 'suspended'
 where id = current_setting('tests.g72_mine')::uuid;
do $$
declare v_got text;
begin
  select string_agg(b.k || '=' || s.free_last_day || '/' || s.parceiro_since || '/' || coalesce(s.plan_name, '-'), ' ' order by b.k)
    into v_got
    from (values ('a_mine', current_setting('tests.g72_mine')), ('b_second', current_setting('tests.g72_second')),
                 ('c_other', current_setting('tests.g72_other')), ('d_fifth', current_setting('tests.g72_fifth')),
                 ('e_third', current_setting('tests.g72_third'))) b(k, id)
   cross join lateral subscription_state(b.id::uuid) s;
  if v_got <> 'a_mine=2039-03-15/2038-11-01/Essencial b_second=2039-03-15/2038-11-01/- '
              'c_other=2039-04-11/2039-01-11/- d_fifth=2039-04-11/2039-01-11/- e_third=2039-06-01/2039-03-01/-' then
    raise exception 'FAIL: one free period per account, read by an administrator: %', v_got;
  end if;
  raise notice 'PASS: an account''s businesses share the free period of its first (suspended or not); owners are independent; the plan stays per business';
end $$;

-- Moving launch day moves every account's period: owner 5's first
-- business is now before launch day; owner 6's still after it.
update platform_settings set launch_on = date '2039-02-10', launch_change_reason = 'Ensaio: abertura em fevereiro.';
do $$
declare v_got text;
begin
  select string_agg(s.free_last_day::text, ' ' order by b.k) into v_got
    from (values (1, current_setting('tests.g72_mine')), (2, current_setting('tests.g72_second')),
                 (3, current_setting('tests.g72_other')), (4, current_setting('tests.g72_fifth')),
                 (5, current_setting('tests.g72_third'))) b(k, id)
   cross join lateral subscription_state(b.id::uuid) s;
  if v_got <> '2039-05-10 2039-05-10 2039-05-10 2039-05-10 2039-06-01' then
    raise exception 'FAIL: moving launch day did not move every account''s period: %', v_got;
  end if;
  raise notice 'PASS: moving launch day moves every account''s free period';
end $$;
update platform_settings set launch_on = date '2038-12-15', launch_change_reason = 'Ensaio: de volta a dezembro.';
reset role;

-- The owner reads the same for its second business as for its first.
set local role authenticated;
select tests_login_as('91720000-0000-0000-0000-000000000004');
do $$
declare a record; b record;
begin
  select * into a from subscription_state(current_setting('tests.g72_mine')::uuid);
  select * into b from subscription_state(current_setting('tests.g72_second')::uuid);
  if b.free_until is distinct from a.free_until or b.free_last_day <> date '2039-03-15' or b.status <> 'free_period' then
    raise exception 'FAIL: a second business opened after launch restarted the free period: % vs %', b, a;
  end if;
  raise notice 'PASS: a second business opened after launch day keeps its owner''s free period';
end $$;
reset role;

-- A business moved to another account (owner_id, by a server path) takes
-- that account's period; an erased owner's businesses keep theirs.
update providers set owner_id = '91720000-0000-0000-0000-000000000005' where id = current_setting('tests.g72_third')::uuid;
update profiles set status = 'deleted', deleted_at = now() where id = '91720000-0000-0000-0000-000000000005';
set local role authenticated;
select tests_login_as('91720000-0000-0000-0000-000000000009');
do $$
declare v_got text;
begin
  select string_agg(s.free_last_day::text, ' ' order by b.k) into v_got
    from (values (1, current_setting('tests.g72_third')), (2, current_setting('tests.g72_other')),
                 (3, current_setting('tests.g72_fifth'))) b(k, id)
   cross join lateral subscription_state(b.id::uuid) s;
  if v_got <> '2039-04-11 2039-04-11 2039-04-11' then
    raise exception 'FAIL: a moved business, or an erased owner''s, reads %', v_got;
  end if;
  raise notice 'PASS: a business moved to another account takes its period; an erased owner''s businesses keep theirs';
end $$;
reset role;
update profiles set status = 'active', deleted_at = null where id = '91720000-0000-0000-0000-000000000005';

-- The two acts that move an account's first day leave a written trail,
-- through an administrator's session too (no screen does either; 0058
-- keeps UPDATE on owner_id under is_admin(), providers_admin_delete).
-- The move of the third business above, by a server path, is recorded
-- too.
select tests_user('91720000-0000-0000-0000-000000000007', 'setima@g72.ao', 'provider');
do $$
declare
  v_a uuid := tests_provider('91720000-0000-0000-0000-000000000007', 'service', 'g72f', false);
  v_b uuid := tests_provider('91720000-0000-0000-0000-000000000007', 'service', 'g72g', false);
begin
  update providers set created_at = timestamptz '2038-06-01 10:00+01' where id = v_a;
  update providers set created_at = timestamptz '2039-03-01 10:00+01' where id = v_b;
  perform set_config('tests.g72_seventh_a', v_a::text, false);
  perform set_config('tests.g72_seventh_b', v_b::text, false);
end $$;
do $$
begin
  if not exists (select 1 from audit_log
                  where target_type = 'provider' and target_id = current_setting('tests.g72_third')::uuid
                    and before ->> 'owner_id' = '91720000-0000-0000-0000-000000000006'
                    and after ->> 'owner_id' = '91720000-0000-0000-0000-000000000005') then
    raise exception 'FAIL: a business moved to another account by a server path left no audit row';
  end if;
end $$;
set local role authenticated;
select tests_login_as('91720000-0000-0000-0000-000000000009');
do $$
declare
  v_before text;
  v_after  text;
begin
  -- (a) Owner 4's second business (1 February 2039) moved to owner 6,
  -- which then owns nothing else: owner 6 now counts from 1 February.
  update providers set owner_id = '91720000-0000-0000-0000-000000000006'
   where id = current_setting('tests.g72_second')::uuid;
  if not exists (select 1 from audit_log
                  where target_type = 'provider' and target_id = current_setting('tests.g72_second')::uuid
                    and actor_id = '91720000-0000-0000-0000-000000000009'
                    and before ->> 'owner_id' = '91720000-0000-0000-0000-000000000004'
                    and after ->> 'owner_id' = '91720000-0000-0000-0000-000000000006') then
    raise exception 'FAIL: an administrator moved a business to another account and the audit trail does not say so';
  end if;
  update providers set owner_id = '91720000-0000-0000-0000-000000000004'
   where id = current_setting('tests.g72_second')::uuid;

  -- (b) Owner 7's first business (1 June 2038) deleted: its account now
  -- counts from its next one (1 March 2039), and the trail keeps what
  -- the row held.
  select parceiro_since::text into v_before from subscription_state(current_setting('tests.g72_seventh_b')::uuid);
  delete from providers where id = current_setting('tests.g72_seventh_a')::uuid;
  select parceiro_since::text into v_after from subscription_state(current_setting('tests.g72_seventh_b')::uuid);
  if v_before <> '2038-06-01' or v_after <> '2039-03-01' then
    raise exception 'FAIL: deleting an account''s first business moved its first day from % to %', v_before, v_after;
  end if;
  if not exists (select 1 from audit_log
                  where target_type = 'provider' and target_id = current_setting('tests.g72_seventh_a')::uuid
                    and actor_id = '91720000-0000-0000-0000-000000000009'
                    and before ->> 'owner_id' = '91720000-0000-0000-0000-000000000007'
                    and (before ->> 'created_at')::timestamptz = timestamptz '2038-06-01 10:00+01'
                    and before ->> 'name' is not null
                    and after = '{}'::jsonb) then
    raise exception 'FAIL: an administrator deleted a business and the audit trail does not keep its owner and registration';
  end if;
  raise notice 'PASS: moving a business to another account and deleting one are in the audit trail, under who did it';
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

-- ---- 9. the team's list: subscription_page() ---------------------------------------
-- Every business's state, as subscription_state() gives it, a page at a
-- time, per status. Compared with subscription_state() rather than with
-- fixed words, so it holds whatever day the suite runs on.
set local role authenticated;
select tests_login_as('91720000-0000-0000-0000-000000000004');
do $$
begin
  if exists (select 1 from subscription_page(null, null, null, 50)) then
    raise exception 'FAIL: a parceiro reads the team''s list';
  end if;
end $$;
reset role;

set local role authenticated;
select tests_login_as('91720000-0000-0000-0000-000000000009');
do $$
declare
  v_status text;
  v_page   text;
  v_state  text;
  v_n      integer := 0;
  v_cnt    integer;
  v_at     timestamptz;
  v_id     uuid;
begin
  foreach v_status in array array['all', 'free_period', 'active', 'lapsed'] loop
    select coalesce(string_agg(g.provider_id || ':' || g.status || '/' || g.parceiro_since || '/'
                               || coalesce(g.free_last_day::text, '-') || '/' || coalesce(g.plan_name, '-'),
                               ' ' order by g.registered_at desc, g.provider_id desc), '')
      into v_page
      from subscription_page(nullif(v_status, 'all'), null, null, 200) g;
    select coalesce(string_agg(p.id || ':' || st.status || '/' || st.parceiro_since || '/'
                               || coalesce(st.free_last_day::text, '-') || '/' || coalesce(st.plan_name, '-'),
                               ' ' order by p.created_at desc, p.id desc), '')
      into v_state
      from providers p cross join lateral subscription_state(p.id) st
     where v_status = 'all' or st.status = v_status;
    if v_page <> v_state then
      raise exception 'FAIL: subscription_page(%) differs from subscription_state(): % vs %', v_status, v_page, v_state;
    end if;
  end loop;
  -- Owner 4's second business is listed with its account's first day,
  -- not its own registration (1 February 2039).
  if (select parceiro_since from subscription_page(null, null, null, 200)
       where provider_id = current_setting('tests.g72_second')::uuid) <> date '2026-01-01' then
    raise exception 'FAIL: the list counts a later business from its own registration';
  end if;
  -- Keyset pages of two: every business once, in order.
  loop
    select count(*), (array_agg(registered_at order by registered_at, provider_id))[1],
           (array_agg(provider_id order by registered_at, provider_id))[1]
      into v_cnt, v_at, v_id
      from subscription_page(null, v_at, v_id, 2);
    exit when v_cnt = 0;
    v_n := v_n + v_cnt;
  end loop;
  if v_n <> (select count(*) from providers) then
    raise exception 'FAIL: keyset pages of two listed % of % businesses', v_n, (select count(*) from providers);
  end if;
  begin
    perform subscription_page('pago', null, null, 10);
    raise exception 'FAIL: an unknown status was accepted';
  exception when invalid_parameter_value then null;
  end;
  raise notice 'PASS: the team''s list gives each business subscription_state()''s answer, per status and page, for administrators only';
end $$;
reset role;

-- A status filter does not read every business. 1000 businesses of one
-- account, registered a year before today (so its period ended long ago,
-- whatever day this runs), counted by pg_stat_xact_user_tables: rows this
-- transaction read from providers, the definer's included.
select tests_user('91720000-0000-0000-0000-000000000008', 'muitos@g72.ao', 'provider');
insert into providers (owner_id, supplier_type, slug, name, category_id, location_id, created_at)
select '91720000-0000-0000-0000-000000000008', 'service', 't-g72-bulk-' || g, 'Negócio ' || g,
       (select category_id from providers where id = current_setting('tests.g72_third')::uuid),
       (select location_id from providers where id = current_setting('tests.g72_third')::uuid),
       now() - interval '1 year' + make_interval(secs => g)
  from generate_series(1, 1000) g;
insert into provider_subscriptions (provider_id, active_until)
select id, now() + interval '1 month' from providers where slug = 't-g72-bulk-7';
create function pg_temp.providers_read() returns bigint language sql as $$
  select coalesce(seq_tup_read, 0) + coalesce(idx_tup_fetch, 0) from pg_stat_xact_user_tables where relname = 'providers'
$$;
grant execute on function pg_temp.providers_read() to authenticated;
-- The planner's statistics must describe the rows being measured, not
-- whatever autovacuum last saw. Earlier files (and earlier runs) insert
-- businesses and roll back, so providers may have been analysed as empty
-- over a few dead pages, or not at all, depending on autovacuum's timing.
-- Analysed empty over 25 pages, the planner expects one business per
-- owner, finds aggregating them through providers_owner_idx a hair
-- cheaper than taking the first by (owner_id, created_at), and so works
-- out parceiro_joined_at() by reading all 1000 of the account's
-- businesses, twice per paid period: the 'active' filter read 2001 (CI
-- run 51712892624) and a page of ten lapsed businesses over 100 000.
-- Analysed here, over the rows this file measures, the plan is the same
-- on every run. pg_statistic rolls back with the transaction; pg_class's
-- row estimate is written in place and outlives it, which autovacuum
-- corrects and no later file depends on.
--
-- What this does NOT protect: these statistics describe one account
-- owning almost every business, and they happen to steer
-- parceiro_joined_at() onto its one-probe plan. A real catalogue (many
-- accounts with one business each) can steer it back onto the aggregate
-- over providers_owner_idx: with 50 000 single-business accounts added
-- before this analyse, the 'active' check below read 2001 again on one
-- run and passed on others (the two plans then cost within a hair, so
-- ANALYZE's sample decides). The
-- counts below guard subscription_page()'s own shape (which branch, how
-- many chunks), not parceiro_joined_at()'s plan; that is an open
-- follow-up, in spec/slices/72-subscription-free-period.md.
analyze providers, provider_subscriptions;
-- On tables this small the planner rightly prefers reading them whole;
-- with sequential scans off, what is counted is what the function asks
-- for through its indexes, under the statistics analysed above.
set local enable_seqscan = off;
-- A parallel worker's reads are not in this backend's
-- pg_stat_xact_user_tables: a parallel plan would be counted short.
set local max_parallel_workers_per_gather = 0;
-- Launch day far ahead: no free period can have ended.
update platform_settings set launch_on = date '2040-01-01', launch_change_reason = 'Ensaio: lançamento muito adiado.';

set local role authenticated;
select tests_login_as('91720000-0000-0000-0000-000000000009');
do $$
declare
  v_read bigint;
  v_n    integer;
  v_ids  text;
begin
  foreach v_ids in array array['active', 'lapsed'] loop
    v_read := pg_temp.providers_read();
    select count(*) into v_n from subscription_page(v_ids, null, null, 50);
    v_read := pg_temp.providers_read() - v_read;
    if v_n <> 0 or v_read > 0 then
      raise exception 'FAIL: before any free period can end, the % filter read % businesses (% shown)', v_ids, v_read, v_n;
    end if;
  end loop;
end $$;
reset role;

-- Launch day a year ago: its period, and the 1000's, have ended.
update platform_settings set launch_on = date '2026-01-01', launch_change_reason = 'Ensaio: de volta a janeiro.';
set local role authenticated;
select tests_login_as('91720000-0000-0000-0000-000000000009');
do $$
declare
  v_read bigint;
  v_ids  text;
begin
  -- 'active' starts from the one paid period that runs.
  v_read := pg_temp.providers_read();
  select string_agg(g.provider_id::text, ',') into v_ids from subscription_page('active', null, null, 50) g;
  v_read := pg_temp.providers_read() - v_read;
  if v_ids is distinct from (select id::text from providers where slug = 't-g72-bulk-7') or v_read > 20 then
    raise exception 'FAIL: the active filter answered % after reading % businesses', v_ids, v_read;
  end if;
  -- 'free_period' reads only the last four months' registrations: none
  -- of the 1000.
  v_read := pg_temp.providers_read();
  perform count(*) from subscription_page('free_period', null, null, 50);
  v_read := pg_temp.providers_read() - v_read;
  if v_read > 100 then
    raise exception 'FAIL: the free_period filter read % businesses, the 1000 old ones among them', v_read;
  end if;
  -- 'lapsed' fills its page from the newest lapsed businesses and stops
  -- after one chunk (200 rows and their accounts' first day), not 1000.
  v_read := pg_temp.providers_read();
  perform count(*) from subscription_page('lapsed', null, null, 10);
  v_read := pg_temp.providers_read() - v_read;
  if v_read > 600 then
    raise exception 'FAIL: a page of ten lapsed businesses read % businesses', v_read;
  end if;
  raise notice 'PASS: a status filter reads only the businesses that can have it, not every business';
end $$;
reset role;
reset enable_seqscan;
reset max_parallel_workers_per_gather;

rollback;
