#!/usr/bin/env bash
# =====================================================================
# Rehearsal of 0056 and 0057 (slice 57b) on a database that has projects,
# the way live will meet them.
#
# Before 57b a person could delete a template line or rename it, and
# neither left a trace. This builds a disposable database to 0055, writes
# projects the way the 57a build does, applies 0056, lets the 57a build
# make one more project (the minutes before 57b deploys), applies 0057,
# and checks:
#   * reconcile never brings back a line removed or renamed under 57a,
#     in a project from before 0056 or from those minutes;
#   * a need created after a project was made does reach it;
#   * lines are linked to their need by name; a project made by 57b gets
#     every line; after 0057 a new project has no baseline.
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
  [[ "$n" > "0055" ]] && continue
  psql -q -v ON_ERROR_STOP=1 -f "$f" >/dev/null 2>&1 || { echo "FAIL: could not build to 0055 ($f)"; exit 1; }
done
psql -q -v ON_ERROR_STOP=1 -f "$ROOT/tests/bootstrap/00_auth_shim.sql" >/dev/null || exit 1

A=91560000-0000-0000-0000-000000000001
T=92560000-0000-0000-0000-000000000001
P_OLD=94560000-0000-0000-0000-000000000001
P_WINDOW=94560000-0000-0000-0000-000000000002

# ---- a project the 57a build made, 10 days ago ----------------------------
# Salão kept, Bolo renamed, DJ deleted. Música was added to the template
# 5 days ago, after the project: it was never given it.
psql -q -v ON_ERROR_STOP=1 >/dev/null <<SQL || { echo "FAIL: fixtures"; exit 1; }
begin;
select tests_user('$A', 'ana@g56m.ao', 'client');
insert into project_types (id, slug, name) values ('$T', 't-g56m-casamento', 'Casamento');
insert into project_type_needs (project_type_id, name, budget_share_bp, weeks_before, created_at) values
  ('$T', 'Salão', 4000, 26, now() - interval '20 days'),
  ('$T', 'Bolo',   500,  4, now() - interval '20 days'),
  ('$T', 'DJ',     500,  8, now() - interval '20 days'),
  ('$T', 'Música', 300,  8, now() - interval '5 days');
set role authenticated;
select tests_login_as('$A');
insert into projects (id, project_type_id, title, budget_minor, created_at)
values ('$P_OLD', '$T', 'O nosso casamento', 1000000, now() - interval '10 days');
insert into project_items (project_id, name, estimate_minor) values
  ('$P_OLD', 'Salão', 400000), ('$P_OLD', 'Bolo do primo', 50000);
reset role;
commit;
SQL

psql -q -v ON_ERROR_STOP=1 -f "$ROOT/supabase/migrations/0056_project_templates.sql" >/dev/null 2>&1 \
  || { echo "FAIL: 0056 did not apply"; exit 1; }

# ---- the minutes before 57b deploys: the 57a build makes a project ---------
# It knows neither need_id nor needs_seen_at; its owner then removes DJ.
psql -q -v ON_ERROR_STOP=1 >/dev/null <<SQL || { echo "FAIL: the 57a build could not make a project after 0056"; exit 1; }
begin;
set role authenticated;
select tests_login_as('$A');
insert into projects (id, project_type_id, title) values ('$P_WINDOW', '$T', 'Feito entretanto');
insert into project_items (project_id, name, category_id, estimate_minor, due_date, sort_order)
select '$P_WINDOW', n.name, n.category_id, null, null, n.sort_order
  from project_type_needs n where n.project_type_id = '$T' and n.is_active;
delete from project_items where project_id = '$P_WINDOW' and name = 'DJ';
reset role;
commit;
SQL

psql -q -v ON_ERROR_STOP=1 -f "$ROOT/supabase/migrations/0057_projects_baseline_default.sql" >/dev/null \
  || { echo "FAIL: 0057 did not apply"; exit 1; }

RC=0
check() { if [ "$2" = "$3" ]; then echo "PASS: $1"; else echo "FAIL: $1"; echo "   got:      $2"; echo "   expected: $3"; RC=1; fi; }

check "an old project's baseline is its creation; its kept line is linked by name" \
  "$(psql -tA -c "select (p.needs_seen_at = p.created_at)::text || '|' || (select count(*) from project_items i where i.project_id = p.id and i.need_id is not null)
                    from projects p where p.id = '$P_OLD'")" "true|1"

# ---- 57b: the owner saves each project (reconcile runs as the owner) --------
AFTER=$(psql -tA -v ON_ERROR_STOP=1 <<SQL 2>&1
begin;
set role authenticated;
select tests_login_as('$A');
select project_reconcile('$P_OLD');
select string_agg(name, ',' order by name) from project_items where project_id = '$P_OLD';
select project_reconcile('$P_WINDOW');
select string_agg(name, ',' order by name) from project_items where project_id = '$P_WINDOW';
insert into projects (project_type_id, title, needs_seen_at) values ('$T', 'Novo', null) returning project_reconcile(id);
commit;
SQL
)
check "reconcile adds only the need created since the old project; nothing removed or renamed comes back" \
  "$(echo "$AFTER" | grep -vE '^(BEGIN|COMMIT|SET|INSERT 0 1)?$' | tr '\n' ' ' | sed 's/ $//')" \
  "1 Bolo do primo,Música,Salão 0 Bolo,Música,Salão 4"

check "after 0057 a new project has no baseline" \
  "$(psql -tA -c "select column_default is null from information_schema.columns where table_name = 'projects' and column_name = 'needs_seen_at'")" "t"

[ "$RC" -eq 0 ] && echo "PASS: 0056 and 0057 keep every owner's removals and renames"
exit $RC
