#!/usr/bin/env bash
# =====================================================================
# Rehearsal of the planner rename (0054, 0055; slice 57a) on a database
# that has data, the way live will meet it.
#
# db:test builds from empty, so it cannot show that a rename keeps rows.
# This builds a disposable database to 0053, writes plans the way the old
# build does, applies 0054, and checks:
#   * every row is still there, under the new names, same ids and owners;
#   * the old build still works through the compatibility views: an owner
#     reads, creates (owner defaulted) and edits through the old names,
#     another client sees nothing, a visitor is refused;
#   * 0055 removes the old names.
# =====================================================================
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export PGDATABASE="${MIGRATION_TEST_DATABASE:-ngz_migtest}"

case "$PGDATABASE" in
  *test*) ;;
  *) echo "refusing to run against '$PGDATABASE' — use a disposable database"; exit 2 ;;
esac

psql -q -d postgres -c "drop database if exists \"$PGDATABASE\";" -c "create database \"$PGDATABASE\";" || exit 1
psql -q -v ON_ERROR_STOP=1 -f "$ROOT/tests/bootstrap/00_auth_shim.sql" >/dev/null || exit 1
for f in "$ROOT"/supabase/migrations/*.sql; do
  n=$(basename "$f" | cut -c1-4)
  [[ "$n" > "0053" ]] && continue
  psql -q -v ON_ERROR_STOP=1 -f "$f" >/dev/null 2>&1 || { echo "FAIL: could not build to 0053 ($f)"; exit 1; }
done
psql -q -v ON_ERROR_STOP=1 -f "$ROOT/tests/bootstrap/00_auth_shim.sql" >/dev/null || exit 1

A=91570000-0000-0000-0000-000000000001
B=91570000-0000-0000-0000-000000000002

# ---- data the old build would have written ------------------------------
# Signing in (tests_login_as) lasts for the transaction, hence begin/commit.
psql -q -v ON_ERROR_STOP=1 >/dev/null <<SQL || { echo "FAIL: fixtures"; exit 1; }
begin;
select tests_user('$A', 'ana@g57.ao', 'client');
select tests_user('$B', 'bento@g57.ao', 'client');
insert into event_types (id, slug, name) values ('92570000-0000-0000-0000-000000000001', 't-g57-casamento', 'Casamento');
insert into event_type_needs (id, event_type_id, name, budget_share_bp, weeks_before)
values ('93570000-0000-0000-0000-000000000001', '92570000-0000-0000-0000-000000000001', 'Salão', 4000, 26);
set role authenticated;
select tests_login_as('$A');
insert into event_plans (id, event_type_id, title, event_date, guest_count, budget_minor)
values ('94570000-0000-0000-0000-000000000001', '92570000-0000-0000-0000-000000000001', 'O nosso casamento', '2027-06-12', 150, 1500000000),
       ('94570000-0000-0000-0000-000000000002', '92570000-0000-0000-0000-000000000001', 'Outro', null, null, null);
insert into event_plan_items (plan_id, name, estimate_minor, due_date)
values ('94570000-0000-0000-0000-000000000001', 'Salão', 600000000, '2026-12-12'),
       ('94570000-0000-0000-0000-000000000001', 'Bolo', 50000000, null);
select tests_login_as('$B');
insert into event_plans (id, event_type_id, title) values ('94570000-0000-0000-0000-000000000003', '92570000-0000-0000-0000-000000000001', 'Do Bento');
reset role;
commit;
SQL

snapshot() {  # one line per row, stable order, for a before/after comparison
  psql -tA -c "select string_agg(x, ';' order by x) from (
    select id::text || '|' || owner_id || '|' || title || '|' || coalesce($2::text, '-') || '|' || coalesce($3::text, '-') as x from $1
  ) s"
}
BEFORE_PLANS=$(snapshot event_plans event_date guest_count)
BEFORE_ITEMS=$(psql -tA -c "select string_agg(id::text || '|' || plan_id || '|' || name, ';' order by id) from event_plan_items")

psql -q -v ON_ERROR_STOP=1 -f "$ROOT/supabase/migrations/0054_projects_rename.sql" >/dev/null || { echo "FAIL: 0054 did not apply"; exit 1; }

RC=0
check() { if [ "$2" = "$3" ]; then echo "PASS: $1"; else echo "FAIL: $1"; echo "   got:      $2"; echo "   expected: $3"; RC=1; fi; }

check "every plan kept, same ids, owners, dates and sizes" "$(snapshot projects target_date people_count)" "$BEFORE_PLANS"
check "every line kept, in the same project" \
  "$(psql -tA -c "select string_agg(id::text || '|' || project_id || '|' || name, ';' order by id) from project_items")" "$BEFORE_ITEMS"

# ---- the old build, through the old names --------------------------------
OLD=$(psql -tA -v ON_ERROR_STOP=1 <<SQL 2>&1
begin;
set role authenticated;
select tests_login_as('$A');
select count(*) from event_plans;
insert into event_plans (event_type_id, title) values ('92570000-0000-0000-0000-000000000001', 'Criado pela versão anterior') returning (owner_id = '$A');
update event_plans set guest_count = 160 where id = '94570000-0000-0000-0000-000000000001';
select guest_count from event_plans where id = '94570000-0000-0000-0000-000000000001';
select p.title, count(i.id) from event_plans p left join event_plan_items i on i.plan_id = p.id
 where p.id = '94570000-0000-0000-0000-000000000001'
 group by p.id, p.title;
select tests_login_as('$B');
select count(*) from event_plans;
rollback;
SQL
)
check "the old build reads, creates and edits through the old names, as the owner" \
  "$(echo "$OLD" | grep -vE '^(BEGIN|ROLLBACK|SET|INSERT 0 1|UPDATE 1)?$' | tr '\n' ' ' | sed 's/ $//')" \
  "2 t 160 O nosso casamento|2 1"

ANON=$(psql -tA <<SQL 2>&1
set role anon;
select count(*) from event_plans;
SQL
)
check "a visitor reads no plan through the old names" "$(echo "$ANON" | grep -c 'permission denied')" "1"

psql -q -v ON_ERROR_STOP=1 -f "$ROOT/supabase/migrations/0055_projects_drop_old_names.sql" >/dev/null || { echo "FAIL: 0055 did not apply"; exit 1; }
check "0055 removes the old names" "$(psql -tA -c "select to_regclass('public.event_plans') is null and to_regclass('public.projects') is not null")" "t"

[ "$RC" -eq 0 ] && echo "PASS: the planner rename keeps every row and the old build working until 0055"
exit $RC
