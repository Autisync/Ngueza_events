#!/usr/bin/env bash
# =====================================================================
# Rehearsal of 0080 (slice 59d) on a database built as live is: Supabase's
# platform grants, every migration before 0080, the reference catalogue
# (categories, verticals, units), the three verticals opened on 5 Dec 2026
# with Explicações escolares and Preparação para exames kept closed, and a
# parceiro with a service.
#
#   * the deployed (59c) build's category reads return the same rows before
#     and after: the registration picker (category_paths), the admin tree by
#     the columns it maps, a public profile's service with its unit;
#   * applying rewrites no category (updated_at unchanged) and opens or
#     closes nothing (is_active unchanged); the new columns start null;
#   * seed/reference/05_category_offering_defaults.sql sets values, opens or
#     closes nothing, keeps an administrator's values, and a second run
#     changes nothing (no updated_at, no audit row);
#   * what the 59c build writes still works: registering a business, an
#     administrator's category edit (which leaves the defaults as they are),
#     a service priced per «evento».
# =====================================================================
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export PGDATABASE="${MIGRATION_TEST_DATABASE:-ngz_migtest}"

case "$PGDATABASE" in
  *test*) ;;
  *) echo "refusing to run against '$PGDATABASE' — use a disposable database"; exit 2 ;;
esac

psql -q -d postgres -c "drop database if exists \"$PGDATABASE\";" -c "create database \"$PGDATABASE\";" || exit 1
psql -q -v ON_ERROR_STOP=1 -f "$ROOT/tests/bootstrap/00_platform_grants.sql" >/dev/null || exit 1
psql -q -v ON_ERROR_STOP=1 -f "$ROOT/tests/bootstrap/00_auth_shim.sql" >/dev/null || exit 1
for f in "$ROOT"/supabase/migrations/*.sql; do
  n=$(basename "$f" | cut -c1-4)
  [[ "$n" < "0080" ]] || continue
  psql -q -v ON_ERROR_STOP=1 -f "$f" >/dev/null 2>&1 || { echo "FAIL: could not build to the migration before 0080 ($f)"; exit 1; }
done
psql -q -v ON_ERROR_STOP=1 -f "$ROOT/tests/bootstrap/00_auth_shim.sql" >/dev/null || exit 1
for f in "$ROOT"/seed/reference/*.sql; do
  case "$(basename "$f")" in 05_*) continue ;; esac
  psql -q -v ON_ERROR_STOP=1 -f "$f" >/dev/null 2>&1 || { echo "FAIL: reference seed $(basename "$f")"; exit 1; }
done

OWNER=91800000-0000-0000-0000-0000000000e1
NEWCOMER=91800000-0000-0000-0000-0000000000e2
ADMIN=91800000-0000-0000-0000-0000000000e9
TALATONA=10000000-0000-0000-0000-000000000010

psql -q -v ON_ERROR_STOP=1 >/dev/null <<SQL || { echo "FAIL: fixtures"; exit 1; }
begin;
select tests_user('$OWNER', 'limpezas@m80.ao', 'provider');
select tests_user('$NEWCOMER', 'novo@m80.ao', 'client');
select tests_user('$ADMIN', 'admin@m80.ao', 'admin');
-- Live on 5 Dec 2026: three verticals opened whole, two school leaves
-- closed again (spec, Rollout "After 59d deploys" 1).
update categories set is_active = true
 where id in (select d.id from categories r, category_descendants(r.id) d
               where r.slug in ('casa-e-reparacoes', 'beleza-e-bem-estar', 'aulas-e-explicacoes'));
update categories set is_active = false where slug in ('explicacoes-escolares', 'preparacao-para-exames');
insert into providers (owner_id, supplier_type, slug, name, category_id, location_id, verification_status, is_published)
select '$OWNER', 'service', 'limpezas-m80', 'Limpezas M80', c.id, '$TALATONA', 'verified', true
  from categories c where c.slug = 'limpeza';
insert into services (provider_id, category_id, name, price_mode, price_minor, price_unit)
select p.id, p.category_id, 'Limpeza geral', 'exact', 2500000, 'event' from providers p where p.slug = 'limpezas-m80';
commit;
SQL

RC=0
check() { if [ "$2" = "$3" ]; then echo "PASS: $1"; else echo "FAIL: $1"; echo "   got:      $2"; echo "   expected: $3"; RC=1; fi; }

as() {   # $1 role, $2 user or '', then SQL on stdin
  { echo "\\set VERBOSITY verbose"
    echo "begin; set local role $1;"
    if [ -n "$2" ]; then echo "select set_config('request.jwt.claims', json_build_object('sub', '$2')::text, true) \\g /dev/null"; fi
    cat
    echo "commit;"; } | psql -tA -q -v ON_ERROR_STOP=1 2>&1
}

# The 59c build's category reads, by the columns it maps.
reads() {
  echo "-- the registration picker (lib/categories.ts assignableCategories)"
  as anon "" <<SQL
select id, slug, name, root_id, root_slug, root_name, depth, resolved_icon, default_supplier_type, is_assignable
  from category_paths where is_assignable order by root_sort, root_name, sort_path, name_path;
SQL
  echo "-- the admin tree (lib/taxonomy.ts categoryTree, the columns toCategoryNode maps)"
  as authenticated "$ADMIN" <<SQL
select x.id, x.parent_id, x.slug, x.name, x.description, x.icon, x.default_supplier_type, x.sort_order,
       x.is_active, x.is_assignable, x.provider_count, x.also_under
  from (select cat.*,
               (select count(*) from (
                  select p.id from providers p where p.category_id in (select id from category_descendants(cat.id))
                  union
                  select s.provider_id from services s
                   where s.is_active and s.category_id in (select id from category_descendants(cat.id))) used)::int as provider_count,
               coalesce((select jsonb_agg(jsonb_build_object('id', up.id, 'name', up.name) order by up.name)
                           from category_links l join categories up on up.id = l.also_under_id
                          where l.category_id = cat.id), '[]'::jsonb) as also_under
          from categories cat) x
 order by coalesce(x.parent_id::text, ''), x.sort_order, x.name;
SQL
  echo "-- a public profile's services with their unit (lib/provider.ts)"
  as anon "" <<SQL
select s.name, s.price_minor, pu.label from services s join price_units pu on pu.slug = s.price_unit
  join providers p on p.id = s.provider_id where p.slug = 'limpezas-m80' order by s.name;
SQL
}

CATS="select string_agg(slug || '@' || is_active || '@' || updated_at, ',' order by slug) from categories"
ACTIVE="select string_agg(slug || '@' || is_active, ',' order by slug) from categories"

BEFORE_READS="$(reads)"
BEFORE_CATS="$(psql -tAc "$CATS")"
BEFORE_ACTIVE="$(psql -tAc "$ACTIVE")"
echo "$BEFORE_READS" | grep -qi 'error' && { echo "FAIL: a read errored before 0080"; echo "$BEFORE_READS"; exit 1; }
[ "$(echo "$BEFORE_READS" | grep -c 'limpeza')" -ge 2 ] || { echo "FAIL: the reads returned no catalogue"; exit 1; }

psql -q -v ON_ERROR_STOP=1 -f "$ROOT/supabase/migrations/0080_category_offering_defaults.sql" >/dev/null 2>&1 \
  || { echo "FAIL: 0080 did not apply"; exit 1; }

AFTER_READS="$(reads)"
check "the deployed build's picker, admin tree and profile reads return the same rows" \
  "$(echo "$AFTER_READS" | md5)" "$(echo "$BEFORE_READS" | md5)"
[ "$(echo "$AFTER_READS" | md5)" = "$(echo "$BEFORE_READS" | md5)" ] || diff <(echo "$BEFORE_READS") <(echo "$AFTER_READS")
check "applying rewrites no category and opens or closes none (is_active and updated_at unchanged)" \
  "$(psql -tAc "$CATS")" "$BEFORE_CATS"
check "the three columns start null on every category" \
  "$(psql -tAc "select count(*) from categories where default_service_place is not null
                  or default_duration_minutes is not null or default_price_unit is not null")" "0"

# ---- the seed ---------------------------------------------------------------
# An administrator chose two values by hand before the seed ran.
as authenticated "$ADMIN" >/dev/null <<SQL
update categories set default_duration_minutes = 40 where slug = 'barbeiro';
update categories set default_price_unit = 'hour' where slug = 'limpeza';
SQL
psql -q -v ON_ERROR_STOP=1 -f "$ROOT/seed/reference/05_category_offering_defaults.sql" >/dev/null 2>&1 \
  || { echo "FAIL: the seed did not run"; exit 1; }
check "the seed opens and closes nothing (every is_active as before)" "$(psql -tAc "$ACTIVE")" "$BEFORE_ACTIVE"
check "it sets the defaults: limpeza at the client's, 180 min; línguas 60 min per aula; barbeiro at the parceiro's" \
  "$(psql -tAc "select string_agg(c.slug || ':' || coalesce(d.service_place, '-') || '/' || coalesce(d.duration_minutes::text, '-')
                                  || '/' || coalesce(d.price_unit, '-'), ' ' order by c.slug)
                  from categories c, category_offering_defaults(c.id) d where c.slug in ('limpeza', 'linguas', 'barbeiro')")" \
  "barbeiro:at_provider/40/servico limpeza:at_client/180/hour linguas:-/60/aula"
check "an administrator's values survive it (barbeiro 40 min, limpeza per hour)" \
  "$(psql -tAc "select (select default_duration_minutes from categories where slug = 'barbeiro') || ','
                      || (select default_price_unit from categories where slug = 'limpeza')")" "40,hour"
check "events categories are left alone" \
  "$(psql -tAc "select count(*) from categories c join category_descendants('20000000-0000-0000-0000-000000000001') d on d.id = c.id
                  where c.default_service_place is not null or c.default_duration_minutes is not null or c.default_price_unit is not null")" "0"

AFTER_SEED="$(psql -tAc "$CATS")"
AUDIT="$(psql -tAc "select count(*) from audit_log")"
check "a second run updates no row" \
  "$(psql -v ON_ERROR_STOP=1 -f "$ROOT/seed/reference/05_category_offering_defaults.sql" 2>&1 | tr -d '\n')" "UPDATE 0"
check "and changes nothing: no updated_at, no audit row" \
  "$(psql -tAc "$CATS")/$(psql -tAc "select count(*) from audit_log")" "$AFTER_SEED/$AUDIT"

# ---- what the 59c build writes ----------------------------------------------
# lib/onboarding.ts createProvider as the 59c build sends it (no answers).
check "registering a business with the 59c build's INSERT works, its type from the category" \
  "$(as authenticated "$NEWCOMER" <<SQL
insert into providers (owner_id, supplier_type, slug, name, description, category_id, location_id,
                       address_line, phone, whatsapp, website, years_active_declared, address_visibility)
select '$NEWCOMER', case cat.default_supplier_type when 'venue' then 'venue' else 'service' end,
       'barbearia-m80', 'Barbearia M80', null, cat.id, '$TALATONA', null, null, null, null, null,
       case cat.default_supplier_type when 'venue' then 'public' else 'after_booking' end
  from assignable_categories cat where cat.slug = 'barbeiro'
returning supplier_type;
SQL
)" "service"

# The 59c admin form posts no default: its update leaves them as they are.
as authenticated "$ADMIN" >/dev/null <<SQL
update categories c
   set parent_id = c.parent_id, slug = c.slug, name = 'Limpeza', description = 'Casas e escritórios', icon = c.icon,
       default_supplier_type = c.default_supplier_type, sort_order = c.sort_order, is_assignable = c.is_assignable
 where c.slug = 'limpeza';
SQL
check "an administrator's category edit from the 59c form keeps the defaults" \
  "$(psql -tAc "select description || '/' || default_duration_minutes || '/' || default_price_unit from categories where slug = 'limpeza'")" \
  "Casas e escritórios/180/hour"

check "a service priced per «evento», as the 59c form sends it, is saved" "$(as authenticated "$OWNER" <<SQL
insert into services (provider_id, category_id, name, price_mode, price_minor, price_unit)
select p.id, p.category_id, 'Limpeza de vidros', 'exact', 900000, 'event' from providers p where p.slug = 'limpezas-m80'
returning price_unit;
SQL
)" "event"

[ "$RC" -eq 0 ] && echo "PASS: 0080 applies under the deployed build without changing a read or a write it makes, and the seed opens nothing"
exit $RC
