-- =====================================================================
-- 0080 — offering defaults per category (slice 59d)
--
-- The last of slice 59's four migrations (spec/slices/59-appointments-
-- and-home-services.md, D10). A new offering should start with the place,
-- the duration and the price unit its trade usually has: «Limpeza: em
-- casa do cliente, 3 h, por serviço», «Barbeiro: no espaço do parceiro,
-- 30 min», «Línguas: 60 min, por aula». Those are facts about a category,
-- so they are rows an administrator edits at /admin/categorias, not code:
--
--   1. categories gains three nullable columns, default_service_place,
--      default_duration_minutes and default_price_unit (a reference to
--      price_units), with the same checks as the services columns they
--      pre-fill (0077, 0050);
--   2. category_offering_defaults(category): each of the three from the
--      category itself or its nearest ancestor that has one, column by
--      column. INVOKER, so a visitor reads what RLS lets them read (an
--      inactive ancestor is not inherited from);
--   3. the three columns are audited, like the rest of a category (0049).
--
-- Only administrators write them (categories_admin_write, 0011). Values
-- for a fresh database are in seed/reference/05_category_offering_
-- defaults.sql, which sets only nulls; on live a person runs it once or
-- an administrator sets the values by hand.
--
-- Nothing here opens a category: no is_active is read or written.
-- Opening a vertical stays an administrator's audited toggle (slice 52).
--
-- SAFE BEFORE ITS DEPLOY. Three nullable columns with no default (a
-- catalogue change, no rewrite) and a new function. The 59c build never
-- reads them: category_paths has a fixed column list, and the one
-- `select cat.*` (the admin tree) maps the columns it knows and ignores
-- the rest. The audit trigger is recreated with the same arguments plus
-- three. tests/migration-0080.sh rehearses it on a database with the
-- reference seed.
-- =====================================================================

set local lock_timeout = '5s';

-- ---- 1. the columns -----------------------------------------------------
alter table categories
  add column default_service_place    text,
  add column default_duration_minutes integer,
  add column default_price_unit       text;

-- The same closed mechanic as services.service_place (0077): a CHECK, not a
-- taxonomy (CLAUDE.md forbids enums for categories and locations only).
alter table categories add constraint categories_default_service_place
  check (default_service_place is null or default_service_place in ('at_provider', 'at_client', 'remote'));

-- The same rule as services.duration_minutes (0077), so a default can
-- always be saved on the offering it pre-fills.
alter table categories add constraint categories_default_duration_minutes
  check (default_duration_minutes is null
         or (default_duration_minutes between 5 and 720 and default_duration_minutes % 5 = 0));

-- A unit that exists; whether it is offered (is_active) is the readiness
-- warning's question at /admin/categorias, not a refusal here: a unit
-- retired later must not make the category unsaveable.
alter table categories add constraint categories_default_price_unit_fkey
  foreign key (default_price_unit) references price_units (slug) on update cascade;

comment on column categories.default_service_place is
  'Where a new offering in this category happens by default: at_provider, at_client or remote. '
  'Null: inherit from the parent (category_offering_defaults). Slice 59d.';
comment on column categories.default_duration_minutes is
  'Default duration of a new offering in this category, in minutes (5–720, multiple of 5). '
  'Null: inherit from the parent. Slice 59d.';
comment on column categories.default_price_unit is
  'Default price unit (price_units.slug) of a new offering in this category. '
  'Null: inherit from the parent. Slice 59d.';

-- ---- 2. the inherited answer ----------------------------------------------
-- Parent links only, like category_icon (0049): a cross-listed leaf keeps
-- the defaults of its home vertical. Each column independently: Línguas
-- may set only its unit and take its duration from Aulas e Explicações.
-- One row always, nulls where nothing in the chain has a value (an unknown
-- or invisible category included), so callers never branch on "no row".
-- The depth bound is a belt: 0020 forbids cycles.
create or replace function category_offering_defaults(p_category uuid)
returns table (service_place text, duration_minutes integer, price_unit text)
language sql stable set search_path = public, pg_temp as $$
  with recursive up as (
    select c.id, c.parent_id, c.default_service_place, c.default_duration_minutes,
           c.default_price_unit, 0 as d
      from categories c where c.id = p_category
    union all
    select c.id, c.parent_id, c.default_service_place, c.default_duration_minutes,
           c.default_price_unit, up.d + 1
      from categories c join up on c.id = up.parent_id
     where up.d < 8
  )
  select (select default_service_place from up where default_service_place is not null order by d limit 1),
         (select default_duration_minutes from up where default_duration_minutes is not null order by d limit 1),
         (select default_price_unit from up where default_price_unit is not null order by d limit 1);
$$;

comment on function category_offering_defaults(uuid) is
  'The place, duration and price unit a new offering in this category starts with: each from the '
  'category or its nearest ancestor that has one. INVOKER: reads categories under the caller''s RLS.';

-- INVOKER, so granting it to visitors grants nothing RLS does not: the
-- painel and the public may both read a category's defaults.
revoke all on function category_offering_defaults(uuid) from public;
grant execute on function category_offering_defaults(uuid) to anon, authenticated, service_role;

-- ---- 3. audited -----------------------------------------------------------
-- Recreated from 0049 with the three new columns: a default decides what
-- every new offering in the category starts as.
drop trigger categories_audit on categories;
create trigger categories_audit
  after update on categories
  for each row execute function audit_changes('category', 'is_active', 'is_assignable', 'parent_id',
                                              'default_supplier_type', 'slug', 'name',
                                              'default_service_place', 'default_duration_minutes',
                                              'default_price_unit');
