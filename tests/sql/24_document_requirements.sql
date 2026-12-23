-- =====================================================================
-- «Verificado» means every required document is accepted (0068, slice 54a).
--
--   * document_requirements: everyone reads it, only an administrator
--     writes it, a scope is unique (NULLs included), and every write is
--     audited;
--   * a parceiro owes the general rows, its type's rows, and the rows of
--     every category it is in (its own, its active services'), ancestors
--     included; retired kinds owe nothing;
--   * documents_complete is derived and kept true when a document is
--     accepted, rejected, withdrawn or expires, when a requirement is
--     added or removed, a kind retired, the parceiro's category or
--     services change, or a category moves;
--   * nobody but the database writes documents_complete; nobody starts a
--     grace; only an administrator ends one;
--   * verified_badge is verified and (complete or grace), and visitors
--     read it but not the two facts behind it;
--   * an administrator cannot verify while a required kind is missing,
--     expired or only submitted; reinstating a suspended parceiro is exempt;
--   * provider_required_document_kinds() answers the owner and
--     administrators only; the internals are no one's to call.
--
-- Runs seedless, as the real anon and authenticated roles.
-- =====================================================================
\set ON_ERROR_STOP on
begin;

select tests_user('91540000-0000-0000-0000-000000000001', 'dona@g54a.ao',     'provider');
select tests_user('91540000-0000-0000-0000-000000000002', 'estranho@g54a.ao', 'provider');
select tests_user('91540000-0000-0000-0000-000000000009', 'admin@g54a.ao',    'admin');

-- The owner has a pending service (to verify) and a verified venue; the
-- stranger a verified service of their own. A category tree for the
-- category rules: Saúde > Clínicas, and a separate Transporte.
create temp table g54a on commit drop as
select tests_provider('91540000-0000-0000-0000-000000000001', 'service', 'g54a', false) as service_id,
       tests_provider('91540000-0000-0000-0000-000000000001', 'venue',   'g54a')        as venue_id,
       tests_provider('91540000-0000-0000-0000-000000000002', 'service', 'g54ax')       as other_id;
insert into categories (slug, name, default_supplier_type) values
  ('t-g54a-saude', 'Saúde g54a', 'service'),
  ('t-g54a-transporte', 'Transporte g54a', 'service');
insert into categories (slug, name, parent_id, default_supplier_type)
select 't-g54a-clinicas', 'Clínicas g54a', id, 'service' from categories where slug = 't-g54a-saude';
alter table g54a add column saude uuid, add column clinicas uuid, add column transporte uuid;
update g54a set saude      = (select id from categories where slug = 't-g54a-saude'),
                clinicas   = (select id from categories where slug = 't-g54a-clinicas'),
                transporte = (select id from categories where slug = 't-g54a-transporte');
insert into document_kinds (slug, name, sort_order) values ('t_g54a_licenca', 'Licença sanitária g54a', 90);
grant select on g54a to anon, authenticated, service_role;

-- Definer: the tests read the flag whatever role they run as; signed-in
-- users read it only through provider_document_flags() (asserted below).
create function pg_temp.g54a_complete(p uuid) returns boolean language sql security definer as
  $$ select documents_complete from providers where id = p $$;
-- Today in Luanda, as document_counts() reads it.
create function pg_temp.g54a_today() returns date language sql as
  $$ select (now() at time zone 'Africa/Luanda')::date $$;
create function pg_temp.g54a_doc(p uuid, k text, s text, until date default null) returns uuid language sql as $$
  insert into provider_documents (provider_id, kind, external_id, status, valid_until)
  values (p, k, p || '/' || k || '-' || gen_random_uuid() || '.pdf', s, until) returning id
$$;

-- ---- 1. the seed matches today's checklist -----------------------------------
do $$
begin
  if (select array_agg(kind || ':' || coalesce(supplier_type, '*') order by kind)
        from document_requirements where category_id is null)
     is distinct from array['commercial_registration:venue', 'identity:*', 'nif:*', 'space_rights:venue'] then
    raise exception 'FAIL: the seeded requirements are not today''s checklist: %',
      (select array_agg(kind || ':' || coalesce(supplier_type, '*') order by kind) from document_requirements);
  end if;
  if (select array_agg(k order by k) from provider_required_kinds((select service_id from g54a)) k)
       is distinct from array['identity', 'nif']
     or (select array_agg(k order by k) from provider_required_kinds((select venue_id from g54a)) k)
       is distinct from array['commercial_registration', 'identity', 'nif', 'space_rights'] then
    raise exception 'FAIL: a service owes identity and NIF, a venue those plus its two papers';
  end if;
  if pg_temp.g54a_complete((select service_id from g54a)) or pg_temp.g54a_complete((select venue_id from g54a)) then
    raise exception 'FAIL: a parceiro with no documents is complete';
  end if;
  raise notice 'PASS: the seeded requirements are today''s checklist, per type';
end $$;

-- ---- 2. grants and RLS on document_requirements, per role --------------------
do $$
begin
  if has_table_privilege('anon', 'document_requirements', 'insert')
     or has_table_privilege('anon', 'document_requirements', 'update')
     or has_table_privilege('anon', 'document_requirements', 'delete')
     or not has_table_privilege('anon', 'document_requirements', 'select') then
    raise exception 'FAIL: a visitor reads the requirements and writes nothing';
  end if;
  if has_column_privilege('anon', 'providers', 'documents_complete', 'select')
     or has_column_privilege('anon', 'providers', 'documents_grace', 'select')
     or not has_column_privilege('anon', 'providers', 'verified_badge', 'select') then
    raise exception 'FAIL: a visitor reads the badge, and not the facts behind it';
  end if;
  -- Signed-in users too: whether another business's papers are complete,
  -- or kept under grace, is not theirs to read (provider_document_flags()).
  if has_column_privilege('authenticated', 'providers', 'documents_complete', 'select')
     or has_column_privilege('authenticated', 'providers', 'documents_grace', 'select')
     or not has_column_privilege('authenticated', 'providers', 'verified_badge', 'select') then
    raise exception 'FAIL: a signed-in user reads the badge, and not the facts behind it';
  end if;
  -- Add and remove only: every change to what is asked has an audit row.
  if has_table_privilege('authenticated', 'document_requirements', 'update')
     or not has_table_privilege('authenticated', 'document_requirements', 'insert')
     or not has_table_privilege('authenticated', 'document_requirements', 'delete') then
    raise exception 'FAIL: signed-in users may update requirements, or not add and remove them';
  end if;
  raise notice 'PASS: grants: visitors and signed-in users read requirements and the badge only; no updates';
end $$;

set role anon;
select tests_logout();
do $$
begin
  if (select count(*) from document_requirements) < 4 then
    raise exception 'FAIL: a visitor cannot read what NGUEZA asks for';
  end if;
  begin
    insert into document_requirements (kind) values ('other');
    raise exception 'FAIL: a visitor added a requirement';
  exception when insufficient_privilege then null;
  end;
  begin
    perform provider_required_document_kinds((select service_id from g54a));
    raise exception 'FAIL: a visitor called provider_required_document_kinds()';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS: a visitor reads the requirements and changes none';
end $$;

set role authenticated;
select tests_login_as('91540000-0000-0000-0000-000000000002');
do $$
declare v_n int;
begin
  begin
    insert into document_requirements (kind) values ('other');
    raise exception 'FAIL: a parceiro added a requirement';
  exception when insufficient_privilege then null;
  end;
  begin
    update document_requirements set supplier_type = 'venue' where kind = 'nif';
    raise exception 'FAIL: a parceiro updated a requirement';
  exception when insufficient_privilege then null;
  end;
  -- RLS: no policy lets them, so nothing matches.
  delete from document_requirements where kind = 'identity';
  get diagnostics v_n = row_count;
  if v_n > 0
     or (select count(*) from document_requirements
          where kind in ('nif', 'identity') and category_id is null and supplier_type is null) <> 2 then
    raise exception 'FAIL: a parceiro changed or removed a requirement';
  end if;
  -- Another parceiro's required kinds are not theirs to read.
  if exists (select 1 from provider_required_document_kinds((select service_id from g54a))) then
    raise exception 'FAIL: a stranger reads another parceiro''s required kinds';
  end if;
  if (select count(*) from provider_required_document_kinds((select other_id from g54a))) <> 2 then
    raise exception 'FAIL: a parceiro cannot read their own required kinds';
  end if;
  -- The flags: their own, not another parceiro's, and not as a column.
  if exists (select 1 from provider_document_flags((select service_id from g54a)))
     or (select count(*) from provider_document_flags((select other_id from g54a))) <> 1 then
    raise exception 'FAIL: provider_document_flags() answers a stranger, or not the owner';
  end if;
  begin
    perform documents_grace from providers where id = (select venue_id from g54a);
    raise exception 'FAIL: a signed-in user reads another parceiro''s documents_grace';
  exception when insufficient_privilege then null;
  end;
  -- The preview of a new requirement is an administrator's.
  if (select (reach, losing) from document_requirement_preview('nif', null, null)) is distinct from (0, 0) then
    raise exception 'FAIL: a parceiro previews a requirement';
  end if;
  -- Nor may they call the internals.
  begin
    perform refresh_document_status(null);
    raise exception 'FAIL: a signed-in user ran refresh_document_status()';
  exception when insufficient_privilege then null;
  end;
  begin
    perform provider_missing_kinds((select other_id from g54a));
    raise exception 'FAIL: a signed-in user ran provider_missing_kinds()';
  exception when insufficient_privilege then null;
  end;
  begin
    perform refresh_expired_documents();
    raise exception 'FAIL: a signed-in user ran refresh_expired_documents()';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS: a parceiro reads requirements and their own owed kinds, and changes nothing';
end $$;

-- ---- 3. the owner cannot mark their own papers complete -----------------------
select tests_login_as('91540000-0000-0000-0000-000000000001');
do $$
begin
  begin
    update providers set documents_complete = true where id = (select service_id from g54a);
    raise exception 'FAIL: an owner marked their documents complete';
  exception when insufficient_privilege then null;
  end;
  begin
    update providers set documents_grace = true where id = (select venue_id from g54a);
    raise exception 'FAIL: an owner gave themselves a grace';
  exception when insufficient_privilege then null;
  end;
  begin
    update providers set verified_badge = true where id = (select venue_id from g54a);
    raise exception 'FAIL: an owner wrote the badge';
  exception when others then null;
  end;
  if (select count(*) from provider_required_document_kinds((select service_id from g54a))) <> 2 then
    raise exception 'FAIL: the owner cannot read what their parceiro owes';
  end if;
  raise notice 'PASS: an owner reads what they owe and writes none of the derived columns';
end $$;
-- The owner sends both papers: submitted is not complete.
insert into provider_documents (provider_id, kind, external_id)
select service_id, 'identity', service_id || '/bi.pdf' from g54a;
insert into provider_documents (provider_id, kind, external_id)
select service_id, 'nif', service_id || '/nif.pdf' from g54a;
reset role;

-- ---- 4. the floor under verifying --------------------------------------------
set role authenticated;
select tests_login_as('91540000-0000-0000-0000-000000000009');
update provider_documents set status = 'accepted', reviewed_at = now()
 where provider_id = (select service_id from g54a) and kind = 'identity';
do $$
begin
  if pg_temp.g54a_complete((select service_id from g54a)) then
    raise exception 'FAIL: one of two papers accepted is complete';
  end if;
  begin
    update providers set verification_status = 'verified', is_published = true where id = (select service_id from g54a);
    raise exception 'FAIL: an administrator verified with the NIF only submitted';
  exception when check_violation then
    if sqlerrm not like '%nif%' then raise exception 'FAIL: the refusal does not name the missing kind: %', sqlerrm; end if;
  end;
  raise notice 'PASS: an administrator cannot verify with a required paper not accepted, and is told which';
end $$;
-- Accepted, but already past its last valid day: still refused.
update provider_documents set status = 'accepted', reviewed_at = now(), valid_until = pg_temp.g54a_today() - 30
 where provider_id = (select service_id from g54a) and kind = 'nif';
do $$
begin
  if pg_temp.g54a_complete((select service_id from g54a)) then
    raise exception 'FAIL: an expired NIF counts';
  end if;
  begin
    update providers set verification_status = 'verified' where id = (select service_id from g54a);
    raise exception 'FAIL: an administrator verified with an expired NIF';
  exception when check_violation then null;
  end;
  raise notice 'PASS: an accepted paper past its last valid day does not count';
end $$;
update provider_documents set valid_until = pg_temp.g54a_today() + 365
 where provider_id = (select service_id from g54a) and kind = 'nif';
update providers set verification_status = 'verified', verified_at = now(), is_published = true
 where id = (select service_id from g54a);
do $$
begin
  if not (select p.verified_badge and f.documents_complete
             from providers p cross join lateral provider_document_flags(p.id) f
            where p.id = (select service_id from g54a)) then
    raise exception 'FAIL: every paper accepted and verified does not show the badge (as the administrator reads it)';
  end if;
  if not exists (select 1 from audit_log where target_type = 'provider' and target_id = (select service_id from g54a)
                  and after ? 'documents_complete' and actor_id = '91540000-0000-0000-0000-000000000009') then
    raise exception 'FAIL: becoming complete is not in the audit log under the administrator who accepted';
  end if;
  raise notice 'PASS: with every paper accepted and unexpired, verifying works and the badge shows';
end $$;

-- ---- 5. administrators manage requirements; the badge follows ---------------
-- Before asking for a paper, the administrator is shown how many it
-- reaches and how many would lose the badge: the same number the insert
-- then takes (tried in a subtransaction and undone).
do $$
declare v_reach int; v_losing int; v_before int; v_after int;
begin
  select reach, losing into v_reach, v_losing from document_requirement_preview('t_g54a_licenca', null, 'service');
  select count(*) into v_before from providers where verified_badge and supplier_type = 'service';
  begin
    insert into document_requirements (kind, supplier_type) values ('t_g54a_licenca', 'service');
    select count(*) into v_after from providers where verified_badge and supplier_type = 'service';
    raise exception 'undo';
  exception when raise_exception then null;
  end;
  if v_losing < 1 or v_losing <> v_before - v_after
     or v_reach <> (select count(*) from providers where supplier_type = 'service') then
    raise exception 'FAIL: the preview (reach %, losing %) is not what adding does (% lost of %)',
      v_reach, v_losing, v_before - v_after, v_before;
  end if;
  if (select losing from document_requirement_preview('identity', null, 'service')) <> 0 then
    raise exception 'FAIL: the preview counts parceiros who already hold the paper';
  end if;
  raise notice 'PASS: the preview of a new requirement counts its reach and the badges it would take';
end $$;
-- A category requirement for Saúde, which Clínicas sits under.
insert into document_requirements (kind, category_id, created_by)
select 't_g54a_licenca', saude, '91540000-0000-0000-0000-000000000009' from g54a;
do $$
begin
  if not exists (select 1 from audit_log where target_type = 'document_requirement'
                  and after ->> 'kind' = 't_g54a_licenca' and actor_id = '91540000-0000-0000-0000-000000000009') then
    raise exception 'FAIL: adding a requirement is not audited';
  end if;
  begin
    insert into document_requirements (kind, category_id) select 't_g54a_licenca', saude from g54a;
    raise exception 'FAIL: the same scope twice';
  exception when unique_violation then null;
  end;
  begin
    insert into document_requirements (kind) values ('identity');
    raise exception 'FAIL: the same general requirement twice (NULLs are one scope)';
  exception when unique_violation then null;
  end;
  begin
    insert into document_requirements (kind, supplier_type) values ('other', 'product');
    raise exception 'FAIL: a supplier type that does not exist';
  exception when check_violation then null;
  end;
  if not pg_temp.g54a_complete((select service_id from g54a)) then
    raise exception 'FAIL: a requirement for a category the parceiro is not in took its badge';
  end if;
  raise notice 'PASS: an administrator adds a requirement, audited, unique per scope';
end $$;
reset role;

-- The service offers something in Clínicas: it now owes the licence too.
insert into services (provider_id, category_id, name, price_mode, price_minor)
select service_id, clinicas, 'Consulta', 'exact', 1000000 from g54a;
do $$
begin
  if (select array_agg(k order by k) from provider_required_kinds((select service_id from g54a)) k)
       is distinct from array['identity', 'nif', 't_g54a_licenca'] then
    raise exception 'FAIL: an active service in a subcategory does not bring its ancestor''s requirement';
  end if;
  if (select verified_badge from providers where id = (select service_id from g54a)) then
    raise exception 'FAIL: the badge stayed with a newly required paper missing';
  end if;
  if (select verification_status from providers where id = (select service_id from g54a)) <> 'verified' then
    raise exception 'FAIL: a missing paper changed the listing''s verification';
  end if;
  raise notice 'PASS: a service in a covered category owes its paper; the badge goes, the listing stays';
end $$;

-- The service is retired: owed no more.
update services set is_active = false where provider_id = (select service_id from g54a);
do $$
begin
  if not (select verified_badge from providers where id = (select service_id from g54a)) then
    raise exception 'FAIL: retiring the service did not give the badge back';
  end if;
  raise notice 'PASS: an inactive service brings no requirement';
end $$;

-- The parceiro itself moves into Clínicas: owed again.
update providers set category_id = (select clinicas from g54a) where id = (select service_id from g54a);
do $$
begin
  if pg_temp.g54a_complete((select service_id from g54a)) then
    raise exception 'FAIL: moving into a covered category kept the parceiro complete';
  end if;
  raise notice 'PASS: the parceiro''s own category brings its requirements';
end $$;

-- Clínicas moves under Transporte: Saúde's requirement no longer reaches it.
update categories set parent_id = (select transporte from g54a) where id = (select clinicas from g54a);
do $$
begin
  if not pg_temp.g54a_complete((select service_id from g54a)) then
    raise exception 'FAIL: moving a category did not recompute who is beneath it';
  end if;
  raise notice 'PASS: moving a category recomputes the parceiros beneath it';
end $$;
update categories set parent_id = (select saude from g54a) where id = (select clinicas from g54a);

-- Accepting the licence completes it; retiring the kind, too; removing
-- the requirement, too.
do $$
begin
  if pg_temp.g54a_complete((select service_id from g54a)) then
    raise exception 'FAIL: moving the category back did not recompute';
  end if;
end $$;
update document_kinds set is_active = false where slug = 't_g54a_licenca';
do $$
begin
  if not pg_temp.g54a_complete((select service_id from g54a)) then
    raise exception 'FAIL: a retired kind is still owed';
  end if;
  raise notice 'PASS: a retired kind owes nothing';
end $$;
update document_kinds set is_active = true where slug = 't_g54a_licenca';
select pg_temp.g54a_doc(service_id, 't_g54a_licenca', 'accepted') from g54a;
do $$
begin
  if not pg_temp.g54a_complete((select service_id from g54a)) then
    raise exception 'FAIL: accepting the licence did not complete';
  end if;
  raise notice 'PASS: accepting the missing paper completes';
end $$;

-- A rejection of the only accepted NIF takes the badge.
update provider_documents set status = 'rejected'
 where provider_id = (select service_id from g54a) and kind = 'nif';
do $$
begin
  if pg_temp.g54a_complete((select service_id from g54a)) then
    raise exception 'FAIL: a rejected NIF still counts';
  end if;
  raise notice 'PASS: rejecting a required paper takes the badge';
end $$;
update provider_documents set status = 'accepted'
 where provider_id = (select service_id from g54a) and kind = 'nif';

-- Removing a requirement as an administrator recomputes, and is audited.
set role authenticated;
select tests_login_as('91540000-0000-0000-0000-000000000009');
delete from document_requirements where kind = 'space_rights';
do $$
begin
  if not exists (select 1 from audit_log where target_type = 'document_requirement'
                  and before ->> 'kind' = 'space_rights' and after = '{}'::jsonb) then
    raise exception 'FAIL: removing a requirement is not audited';
  end if;
  if (select array_agg(k order by k) from provider_required_document_kinds((select venue_id from g54a)) k)
       is distinct from array['commercial_registration', 'identity', 'nif'] then
    raise exception 'FAIL: the administrator does not read what the venue owes now';
  end if;
  raise notice 'PASS: removing a requirement is audited and the owed set follows';
end $$;
reset role;
insert into document_requirements (kind, supplier_type) values ('space_rights', 'venue');

-- ---- 6. expiry, through the scheduled job ------------------------------------
update provider_documents set valid_until = pg_temp.g54a_today()
 where provider_id = (select service_id from g54a) and kind = 'identity';
do $$
begin
  if not pg_temp.g54a_complete((select service_id from g54a)) then
    raise exception 'FAIL: a paper on its last valid day does not count';
  end if;
end $$;
-- Time passes: the row says yesterday, as the job would find it tomorrow.
alter table provider_documents disable trigger provider_documents_refresh_status;
update provider_documents set valid_until = pg_temp.g54a_today() - 1
 where provider_id = (select service_id from g54a) and kind = 'identity';
alter table provider_documents enable trigger provider_documents_refresh_status;
set role service_role;
do $$
declare v_n int;
begin
  v_n := refresh_expired_documents();
  if v_n <> 1 or pg_temp.g54a_complete((select service_id from g54a)) then
    raise exception 'FAIL: the job did not take the badge of a parceiro whose paper expired (changed %)', v_n;
  end if;
  if refresh_expired_documents() <> 0 then
    raise exception 'FAIL: the job is not idempotent';
  end if;
  raise notice 'PASS: the scheduled job takes the badge when a paper expires, once';
end $$;
reset role;

-- ---- 7. grace: kept until an administrator ends it -----------------------------
-- The stranger's service was verified before the rule with nothing (as the
-- migration finds such parceiros); the migration gives it grace.
update providers set documents_grace = true where id = (select other_id from g54a);
do $$
begin
  if not (select verified_badge from providers where id = (select other_id from g54a)) then
    raise exception 'FAIL: grace does not keep the badge';
  end if;
end $$;
set role authenticated;
select tests_login_as('91540000-0000-0000-0000-000000000002');
do $$
begin
  begin
    update providers set documents_grace = false where id = (select other_id from g54a);
    raise exception 'FAIL: an owner ended their own grace (or anything else on it)';
  exception when insufficient_privilege then null;
  end;
end $$;
select tests_login_as('91540000-0000-0000-0000-000000000009');
do $$
begin
  begin
    update providers set documents_grace = true where id = (select service_id from g54a);
    raise exception 'FAIL: an administrator started a grace';
  exception when insufficient_privilege then null;
  end;
  begin
    update providers set documents_complete = true where id = (select service_id from g54a);
    raise exception 'FAIL: an administrator marked papers complete';
  exception when insufficient_privilege then null;
  end;
  update providers set documents_grace = false where id = (select other_id from g54a);
  if (select verified_badge from providers where id = (select other_id from g54a))
     or (select verification_status from providers where id = (select other_id from g54a)) <> 'verified'
     or not (select is_published from providers where id = (select other_id from g54a)) then
    raise exception 'FAIL: ending the grace must take the badge and nothing else';
  end if;
  if not exists (select 1 from audit_log where target_type = 'provider' and target_id = (select other_id from g54a)
                  and before ->> 'documents_grace' = 'true' and actor_id = '91540000-0000-0000-0000-000000000009') then
    raise exception 'FAIL: ending a grace is not audited';
  end if;
  raise notice 'PASS: only an administrator ends a grace, nobody starts one, and it is audited';
end $$;
reset role;
-- A grace ends by itself when the papers become complete.
update providers set documents_grace = true where id = (select venue_id from g54a);
select pg_temp.g54a_doc(venue_id, k, 'accepted') from g54a, unnest(array['identity', 'nif', 'commercial_registration', 'space_rights']) k;
do $$
begin
  if (select documents_grace from providers where id = (select venue_id from g54a))
     or not (select documents_complete and verified_badge from providers where id = (select venue_id from g54a)) then
    raise exception 'FAIL: a grace did not end when the papers became complete';
  end if;
  raise notice 'PASS: a grace ends by itself once every paper is accepted';
end $$;

-- ---- 8. reinstating a suspended parceiro stays exempt ------------------------
update providers set verification_status = 'suspended', is_published = false where id = (select other_id from g54a);
set role authenticated;
select tests_login_as('91540000-0000-0000-0000-000000000009');
update providers set verification_status = 'verified', is_published = true where id = (select other_id from g54a);
do $$
begin
  if (select verification_status from providers where id = (select other_id from g54a)) <> 'verified'
     or (select verified_badge from providers where id = (select other_id from g54a)) then
    raise exception 'FAIL: reinstating must work without the papers, and without the badge';
  end if;
  raise notice 'PASS: reinstating a suspended parceiro is exempt from the floor, and shows no badge';
end $$;

-- ---- 9. visitors see the badge, not the facts ------------------------------------
set role anon;
select tests_logout();
do $$
begin
  if not (select verified_badge from providers where id = (select venue_id from g54a))
     or (select verified_badge from providers where id = (select other_id from g54a)) then
    raise exception 'FAIL: a visitor does not read the right badge';
  end if;
  begin
    perform documents_complete from providers limit 1;
    raise exception 'FAIL: a visitor reads documents_complete';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS: a visitor reads the badge only';
end $$;
reset role;

rollback;
