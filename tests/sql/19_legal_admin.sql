-- =====================================================================
-- Legal documents written and published by administrators (0061,
-- slice 41b).
--
--   * drafts are invisible to visitors and to every non-administrator,
--     and who saved them comes from the session, not from the row;
--   * publish_legal_document() is the only way in: administrators with an
--     aal2 session only; it refuses a draft that is empty or still has a
--     [PLACEHOLDER], a date in the past, a repeated version; it writes
--     audit_log;
--   * a published version is immutable for every application role, the
--     service role included; a future effective date is not in force yet;
--   * the six kinds, and acceptance at supplier registration;
--   * the placeholder pattern matches lib/legal-markdown.ts on the same
--     examples as tests/unit/legal-placeholders.test.ts.
--
-- Runs seedless (the 0042 placeholder versions exist; no drafts), as the
-- real anon, authenticated and service_role roles.
-- =====================================================================
\set ON_ERROR_STOP on
begin;

select tests_user('91941000-0000-0000-0000-000000000001', 'cliente@g41b.ao', 'client');
select tests_user('91941000-0000-0000-0000-000000000009', 'admin@g41b.ao',   'admin');

-- ---- 1. grants and the way in -------------------------------------------------
do $$
declare v_bad text;
begin
  select string_agg(r || ':' || p, ', ') into v_bad
    from unnest(array['anon', 'authenticated', 'service_role']) r,
         unnest(array['insert', 'update', 'delete', 'truncate']) p
   where has_table_privilege(r, 'legal_documents', p);
  if v_bad is not null then raise exception 'FAIL: legal_documents writable by %', v_bad; end if;

  if exists (select 1 from pg_policy where polrelid = 'legal_documents'::regclass and polcmd <> 'r') then
    raise exception 'FAIL: legal_documents has a write policy; publishing must go through the function';
  end if;
  if has_table_privilege('anon', 'legal_drafts', 'select') or has_table_privilege('anon', 'legal_drafts', 'insert') then
    raise exception 'FAIL: a visitor holds a privilege on legal_drafts';
  end if;
  if has_table_privilege('authenticated', 'legal_drafts', 'delete') then
    raise exception 'FAIL: a draft can be deleted';
  end if;
  if has_function_privilege('anon', 'publish_legal_document(text, text, timestamptz)', 'execute') then
    raise exception 'FAIL: a visitor can call publish_legal_document()';
  end if;
  if not (select relrowsecurity from pg_class where oid = 'legal_drafts'::regclass) then
    raise exception 'FAIL: RLS is off on legal_drafts';
  end if;
  raise notice 'PASS: legal_documents is written by publish_legal_document() alone; drafts are closed to visitors';
end $$;

-- ---- 2. the placeholder pattern -------------------------------------------------
do $$
begin
  if legal_placeholders('NIF [NIF], prazo [PRAZO: CONTA FECHADA]') <> array['[NIF]', '[PRAZO: CONTA FECHADA]']
     or legal_placeholders('as (typeof X)[number] and a[0]') <> '{}'
     or legal_placeholders('[Termos](/termos) e [privacidade@ngueza.co.ao](mailto:privacidade@ngueza.co.ao)') <> '{}'
     or legal_placeholders('[DENOMINAÇÃO SOCIAL] e [NIF], outra vez [NIF]') <> array['[DENOMINAÇÃO SOCIAL]', '[NIF]']
     or legal_placeholders(E'[AB\nC]') <> '{}' then
    raise exception 'FAIL: legal_placeholders() disagrees with lib/legal-markdown.ts';
  end if;
  raise notice 'PASS: the database finds the same placeholders as the app';
end $$;

-- ---- 3. a visitor ----------------------------------------------------------------
set role anon;
select tests_logout();
do $$
begin
  begin
    perform 1 from legal_drafts;
    raise exception 'FAIL: a visitor read legal_drafts';
  exception when insufficient_privilege then null;
  end;
  begin
    perform publish_legal_document('terms', 'v-anon');
    raise exception 'FAIL: a visitor called publish_legal_document()';
  exception when insufficient_privilege then null;
  end;
  if (select count(*) from legal_current) <> 3 then
    raise exception 'FAIL: a visitor should see the three 0042 versions in force';
  end if;
  raise notice 'PASS: a visitor reads what is in force, and no draft';
end $$;
reset role;

-- ---- 4. an administrator writes drafts (aal1 is enough for that) ---------------
set role authenticated;
select tests_login_as_aal('91941000-0000-0000-0000-000000000009', 'aal1');
insert into legal_drafts (kind, title, body, updated_by) values
  ('terms',          'Termos de Utilização', E'## 1. Quem somos\n\nGerida por **[DENOMINAÇÃO SOCIAL]**, NIF [NIF].',
                     '91941000-0000-0000-0000-000000000001'),
  ('cookies',        'Política de Cookies',  E'Usamos poucos cookies.\n\n| Cookie | Duração |\n| --- | --- |\n| ngz_at | 1 hora |', null),
  ('supplier_terms', 'Condições para Fornecedores', E'Condições.', null),
  ('privacy',        '', '', null);
do $$
begin
  if (select count(*) from legal_drafts) <> 4 then
    raise exception 'FAIL: an administrator cannot read the drafts they wrote';
  end if;
  if exists (select 1 from legal_drafts where updated_by is distinct from '91941000-0000-0000-0000-000000000009') then
    raise exception 'FAIL: updated_by came from the row, not from the session';
  end if;
  update legal_drafts set body = body || E'\n\nMais.' where kind = 'cookies';
  if not found then raise exception 'FAIL: an administrator cannot update a draft'; end if;
  -- Re-attributing a draft without touching its text does nothing.
  update legal_drafts set updated_by = '91941000-0000-0000-0000-000000000001' where kind = 'cookies';
  if (select updated_by from legal_drafts where kind = 'cookies') <> '91941000-0000-0000-0000-000000000009' then
    raise exception 'FAIL: a draft was attributed to someone who did not write it';
  end if;

  begin
    perform publish_legal_document('cookies', 'v-aal1');
    raise exception 'FAIL: an aal1 administrator published';
  exception when insufficient_privilege then
    declare v_constraint text;
    begin
      get stacked diagnostics v_constraint = constraint_name;
      if v_constraint <> 'legal_publish_needs_aal2' then
        raise exception 'FAIL: aal1 refused, but not for the second factor (%)', v_constraint;
      end if;
    end;
  end;
  begin
    insert into legal_documents (kind, version, url, title, body) values ('cookies', 'v-direct', '/cookies', 'X', 'Y');
    raise exception 'FAIL: an administrator inserted into legal_documents directly';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS: an administrator drafts; an aal1 session cannot publish, by any route';
end $$;
reset role;

-- ---- 5. a client --------------------------------------------------------------
set role authenticated;
select tests_login_as_aal('91941000-0000-0000-0000-000000000001', 'aal2');
do $$
begin
  if exists (select 1 from legal_drafts) then
    raise exception 'FAIL: a client reads legal drafts';
  end if;
  update legal_drafts set body = 'sabotado';
  if found then raise exception 'FAIL: a client changed a draft'; end if;
  begin
    insert into legal_drafts (kind, title, body) values ('content_rules', 'X', 'Y');
    raise exception 'FAIL: a client wrote a draft';
  exception when insufficient_privilege then null;
  end;
  begin
    perform publish_legal_document('cookies', 'v-cliente');
    raise exception 'FAIL: a client (even with aal2) published';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS: a client neither reads, writes nor publishes legal drafts';
end $$;
reset role;

-- ---- 6. an administrator with a verified session publishes --------------------
set role authenticated;
select tests_login_as_aal('91941000-0000-0000-0000-000000000009', 'aal2');
do $$
declare
  v_constraint text;
  v_id uuid;
  v_future uuid;
  v_audit audit_log%rowtype;
begin
  -- Refusals, each under its own name.
  begin
    perform publish_legal_document('terms', 'v1');
    raise exception 'FAIL: a draft with placeholders was published';
  exception when check_violation then
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint <> 'legal_publish_placeholder' then raise exception 'FAIL: placeholder refused as %', v_constraint; end if;
  end;
  begin
    perform publish_legal_document('privacy', 'v1');
    raise exception 'FAIL: an empty draft was published';
  exception when check_violation then
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint <> 'legal_publish_empty' then raise exception 'FAIL: empty refused as %', v_constraint; end if;
  end;
  begin
    perform publish_legal_document('content_rules', 'v1');
    raise exception 'FAIL: a kind with no draft was published';
  exception when check_violation then
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint <> 'legal_publish_empty' then raise exception 'FAIL: no draft refused as %', v_constraint; end if;
  end;
  begin
    perform publish_legal_document('cookies', 'v1', now() - interval '1 day');
    raise exception 'FAIL: a version was backdated';
  exception when check_violation then
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint <> 'legal_publish_backdated' then raise exception 'FAIL: backdating refused as %', v_constraint; end if;
  end;
  begin
    perform publish_legal_document('cookies', '   ');
    raise exception 'FAIL: a version without a label was published';
  exception when check_violation then
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint <> 'legal_publish_version' then raise exception 'FAIL: blank version refused as %', v_constraint; end if;
  end;
  if exists (select 1 from legal_documents where kind in ('terms', 'privacy', 'content_rules', 'cookies') and version <> 'provisorio-2026-11') then
    raise exception 'FAIL: a refused publication left a row behind';
  end if;

  -- Published now: in force at once, with the draft's text, attributed.
  v_id := publish_legal_document('cookies', '2026-12');
  if (select id from legal_current where kind = 'cookies') is distinct from v_id then
    raise exception 'FAIL: the version published now is not the one in force';
  end if;
  if not exists (select 1 from legal_documents
                  where id = v_id and url = '/cookies' and title = 'Política de Cookies'
                    and body like 'Usamos poucos cookies.%Mais.'
                    and published_by = '91941000-0000-0000-0000-000000000009') then
    raise exception 'FAIL: the published row does not hold the draft, its page and its publisher';
  end if;
  select * into v_audit from audit_log where target_type = 'legal_document' and target_id = v_id;
  if v_audit.id is null or v_audit.actor_id <> '91941000-0000-0000-0000-000000000009'
     or v_audit.after ->> 'version' <> '2026-12' or v_audit.after ->> 'kind' <> 'cookies'
     or v_audit.after ? 'body' then
    raise exception 'FAIL: the publication is not in audit_log as expected (%)', row_to_json(v_audit);
  end if;

  -- The same label twice is refused by the unique key.
  begin
    perform publish_legal_document('cookies', '2026-12');
    raise exception 'FAIL: a version label was reused';
  exception when unique_violation then null;
  end;

  -- Scheduled: stored, announced, not in force.
  v_future := publish_legal_document('supplier_terms', '2027-01', now() + interval '30 days');
  if exists (select 1 from legal_current where id = v_future) then
    raise exception 'FAIL: a version with a future date is already in force';
  end if;
  if (select published_at from legal_documents where id = v_future) <> now() + interval '30 days' then
    raise exception 'FAIL: the effective date was not kept';
  end if;

  -- Immutable, for the administrator who published it.
  begin
    update legal_documents set body = 'reescrito' where id = v_id;
    raise exception 'FAIL: an administrator rewrote a published version';
  exception when insufficient_privilege then null;
  end;
  begin
    delete from legal_documents where id = v_id;
    raise exception 'FAIL: an administrator deleted a published version';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS: an aal2 administrator publishes, scheduled or now; refusals are named; nothing is rewritten';
end $$;
reset role;

-- ---- 7. the service role cannot write or publish either ------------------------
set role service_role;
select tests_logout();
do $$
begin
  begin
    update legal_documents set body = 'x' where kind = 'cookies';
    raise exception 'FAIL: the service role rewrote a legal document';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into legal_documents (kind, version, url) values ('terms', 'v-sistema', '/termos');
    raise exception 'FAIL: the service role published by insert';
  exception when insufficient_privilege then null;
  end;
  begin
    delete from legal_documents where kind = 'terms';
    raise exception 'FAIL: the service role deleted a legal document';
  exception when insufficient_privilege then null;
  end;
  begin
    perform publish_legal_document('cookies', 'v-sistema');
    raise exception 'FAIL: the service role published';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS: the service role neither writes nor publishes legal documents';
end $$;
reset role;

-- ---- 8. acceptance at supplier registration -------------------------------------
-- supplier_terms is scheduled, not in force: nothing to accept yet.
set role authenticated;
select tests_login_as('91941000-0000-0000-0000-000000000001');
do $$
begin
  begin
    insert into legal_acceptances (profile_id, document_id, context)
    select auth.uid(), id, 'supplier_signup' from legal_documents where kind = 'supplier_terms';
    raise exception 'FAIL: a version not yet in force was accepted';
  exception when insufficient_privilege then null;
  end;
  -- The cookies version in force can be acknowledged, and the context exists.
  insert into legal_acceptances (profile_id, document_id, context)
  select auth.uid(), id, 'supplier_signup' from legal_current where kind = 'cookies';
  begin
    insert into legal_acceptances (profile_id, document_id, context)
    select auth.uid(), id, 'marketing' from legal_current where kind = 'cookies';
    raise exception 'FAIL: an unknown acceptance context was stored';
  exception when check_violation then null;
  end;
  raise notice 'PASS: supplier_signup is a context; only versions in force are accepted';
end $$;
reset role;

-- ---- 9. the six kinds, and erasing a publisher -----------------------------------
do $$
begin
  begin
    insert into legal_documents (kind, version, url) values ('newsletter', 'x', '/x');
    raise exception 'FAIL: a seventh kind was accepted';
  exception when check_violation then null;
  end;
  begin
    insert into legal_documents (kind, version, url, title) values ('terms', 'meio', '/termos', 'Só título');
    raise exception 'FAIL: a version with a title and no text was accepted';
  exception when check_violation then null;
  end;
  -- Erasing the administrator keeps every version, without the name.
  delete from profiles where id = '91941000-0000-0000-0000-000000000009';
  delete from auth.users where id = '91941000-0000-0000-0000-000000000009';
  if (select count(*) from legal_documents where version in ('2026-12', '2027-01')) <> 2 then
    raise exception 'FAIL: erasing a publisher lost a version';
  end if;
  if exists (select 1 from legal_documents where published_by is not null) then
    raise exception 'FAIL: erasing a publisher kept their id on a version';
  end if;
  if exists (select 1 from legal_drafts where updated_by is not null) then
    raise exception 'FAIL: erasing a publisher kept their id on a draft';
  end if;
  raise notice 'PASS: six kinds; a version is title and text or neither; a publisher can be erased';
end $$;

rollback;
