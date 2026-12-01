-- =====================================================================
-- Price units are rows (0050, slice 53).
--
-- services.price_unit references price_units; a supplier picks an active
-- unit; retiring one leaves the services priced in it, and their label,
-- intact. Runs seedless, as the real anon and authenticated roles.
-- =====================================================================
\set ON_ERROR_STOP on
begin;

select tests_user('91530000-0000-0000-0000-000000000001', 'dono@g53.ao',  'provider');
select tests_user('91530000-0000-0000-0000-000000000009', 'admin@g53.ao', 'admin');

create temp table g53 on commit drop as
select tests_provider('91530000-0000-0000-0000-000000000001', 'service', 'g53') as provider_id;
grant select on g53 to authenticated;

-- ---- 1. the four original units are rows, and the key holds --------------
do $$
declare v_n int;
begin
  select count(*) into v_n from price_units where slug in ('event', 'day', 'hour', 'person') and is_active;
  if v_n <> 4 then raise exception 'FAIL: % of the four original units are active rows', v_n; end if;
  if not (select counts_people from price_units where slug = 'person') then
    raise exception 'FAIL: "person" does not count people';
  end if;
  begin
    insert into services (provider_id, category_id, name, price_mode, price_minor, price_unit)
    select provider_id, (select category_id from providers where id = provider_id), 'X', 'exact', 100, 'galao'
      from g53;
    raise exception 'FAIL: a service was priced in a unit that does not exist';
  exception when foreign_key_violation then null;
  end;
  raise notice 'PASS: services.price_unit references price_units; the four original units are rows';
end $$;

-- ---- 2. visitors read every label, write none ---------------------------
set role anon;
select tests_logout();
do $$
declare v_n int;
begin
  select count(*) into v_n from price_units where not is_active;
  if v_n = 0 then raise exception 'FAIL: a visitor cannot read a retired unit''s label'; end if;
  begin
    insert into price_units (slug, label, plural) values ('galao', 'galão', 'galões');
    raise exception 'FAIL: a visitor created a price unit';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS: visitors read every unit (labels stay on old services), and write none';
end $$;
reset role;

-- ---- 3. a supplier picks an active unit; a retired one stays put -----------
set role authenticated;
select tests_login_as('91530000-0000-0000-0000-000000000001');
do $$
declare v_provider uuid := (select provider_id from g53);
        v_category uuid := (select category_id from providers where id = (select provider_id from g53));
        v_id uuid;
begin
  begin
    insert into price_units (slug, label, plural) values ('galao', 'galão', 'galões');
    raise exception 'FAIL: a supplier created a price unit';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into services (provider_id, category_id, name, price_mode, price_minor, price_unit)
    values (v_provider, v_category, 'Limpeza', 'exact', 100000, 'm2');
    raise exception 'FAIL: a supplier priced a service in a unit that is not offered';
  exception when check_violation then null;
  end;
  insert into services (provider_id, category_id, name, price_mode, price_minor, price_unit)
  values (v_provider, v_category, 'Dia inteiro', 'exact', 100000, 'day')
  returning id into v_id;
  perform set_config('tests.g53_service', v_id::text, true);
  raise notice 'PASS: a supplier prices in an active unit only';
end $$;
reset role;

update price_units set is_active = false where slug = 'day';

set role authenticated;
select tests_login_as('91530000-0000-0000-0000-000000000001');
do $$
declare v_n int;
begin
  update services set name = 'Dia inteiro (8h)' where id = current_setting('tests.g53_service')::uuid;
  get diagnostics v_n = row_count;
  if v_n <> 1 then raise exception 'FAIL: a service priced in a since-retired unit could not be edited'; end if;
  raise notice 'PASS: a service whose unit was retired later can still be edited';
end $$;
reset role;

-- ---- 4. an administrator manages units ---------------------------------
set role authenticated;
select tests_login_as('91530000-0000-0000-0000-000000000009');
do $$
begin
  begin
    update services set price_unit = 'galao' where id = current_setting('tests.g53_service')::uuid;
    raise exception 'FAIL: an administrator priced a service in a unit that does not exist';
  exception when check_violation then null;
  end;
  -- An administrator may use a retired unit, and the change is audited.
  update services set price_unit = 'm2' where id = current_setting('tests.g53_service')::uuid;
  if not exists (select 1 from audit_log where target_type = 'service'
                  and target_id = current_setting('tests.g53_service')::uuid
                  and after ->> 'price_unit' = 'm2') then
    raise exception 'FAIL: changing what a price is per left no audit row';
  end if;
  insert into price_units (slug, label, plural) values ('sessao', 'sessão', 'sessões');
  update price_units set is_active = true where slug = 'm2';
  raise notice 'PASS: an administrator adds and activates units';
end $$;
reset role;

rollback;
