-- =====================================================================
-- Reports are decided only through resolve_report() (0082), per role.
--
--   * reports has no UPDATE, DELETE or ALL policy left, and anon and
--     authenticated hold no UPDATE or DELETE on it (table or column);
--     service_role keeps both, for the daily purge;
--   * an administrator's direct UPDATE or DELETE of a report is refused
--     (42501) and changes nothing;
--   * the definer doors still work for an administrator: the queue reads,
--     resolve_report() dismisses, upholds and keeps, upholds and hides,
--     and restore_content() puts the hidden photograph back;
--   * everyone else is as before: a client files through file_report(),
--     reads their own report and no one else's, cannot decide or write
--     one; the supplier reported reads none and decides none; a visitor
--     reads none and writes none; service_role still purges.
--
-- Seedless, as the real roles, one transaction rolled back.
-- =====================================================================
\set ON_ERROR_STOP on
begin;

select tests_user('91820000-0000-0000-0000-000000000001', 'dona@g82.ao',    'provider');
select tests_user('91820000-0000-0000-0000-000000000002', 'cliente@g82.ao', 'client');
select tests_user('91820000-0000-0000-0000-000000000003', 'outro@g82.ao',   'client');
select tests_user('91820000-0000-0000-0000-000000000009', 'admin@g82.ao',   'admin');

do $$
declare
  v_pub uuid := tests_provider('91820000-0000-0000-0000-000000000001', 'venue', 'g82');
  v_m1 uuid;
begin
  insert into media (provider_id, kind, external_id) values (v_pub, 'image', v_pub::text || '/a') returning id into v_m1;
  insert into media (provider_id, kind, external_id) values (v_pub, 'image', v_pub::text || '/b');
  insert into reports (id, reporter_id, reporter_verified, target_type, target_id, reason) values
    ('91820000-0000-0000-00aa-000000000001', '91820000-0000-0000-0000-000000000002', true, 'provider', v_pub, 'wrong_info'),
    ('91820000-0000-0000-00aa-000000000002', '91820000-0000-0000-0000-000000000003', true, 'provider', v_pub, 'other'),
    ('91820000-0000-0000-00aa-000000000003', '91820000-0000-0000-0000-000000000003', true, 'media',    v_m1,  'offensive');
  perform set_config('tests.g82_pub', v_pub::text, false);
  perform set_config('tests.g82_m1', v_m1::text, false);
end $$;

-- ---- 1. the catalogue ---------------------------------------------------------
do $$
declare v_bad text;
begin
  -- Only a permissive policy opens a write path. The restrictive
  -- reports_active_account_* guards from 0081 grant nothing, and with no
  -- UPDATE or DELETE privilege left they never come into play.
  select string_agg(policyname || ':' || cmd, ', ') into v_bad
    from pg_policies where schemaname = 'public' and tablename = 'reports' and cmd in ('UPDATE', 'DELETE', 'ALL')
                       and permissive = 'PERMISSIVE';
  if v_bad is not null then
    raise exception 'FAIL: reports still has a write policy: %', v_bad;
  end if;
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'reports'
                                       and policyname = 'reports_admin_write') then
    raise exception 'FAIL: reports_admin_write is still there';
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'reports'
                                           and policyname = 'reports_admin_read' and cmd = 'SELECT') then
    raise exception 'FAIL: reports_admin_read went with it: the queue and the reporter read nothing';
  end if;

  select string_agg(r || ':' || p, ', ') into v_bad
    from unnest(array['anon', 'authenticated']) r
   cross join unnest(array['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p
   where has_table_privilege(r, 'public.reports', p)
      or (p in ('INSERT', 'UPDATE') and has_any_column_privilege(r, 'public.reports', p));
  if v_bad is not null then
    raise exception 'FAIL: a session role can write reports directly: %', v_bad;
  end if;
  if not has_table_privilege('authenticated', 'public.reports', 'SELECT') then
    raise exception 'FAIL: authenticated lost SELECT on reports';
  end if;
  if not (has_table_privilege('service_role', 'public.reports', 'UPDATE')
          and has_table_privilege('service_role', 'public.reports', 'DELETE')) then
    raise exception 'FAIL: service_role lost UPDATE or DELETE on reports (purge_report_data runs as it)';
  end if;

  -- Every function that writes reports runs as its owner.
  select string_agg(p.proname, ', ') into v_bad
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.prokind = 'f'
     and p.proname in ('file_report', 'confirm_report', 'resolve_report', 'purge_report_data')
     and not p.prosecdef;
  if v_bad is not null then
    raise exception 'FAIL: a function that writes reports is not SECURITY DEFINER: %', v_bad;
  end if;
  if exists (select 1 from pg_class where oid = 'public.reports'::regclass and relforcerowsecurity) then
    raise exception 'FAIL: reports forces row-level security: the definer functions would need a policy';
  end if;
  raise notice 'PASS: reports has no write policy, session roles no UPDATE or DELETE, service_role keeps both; every writer is SECURITY DEFINER';
end $$;

-- ---- 2. an administrator cannot write a report directly --------------------------
set local role authenticated;
select tests_login_as('91820000-0000-0000-0000-000000000009');
do $$
begin
  begin
    update reports set status = 'dismissed', resolved_by = auth.uid(), resolved_at = now()
     where id = '91820000-0000-0000-00aa-000000000001';
    raise exception 'FAIL: an administrator updated a report directly';
  exception when insufficient_privilege then null;
  end;
  begin
    update reports set resolution_note = 'g82' where id = '91820000-0000-0000-00aa-000000000001';
    raise exception 'FAIL: an administrator rewrote a report''s note directly';
  exception when insufficient_privilege then null;
  end;
  begin
    delete from reports where id = '91820000-0000-0000-00aa-000000000002';
    raise exception 'FAIL: an administrator deleted a report directly';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from reports where id = '91820000-0000-0000-00aa-000000000001' for update;
    raise exception 'FAIL: an administrator locked a report for update';
  exception when insufficient_privilege then null;
  end;
  if (select count(*) from reports where target_id in (current_setting('tests.g82_pub')::uuid, current_setting('tests.g82_m1')::uuid)
                                     and status = 'open' and resolution_note is null) <> 3 then
    raise exception 'FAIL: a refused direct write changed a report';
  end if;
  raise notice 'PASS: an administrator''s direct UPDATE, DELETE or row lock on reports is refused (42501) and changes nothing';
end $$;

-- ---- 3. the definer doors still work for an administrator -------------------------
do $$
declare v text; v_hide uuid;
begin
  if (select count(*) from reports where status in ('open', 'reviewing')
                                     and target_id in (current_setting('tests.g82_pub')::uuid, current_setting('tests.g82_m1')::uuid)) <> 3 then
    raise exception 'FAIL: the administrator''s queue does not read the open reports';
  end if;
  v := resolve_report('91820000-0000-0000-00aa-000000000001', 'dismissed', null, 'Sem fundamento');
  if v <> 'dismissed' then raise exception 'FAIL: dismissing answered %', v; end if;
  v := resolve_report('91820000-0000-0000-00aa-000000000002', 'upheld', false, null);
  if v <> 'kept' then raise exception 'FAIL: upholding and keeping answered %', v; end if;
  v := resolve_report('91820000-0000-0000-00aa-000000000003', 'upheld', true, null);
  if v <> 'hidden' then raise exception 'FAIL: upholding and hiding a photograph answered %', v; end if;
  v := resolve_report('91820000-0000-0000-00aa-000000000001', 'upheld', true, null);
  if v <> 'already_decided' then raise exception 'FAIL: a decided report was decided again (%)', v; end if;

  if (select status || '/' || coalesce(resolution_note, '-') || '/' || (resolved_by = auth.uid())::text
        from reports where id = '91820000-0000-0000-00aa-000000000001') <> 'dismissed/Sem fundamento/true' then
    raise exception 'FAIL: the dismissal was not recorded as decided';
  end if;
  if not exists (select 1 from audit_log where target_type = 'report'
                                         and target_id = '91820000-0000-0000-00aa-000000000002') then
    raise exception 'FAIL: deciding through resolve_report() left no audit row';
  end if;

  select id into v_hide from content_hides where target_id = current_setting('tests.g82_m1')::uuid and restored_at is null;
  if v_hide is null then raise exception 'FAIL: the hidden photograph has no record'; end if;
  v := restore_content(v_hide, null);
  if v <> 'restored' then raise exception 'FAIL: restoring answered %', v; end if;
  raise notice 'PASS: an administrator reads the queue, dismisses, keeps, hides and restores through the definer functions';
end $$;
reset role;

-- ---- 4. everyone else, as before -----------------------------------------------
-- The reporter files through file_report(), reads their own reports, and
-- writes none directly or through resolve_report().
set local role authenticated;
select tests_login_as('91820000-0000-0000-0000-000000000002');
do $$
declare v_n integer;
begin
  if file_report('provider', current_setting('tests.g82_pub')::uuid, 'offensive', null) <> 'filed' then
    raise exception 'FAIL: a client can no longer file a report';
  end if;
  if (select count(*) from reports) <> 2 or exists (select 1 from reports where reporter_id <> auth.uid()) then
    raise exception 'FAIL: the reporter reads % reports (expected their own 2)', (select count(*) from reports);
  end if;
  begin
    update reports set detail = 'mudei' where reporter_id = auth.uid();
    raise exception 'FAIL: the reporter rewrote their report directly';
  exception when insufficient_privilege then null;
  end;
  begin
    delete from reports where reporter_id = auth.uid();
    raise exception 'FAIL: the reporter deleted their report directly';
  exception when insufficient_privilege then null;
  end;
  begin
    perform resolve_report((select id from reports where reporter_id = auth.uid() and status = 'open' limit 1), 'dismissed', null, null);
    raise exception 'FAIL: the reporter decided a report';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS: a client files and reads their own reports, and cannot write or decide one';
end $$;

-- Another client reads none of them.
select tests_login_as('91820000-0000-0000-0000-000000000003');
do $$
begin
  if exists (select 1 from reports where reporter_id <> auth.uid()) then
    raise exception 'FAIL: a client reads someone else''s report';
  end if;
  raise notice 'PASS: a client reads no one else''s report';
end $$;

-- The supplier reported reads none and decides none.
select tests_login_as('91820000-0000-0000-0000-000000000001');
do $$
begin
  if exists (select 1 from reports) then
    raise exception 'FAIL: the supplier reads the reports about them';
  end if;
  begin
    update reports set status = 'dismissed' where target_id = current_setting('tests.g82_pub')::uuid;
    raise exception 'FAIL: the supplier updated a report directly';
  exception when insufficient_privilege then null;
  end;
  begin
    perform resolve_report('91820000-0000-0000-00aa-000000000002', 'dismissed', null, null);
    raise exception 'FAIL: the supplier decided a report';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS: the supplier reported reads no report and decides none';
end $$;
reset role;

-- A visitor reads none and writes none.
set local role anon;
select tests_logout();
do $$
begin
  if exists (select 1 from reports) then
    raise exception 'FAIL: a visitor reads reports';
  end if;
  begin
    update reports set status = 'dismissed';
    raise exception 'FAIL: a visitor updated reports';
  exception when insufficient_privilege then null;
  end;
  begin
    delete from reports;
    raise exception 'FAIL: a visitor deleted reports';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS: a visitor reads and writes no report';
end $$;
reset role;

-- The daily purge still runs as service_role.
set local role service_role;
do $$
begin
  perform purge_report_data(90);
  update reports set resolution_note = resolution_note where id = '91820000-0000-0000-00aa-000000000001';
  raise notice 'PASS: service_role still purges and updates reports';
end $$;
reset role;

rollback;
