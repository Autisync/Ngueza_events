-- =====================================================================
-- Offering defaults per category (0080, slice 59d).
--
--   * categories has default_service_place, default_duration_minutes and
--     default_price_unit, nullable, with the checks of the services
--     columns they pre-fill (place, duration) and a reference to
--     price_units;
--   * category_offering_defaults() takes each from the category or its
--     nearest ancestor that has one, column by column; unknown reads as
--     nulls; it is INVOKER with a fixed search_path, so a visitor does not
--     inherit from an ancestor RLS hides, and an administrator does;
--   * only administrators write them: a parceiro's update matches nothing,
--     a visitor's is refused; an administrator's lands and is audited;
--   * visitors read them, through the table and through the function.
--
-- Runs seedless, as the real anon and authenticated roles. The seed's
-- "only nulls, re-runnable, opens nothing" is tests/migration-0080.sh.
-- =====================================================================
\set ON_ERROR_STOP on
begin;

select tests_user('91800000-0000-0000-0000-000000000001', 'parceiro@g80.ao', 'provider');
select tests_user('91800000-0000-0000-0000-000000000009', 'admin@g80.ao',    'admin');
select tests_provider('91800000-0000-0000-0000-000000000001', 'service', 'g80');

-- A vertical with a middle node and two leaves, and a closed vertical
-- whose root alone has values.
insert into categories (id, parent_id, slug, name, default_supplier_type, is_active,
                        default_service_place, default_duration_minutes, default_price_unit) values
  ('92800000-0000-0000-0000-000000000001', null, 'g80-casa', 'Casa (g80)', 'either', true, 'at_client', 60, 'hour'),
  ('92800000-0000-0000-0000-000000000002', '92800000-0000-0000-0000-000000000001', 'g80-limpeza', 'Limpeza (g80)', 'service', true, null, 180, null),
  ('92800000-0000-0000-0000-000000000003', '92800000-0000-0000-0000-000000000002', 'g80-vidros', 'Vidros (g80)', 'service', true, null, null, 'day'),
  ('92800000-0000-0000-0000-000000000004', '92800000-0000-0000-0000-000000000001', 'g80-pintura', 'Pintura (g80)', 'service', true, null, null, null),
  ('92800000-0000-0000-0000-000000000005', null, 'g80-fechada', 'Fechada (g80)', 'either', false, 'remote', 45, 'event'),
  ('92800000-0000-0000-0000-000000000006', '92800000-0000-0000-0000-000000000005', 'g80-aberta', 'Aberta (g80)', 'service', true, null, null, null);

-- What a test needs to see: the SQLSTATE and the constraint name.
create or replace function pg_temp.refusal(p_sql text) returns text language plpgsql as $$
declare v_state text; v_name text;
begin
  execute p_sql;
  return 'ok';
exception when others then
  get stacked diagnostics v_state = returned_sqlstate, v_name = constraint_name;
  return v_state || ':' || coalesce(nullif(v_name, ''), '-');
end $$;

-- ---- 1. the columns and their checks ----------------------------------------
do $$
declare v_cat constant uuid := '92800000-0000-0000-0000-000000000004';
begin
  if (select count(*) from information_schema.columns
       where table_schema = 'public' and table_name = 'categories' and is_nullable = 'YES'
         and column_default is null
         and (column_name, data_type) in (('default_service_place', 'text'),
                                          ('default_duration_minutes', 'integer'),
                                          ('default_price_unit', 'text'))) <> 3 then
    raise exception 'FAIL: categories lacks the three nullable default columns, with their types';
  end if;
  -- Existing rows (tests_provider's category) read null, all three.
  if exists (select 1 from categories c join providers p on p.category_id = c.id
              where p.slug = 't-g80-service'
                and (c.default_service_place is not null or c.default_duration_minutes is not null
                     or c.default_price_unit is not null)) then
    raise exception 'FAIL: a category made without defaults does not read null';
  end if;
  if pg_temp.refusal(format('update categories set default_service_place = %L where id = %L', 'home', v_cat)) <> '23514:categories_default_service_place'
     or pg_temp.refusal(format('update categories set default_duration_minutes = 7 where id = %L', v_cat)) <> '23514:categories_default_duration_minutes'
     or pg_temp.refusal(format('update categories set default_duration_minutes = 0 where id = %L', v_cat)) <> '23514:categories_default_duration_minutes'
     or pg_temp.refusal(format('update categories set default_duration_minutes = 725 where id = %L', v_cat)) <> '23514:categories_default_duration_minutes'
     or pg_temp.refusal(format('update categories set default_price_unit = %L where id = %L', 'nao-existe', v_cat)) <> '23503:categories_default_price_unit_fkey' then
    raise exception 'FAIL: a default outside the services rules was accepted, or refused under another name';
  end if;
  if pg_temp.refusal(format('update categories set default_service_place = %L, default_duration_minutes = 720, default_price_unit = %L where id = %L',
                            'remote', 'aula', v_cat)) <> 'ok' then
    raise exception 'FAIL: valid defaults (an inactive unit included) were refused';
  end if;
  update categories set default_service_place = null, default_duration_minutes = null, default_price_unit = null where id = v_cat;
  raise notice 'PASS: three nullable default columns, with the checks of the columns they pre-fill';
end $$;

-- ---- 2. inherited from the nearest ancestor, column by column ---------------
do $$
declare r record;
begin
  -- Vidros: its own unit; duration from Limpeza; place from Casa.
  select * into r from category_offering_defaults('92800000-0000-0000-0000-000000000003');
  if (r.service_place, r.duration_minutes, r.price_unit) is distinct from ('at_client'::text, 180, 'day'::text) then
    raise exception 'FAIL: Vidros reads %, not (at_client, 180, day)', r;
  end if;
  -- Limpeza: its own duration, the rest from Casa.
  select * into r from category_offering_defaults('92800000-0000-0000-0000-000000000002');
  if (r.service_place, r.duration_minutes, r.price_unit) is distinct from ('at_client'::text, 180, 'hour'::text) then
    raise exception 'FAIL: Limpeza reads %, not (at_client, 180, hour)', r;
  end if;
  -- Pintura: everything from Casa.
  select * into r from category_offering_defaults('92800000-0000-0000-0000-000000000004');
  if (r.service_place, r.duration_minutes, r.price_unit) is distinct from ('at_client'::text, 60, 'hour'::text) then
    raise exception 'FAIL: Pintura reads %, not Casa''s (at_client, 60, hour)', r;
  end if;
  -- Unknown: one row of nulls, never no row and never an error.
  if (select count(*) from category_offering_defaults(gen_random_uuid())) <> 1
     or exists (select 1 from category_offering_defaults(gen_random_uuid())
                 where service_place is not null or duration_minutes is not null or price_unit is not null) then
    raise exception 'FAIL: an unknown category does not read as one row of nulls';
  end if;
  -- An administrator's value on a leaf wins over the parent's at once.
  update categories set default_duration_minutes = 90 where id = '92800000-0000-0000-0000-000000000004';
  if (select duration_minutes from category_offering_defaults('92800000-0000-0000-0000-000000000004')) <> 90 then
    raise exception 'FAIL: a leaf''s own duration does not win over its parent''s';
  end if;
  update categories set default_duration_minutes = null where id = '92800000-0000-0000-0000-000000000004';
  raise notice 'PASS: each default comes from the category or its nearest ancestor, column by column';
end $$;

-- ---- 3. INVOKER, fixed search_path, granted to every role -------------------
do $$
begin
  if (select prosecdef from pg_proc where oid = 'category_offering_defaults(uuid)'::regprocedure)
     or not coalesce((select proconfig::text like '%search_path=public%' from pg_proc
                       where oid = 'category_offering_defaults(uuid)'::regprocedure), false) then
    raise exception 'FAIL: category_offering_defaults() is a definer, or has no fixed search_path';
  end if;
  if not (has_function_privilege('anon', 'category_offering_defaults(uuid)', 'execute')
          and has_function_privilege('authenticated', 'category_offering_defaults(uuid)', 'execute')
          and has_function_privilege('service_role', 'category_offering_defaults(uuid)', 'execute')) then
    raise exception 'FAIL: category_offering_defaults() is not callable by every role';
  end if;
  raise notice 'PASS: category_offering_defaults() runs as the caller, with a fixed search_path, for every role';
end $$;

-- ---- 4. visitors read them, through RLS ---------------------------------------
set role anon;
select tests_logout();
do $$
declare r record;
begin
  if (select default_duration_minutes from categories where id = '92800000-0000-0000-0000-000000000002') is distinct from 180 then
    raise exception 'FAIL: a visitor cannot read an open category''s default';
  end if;
  select * into r from category_offering_defaults('92800000-0000-0000-0000-000000000003');
  if (r.service_place, r.duration_minutes, r.price_unit) is distinct from ('at_client'::text, 180, 'day'::text) then
    raise exception 'FAIL: a visitor reads % for Vidros', r;
  end if;
  -- Under a closed root the visitor sees neither the root nor its values:
  -- RLS hides them, and INVOKER means the function does not either.
  select * into r from category_offering_defaults('92800000-0000-0000-0000-000000000006');
  if r.service_place is not null or r.duration_minutes is not null or r.price_unit is not null then
    raise exception 'FAIL: a visitor inherited % from a closed vertical', r;
  end if;
  if exists (select 1 from categories where id = '92800000-0000-0000-0000-000000000005') then
    raise exception 'FAIL: a visitor reads a closed vertical';
  end if;
  raise notice 'PASS: a visitor reads open defaults, and inherits nothing from a closed vertical';
end $$;

-- A visitor writes nothing.
do $$
begin
  if pg_temp.refusal($q$update categories set default_duration_minutes = 30 where id = '92800000-0000-0000-0000-000000000004'$q$) <> '42501:-' then
    raise exception 'FAIL: a visitor could update a category';
  end if;
  raise notice 'PASS: a visitor cannot set a category''s defaults';
end $$;
reset role;

-- ---- 5. only administrators write them, and it is audited -------------------
create temp table g80_mark on commit drop as select coalesce(max(id), 0) as id from audit_log;
grant select on g80_mark to authenticated;

-- The parceiro's update matches nothing (categories_admin_write).
set role authenticated;
select tests_login_as('91800000-0000-0000-0000-000000000001');
update categories set default_service_place = 'remote', default_duration_minutes = 30, default_price_unit = 'day'
 where id = '92800000-0000-0000-0000-000000000004';
update categories set default_price_unit = 'day'
 where id = (select category_id from providers where slug = 't-g80-service');
-- The administrator's lands.
select tests_login_as('91800000-0000-0000-0000-000000000009');
update categories set default_service_place = 'at_provider', default_duration_minutes = 30, default_price_unit = 'person'
 where id = '92800000-0000-0000-0000-000000000004';
-- And reads the closed vertical's values through the function (RLS lets
-- an administrator see a closed category).
create temp table g80_admin_read on commit drop as
select * from category_offering_defaults('92800000-0000-0000-0000-000000000006');
reset role;

do $$
declare r record;
begin
  select default_service_place, default_duration_minutes, default_price_unit into r
    from categories where id = '92800000-0000-0000-0000-000000000004';
  if (r.default_service_place, r.default_duration_minutes, r.default_price_unit)
     is distinct from ('at_provider'::text, 30, 'person'::text) then
    raise exception 'FAIL: the administrator''s defaults did not land, or the parceiro''s did: %', r;
  end if;
  if exists (select 1 from categories c join providers p on p.category_id = c.id
              where p.slug = 't-g80-service' and c.default_price_unit is not null) then
    raise exception 'FAIL: a parceiro set the default unit of its own category';
  end if;
  -- One audit row, by the administrator, with exactly the three columns.
  if (select count(*) from audit_log where target_type = 'category' and id > (select id from g80_mark)) <> 1
     or (select after from audit_log where target_type = 'category' and id > (select id from g80_mark))
        is distinct from '{"default_service_place": "at_provider", "default_duration_minutes": 30, "default_price_unit": "person"}'::jsonb
     or (select actor_id from audit_log where target_type = 'category' and id > (select id from g80_mark))
        is distinct from '91800000-0000-0000-0000-000000000009'::uuid then
    raise exception 'FAIL: the defaults were not audited (only), by the administrator: %',
      (select array_agg(after) from audit_log where target_type = 'category' and id > (select id from g80_mark));
  end if;
  select * into r from g80_admin_read;
  if (r.service_place, r.duration_minutes, r.price_unit) is distinct from ('remote'::text, 45, 'event'::text) then
    raise exception 'FAIL: an administrator reads % under a closed vertical, not its root''s values', r;
  end if;
  raise notice 'PASS: only an administrator writes the defaults, the change is audited, and an administrator reads a closed vertical''s';
end $$;

-- ---- 6. the migration opens nothing ------------------------------------------
-- 0080 neither reads nor writes is_active (the seed's half is in
-- tests/migration-0080.sh, on a database with the reference catalogue).
do $$
begin
  if exists (select 1 from categories where id = '92800000-0000-0000-0000-000000000005' and is_active) then
    raise exception 'FAIL: something opened the closed vertical';
  end if;
  raise notice 'PASS: nothing here opens a category';
end $$;

rollback;
