-- =====================================================================
-- A supplier's private fields (0057, 0058, slice 55b).
--
--   * owner_id, email, social, verified_by and rejection_reason are not
--     readable as columns by anon or authenticated, by any route: no
--     table-level SELECT, no inherited one, no column grant;
--   * provider_private() returns them to the owner and to administrators,
--     and to nobody else; a visitor cannot even call it;
--   * provider_ids_by_email() (the console's search) answers administrators
--     only;
--   * owned_provider_ids() is exactly the caller's own suppliers,
--     unpublished ones included;
--   * what the painel, onboarding, the admin review and quote matching do
--     as the signed-in user still works with the columns closed;
--   * a review on a completed booking is still marked verified
--     (reviews_derive_verified read owner_id as the author before 0057).
--
-- Runs seedless, as the real anon and authenticated roles.
-- =====================================================================
\set ON_ERROR_STOP on
begin;

select tests_user('91558000-0000-0000-0000-000000000001', 'dona@g55b.ao',     'provider');
select tests_user('91558000-0000-0000-0000-000000000002', 'estranho@g55b.ao', 'client');
select tests_user('91558000-0000-0000-0000-000000000003', 'cliente@g55b.ao',  'client');
select tests_user('91558000-0000-0000-0000-000000000009', 'admin@g55b.ao',    'admin');

-- The owner has a published venue and an unpublished, rejected service;
-- the stranger has a published venue of their own.
create temp table g55b on commit drop as
select tests_provider('91558000-0000-0000-0000-000000000001', 'venue',   'g55b')          as published_id,
       tests_provider('91558000-0000-0000-0000-000000000001', 'service', 'g55b', false)   as hidden_id,
       tests_provider('91558000-0000-0000-0000-000000000002', 'venue',   'g55bx')         as other_id;
grant select on g55b to anon, authenticated;

update providers
   set email = 'dona@salao.ao', social = '{"instagram": "salao.g55b"}',
       verified_by = '91558000-0000-0000-0000-000000000009'
 where id = (select published_id from g55b);
-- Rejecting is an administrator's decision (0044's guard), so one makes it.
set role authenticated;
select tests_login_as('91558000-0000-0000-0000-000000000009');
update providers
   set verification_status = 'rejected', rejection_reason = 'Documento ilegível'
 where id = (select hidden_id from g55b);
reset role;

-- ---- 1. the grants ---------------------------------------------------------
do $$
declare v_bad text;
begin
  -- has_column_privilege counts a table-level grant, PUBLIC and inherited
  -- roles, so false here means no route at all.
  select string_agg(r || '.' || c, ', ') into v_bad
    from unnest(array['anon', 'authenticated']) r,
         unnest(array['owner_id', 'email', 'social', 'verified_by', 'rejection_reason']) c
   where has_column_privilege(r, 'providers', c, 'select');
  if v_bad is not null then raise exception 'FAIL: private providers columns readable by %', v_bad; end if;

  -- A column revoke under a table-level grant is a no-op: there must be none.
  if has_table_privilege('authenticated', 'providers', 'select')
     or has_table_privilege('anon', 'providers', 'select')
     or exists (select 1 from information_schema.role_table_grants
                 where table_schema = 'public' and table_name = 'providers'
                   and privilege_type = 'SELECT' and grantee in ('PUBLIC', 'anon', 'authenticated')) then
    raise exception 'FAIL: a table-level SELECT on providers reaches anon or authenticated';
  end if;
  if exists (select 1 from pg_auth_members m join pg_roles r on r.oid = m.member
              where r.rolname in ('anon', 'authenticated')) then
    raise exception 'FAIL: anon or authenticated inherits from another role; check its grants';
  end if;

  -- Writing them is still needed: registering sets owner_id, a decision
  -- sets verified_by and rejection_reason.
  if not has_column_privilege('authenticated', 'providers', 'owner_id', 'insert')
     or not has_column_privilege('authenticated', 'providers', 'rejection_reason', 'update')
     or not has_column_privilege('authenticated', 'providers', 'verified_by', 'update') then
    raise exception 'FAIL: authenticated lost a write the app needs';
  end if;

  if has_function_privilege('anon', 'provider_private(uuid)', 'execute') then
    raise exception 'FAIL: a visitor can call provider_private()';
  end if;
  raise notice 'PASS: the five private columns are readable by no end-user role, by any route';
end $$;

-- ---- 2. a visitor ------------------------------------------------------------
set role anon;
select tests_logout();
do $$
declare c text;
begin
  foreach c in array array['owner_id', 'email', 'social', 'verified_by', 'rejection_reason'] loop
    begin
      execute format('select %I from providers where id = $1', c) using (select published_id from g55b);
      raise exception 'FAIL: a visitor read providers.%', c;
    exception when insufficient_privilege then null;
    end;
  end loop;
  begin
    perform * from provider_private((select published_id from g55b));
    raise exception 'FAIL: a visitor called provider_private()';
  exception when insufficient_privilege then null;
  end;
  begin
    perform * from provider_ids_by_email('%');
    raise exception 'FAIL: a visitor called provider_ids_by_email()';
  exception when insufficient_privilege then null;
  end;
  if exists (select 1 from owned_provider_ids()) then
    raise exception 'FAIL: a visitor owns suppliers';
  end if;
  raise notice 'PASS: a visitor reads none of the five, and cannot call provider_private() or provider_ids_by_email()';
end $$;
reset role;

-- ---- 3. a signed-in stranger ---------------------------------------------------
set role authenticated;
select tests_login_as('91558000-0000-0000-0000-000000000002');
do $$
declare c text;
begin
  -- The published row is visible (providers_public_read); its private
  -- columns are not.
  if not exists (select 1 from providers where id = (select published_id from g55b)) then
    raise exception 'FAIL: fixture: the published supplier is not visible to a signed-in user';
  end if;
  foreach c in array array['owner_id', 'email', 'social', 'verified_by', 'rejection_reason'] loop
    begin
      execute format('select %I from providers where id = $1', c) using (select published_id from g55b);
      raise exception 'FAIL: a signed-in stranger read providers.%', c;
    exception when insufficient_privilege then null;
    end;
    -- Filtering on one is reading it.
    begin
      execute format('select 1 from providers where %I is not null', c);
      raise exception 'FAIL: a signed-in stranger filtered on providers.%', c;
    exception when insufficient_privilege then null;
    end;
  end loop;
  -- `select *` is refused outright, which is what PostgREST's default does.
  begin
    perform * from providers;
    raise exception 'FAIL: select * on providers worked for a signed-in user';
  exception when insufficient_privilege then null;
  end;
  if exists (select 1 from provider_private((select published_id from g55b)))
     or exists (select 1 from provider_private((select hidden_id from g55b))) then
    raise exception 'FAIL: provider_private() answered a stranger';
  end if;
  -- The console's email search answers administrators only.
  if exists (select 1 from provider_ids_by_email('%')) then
    raise exception 'FAIL: provider_ids_by_email() answered a stranger';
  end if;
  if (select array_agg(id) from owned_provider_ids() id) is distinct from array[(select other_id from g55b)] then
    raise exception 'FAIL: owned_provider_ids() is not exactly the stranger''s own supplier';
  end if;
  raise notice 'PASS: a signed-in stranger reads none of the five, by column or through provider_private()';
end $$;
reset role;

-- ---- 4. the owner ---------------------------------------------------------------
set role authenticated;
select tests_login_as('91558000-0000-0000-0000-000000000001');
do $$
declare
  v record;
  v_ids uuid[];
begin
  select * into v from provider_private((select published_id from g55b));
  if v.owner_id is distinct from '91558000-0000-0000-0000-000000000001'::uuid
     or v.email is distinct from 'dona@salao.ao'
     or v.social ->> 'instagram' is distinct from 'salao.g55b'
     or v.verified_by is distinct from '91558000-0000-0000-0000-000000000009'::uuid then
    raise exception 'FAIL: the owner does not get their own private fields: %', v;
  end if;
  if (select rejection_reason from provider_private((select hidden_id from g55b))) is distinct from 'Documento ilegível' then
    raise exception 'FAIL: the owner cannot read why their unpublished listing was rejected';
  end if;

  -- The painel's list (lib/painel.ts ownedProviders): both of theirs, the
  -- unpublished one included, and not the stranger's published one.
  select array_agg(p.id) into v_ids
    from providers p
   where p.id in (select owned_provider_ids());
  if cardinality(v_ids) <> 2
     or not (select published_id from g55b) = any (v_ids)
     or not (select hidden_id from g55b) = any (v_ids) then
    raise exception 'FAIL: the painel list is not exactly the owner''s suppliers: %', v_ids;
  end if;
  if (select pv.rejection_reason
        from providers p cross join lateral provider_private(p.id) pv
       where p.id = (select hidden_id from g55b)) is distinct from 'Documento ilegível' then
    raise exception 'FAIL: the painel cannot show the rejection reason';
  end if;

  -- The upload routes and service areas ask owns_provider().
  if not owns_provider((select published_id from g55b)) or owns_provider((select other_id from g55b)) then
    raise exception 'FAIL: owns_provider() does not answer for the owner';
  end if;
  raise notice 'PASS: the owner reads their own private fields and lists exactly their suppliers';
end $$;

-- Editing the profile (lib/onboarding.ts updateProvider) and submitting
-- for review (submitForVerification), as the panel does.
update providers set name = 'Salão da Dona', description = 'Renovado'
 where id = (select published_id from g55b);
update providers set verification_status = 'pending', rejection_reason = null
 where id = (select hidden_id from g55b) and verification_status in ('unverified', 'rejected');
-- And registering one more (createProvider), which writes owner_id.
insert into providers (owner_id, supplier_type, slug, name, category_id, location_id)
select '91558000-0000-0000-0000-000000000001', 'service', 't-g55b-novo', 'Novo (g55b)', category_id, location_id
  from providers where id = (select hidden_id from g55b)
returning id;
do $$
begin
  if (select name from providers where id = (select published_id from g55b)) is distinct from 'Salão da Dona' then
    raise exception 'FAIL: the owner cannot edit their own supplier';
  end if;
  if (select verification_status from providers where id = (select hidden_id from g55b)) is distinct from 'pending'
     or (select rejection_reason from provider_private((select hidden_id from g55b))) is not null then
    raise exception 'FAIL: the owner cannot resubmit a rejected supplier';
  end if;
  if (select count(*) from owned_provider_ids()) <> 3 then
    raise exception 'FAIL: a newly registered supplier is not among the owner''s own';
  end if;
  raise notice 'PASS: the owner edits, resubmits and registers with the columns closed';
end $$;
reset role;

-- The stranger's edit of someone else's supplier still changes nothing.
set role authenticated;
select tests_login_as('91558000-0000-0000-0000-000000000002');
update providers set name = 'Tomado' where id = (select published_id from g55b);
reset role;
do $$
begin
  if (select name from providers where id = (select published_id from g55b)) = 'Tomado' then
    raise exception 'FAIL: a stranger edited someone else''s supplier';
  end if;
end $$;

-- ---- 5. an administrator ------------------------------------------------------
-- Verifying needs an accepted document (0044).
insert into provider_documents (provider_id, kind, external_id, status)
select hidden_id, 'identity', hidden_id || '/bi.pdf', 'accepted' from g55b;
-- Verifying needs every required kind accepted (0068): a service owes the NIF too.
insert into provider_documents (provider_id, kind, external_id, status)
select hidden_id, 'nif', hidden_id || '/nif.pdf', 'accepted' from g55b;

set role authenticated;
select tests_login_as('91558000-0000-0000-0000-000000000009');
do $$
begin
  -- Administrators are authenticated too: the columns are closed to them.
  begin
    perform owner_id from providers limit 1;
    raise exception 'FAIL: an administrator read providers.owner_id as a column';
  exception when insufficient_privilege then null;
  end;
  if (select owner_id from provider_private((select other_id from g55b)))
       is distinct from '91558000-0000-0000-0000-000000000002'::uuid
     or (select owner_id from provider_private((select hidden_id from g55b)))
       is distinct from '91558000-0000-0000-0000-000000000001'::uuid then
    raise exception 'FAIL: an administrator does not get every supplier''s private fields';
  end if;
  if exists (select 1 from owned_provider_ids()) then
    raise exception 'FAIL: owned_provider_ids() gives an administrator suppliers they do not own';
  end if;
  -- The review page and queue (lib/admin.ts) join the owner's profile.
  if (select pr.email::text
        from providers p
        cross join lateral provider_private(p.id) pv
        join profiles pr on pr.id = pv.owner_id
       where p.id = (select hidden_id from g55b)) is distinct from 'dona@g55b.ao' then
    raise exception 'FAIL: the admin review page cannot name the owner';
  end if;
  -- The console's search by supplier email (lib/console.ts).
  if (select array_agg(id) from provider_ids_by_email('%dona@salao%') id)
       is distinct from array[(select published_id from g55b)] then
    raise exception 'FAIL: provider_ids_by_email() does not find a supplier by email for an administrator';
  end if;
  raise notice 'PASS: an administrator reads every supplier''s private fields through provider_private()';
end $$;
-- The decisions (verifyProvider, rejectProvider), as the administrator.
update providers
   set verification_status = 'verified', verified_at = now(), verified_by = auth.uid(),
       rejection_reason = null, is_published = true
 where id = (select hidden_id from g55b);
update providers
   set verification_status = 'rejected', rejection_reason = 'Fotografias de outro salão', is_published = false
 where id = (select other_id from g55b);
do $$
begin
  if (select verified_by from provider_private((select hidden_id from g55b)))
       is distinct from '91558000-0000-0000-0000-000000000009'::uuid
     or (select rejection_reason from provider_private((select other_id from g55b)))
       is distinct from 'Fotografias de outro salão' then
    raise exception 'FAIL: an administrator''s decision did not land';
  end if;
  raise notice 'PASS: an administrator verifies and rejects with the columns closed';
end $$;
reset role;

-- ---- 6. quote matching, as the supplier ------------------------------------
-- quote_requests_matching_supplier_read read providers.owner_id in its
-- subquery; with the column closed that read failed for every signed-in user.
set role authenticated;
select tests_login_as('91558000-0000-0000-0000-000000000003');
do $$
declare v_id uuid;
begin
  insert into quote_requests (client_id, category_id, location_id, description)
  select '91558000-0000-0000-0000-000000000003', category_id, location_id, 'Preciso de um salão (g55b)'
    from providers where id = (select published_id from g55b)
  returning id into v_id;
  perform set_config('tests.g55b_request', v_id::text, true);
end $$;
select tests_login_as('91558000-0000-0000-0000-000000000001');
do $$
begin
  if not exists (select 1 from quote_requests where id = current_setting('tests.g55b_request')::uuid) then
    raise exception 'FAIL: a matching supplier cannot read an open request';
  end if;
  raise notice 'PASS: a matching supplier reads an open request with owner_id closed';
end $$;
select tests_login_as('91558000-0000-0000-0000-000000000002');
do $$
begin
  if exists (select 1 from quote_requests where id = current_setting('tests.g55b_request')::uuid) then
    raise exception 'FAIL: a supplier outside the category read the request';
  end if;
  raise notice 'PASS: a supplier that does not match does not read it';
end $$;
reset role;

-- ---- 7. a verified review --------------------------------------------------
insert into bookings (provider_id, client_id, resource_id, status, starts_at, ends_at)
select p.id, '91558000-0000-0000-0000-000000000003', r.id, 'completed',
       now() - interval '10 days', now() - interval '9 days'
  from providers p join resources r on r.provider_id = p.id
 where p.id = (select published_id from g55b);

set role authenticated;
select tests_login_as('91558000-0000-0000-0000-000000000003');
insert into reviews (provider_id, author_id, booking_id, rating_overall, comment)
select (select published_id from g55b), auth.uid(), b.id, 5, 'Excelente'
  from bookings b
 where b.client_id = auth.uid() and b.provider_id = (select published_id from g55b);
do $$
begin
  if not (select is_verified from reviews
           where author_id = auth.uid() and provider_id = (select published_id from g55b)) then
    raise exception 'FAIL: a review on a completed booking is not verified';
  end if;
  raise notice 'PASS: a client reviews a completed booking, and it counts as verified';
end $$;
reset role;

rollback;
