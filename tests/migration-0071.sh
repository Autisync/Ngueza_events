#!/usr/bin/env bash
# =====================================================================
# Rehearsal of 0071 (slice 43c) on a database with projectos dated by the
# old rule, the way live will meet them.
#
# Builds a disposable database to 0070, makes a wedding 10 days ago for a
# date 29 days from now (so 39 days ahead when it was made) with 0056's
# rule, which put most lines in the past. Then marks one line done, one
# "Não preciso", pushes one back by hand, brings one forward by hand and
# adds one of the owner's own, applies 0071 and checks:
#   * the two lines dated by hand, and only they, are marked due_date_by_hand;
#   * each open line still on the old rule's date now has the 0071 date
#     from the projecto's creation day;
#   * no date moved earlier;
#   * done, skipped, the owner's own lines and both hand-dated lines are
#     untouched;
#   * a projecto with no date is untouched.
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
  [[ "$n" > "0070" ]] && continue
  psql -q -v ON_ERROR_STOP=1 -f "$f" >/dev/null 2>&1 || { echo "FAIL: could not build to 0070 ($f)"; exit 1; }
done
psql -q -v ON_ERROR_STOP=1 -f "$ROOT/tests/bootstrap/00_auth_shim.sql" >/dev/null || exit 1

A=91710000-0000-0000-0000-0000000000f1
T=92710000-0000-0000-0000-0000000000f1
P=94710000-0000-0000-0000-0000000000f1
P_NODATE=94710000-0000-0000-0000-0000000000f2

psql -q -v ON_ERROR_STOP=1 >/dev/null <<SQL || { echo "FAIL: fixtures"; exit 1; }
begin;
select tests_user('$A', 'ana@m71.ao', 'client');
insert into project_types (id, slug, name) values ('$T', 't-m71-casamento', 'Casamento');
insert into project_type_needs (project_type_id, name, weeks_before, sort_order) values
  ('$T', 'Local', 52, 1), ('$T', 'Fotografia', 40, 2), ('$T', 'Catering', 36, 3), ('$T', 'Vestido', 26, 4),
  ('$T', 'Bolo', 12, 5), ('$T', 'Alianças', 8, 6), ('$T', 'Maquilhagem', 4, 7), ('$T', 'Confirmar tudo', 0, 8);
insert into projects (id, owner_id, project_type_id, title, target_date, needs_seen_at, created_at) values
  ('$P', '$A', '$T', 'O nosso casamento', (now() at time zone 'Africa/Luanda')::date + 29, null, now() - interval '10 days'),
  ('$P_NODATE', '$A', '$T', 'Sem data', null, null, now() - interval '10 days');
select project_reconcile('$P');
select project_reconcile('$P_NODATE');
update project_items set status = 'done' where project_id = '$P' and name = 'Fotografia';
update project_items set status = 'skipped' where project_id = '$P' and name = 'Catering';
update project_items set due_date = (select target_date - 1 from projects where id = '$P')
 where project_id = '$P' and name = 'Bolo';
update project_items set due_date = due_date - 3
 where project_id = '$P' and name = 'Alianças';
insert into project_items (project_id, name, due_date) values ('$P', 'Prova do menu', current_date - 20);
create table m71_before as select id, name, status, due_date from project_items;
commit;
SQL

RC=0
check() { if [ "$2" = "$3" ]; then echo "PASS: $1"; else echo "FAIL: $1"; echo "   got:      $2"; echo "   expected: $3"; RC=1; fi; }

check "0056 put most of a 39-day wedding in the past (the bug this fixes)" \
  "$(psql -tA -c "select count(*) > 3 from m71_before b join project_items i using (id)
                   where i.project_id = '$P' and b.due_date < (now() at time zone 'Africa/Luanda')::date")" "t"

psql -q -v ON_ERROR_STOP=1 -f "$ROOT/supabase/migrations/0071_project_due_date_floor.sql" >/dev/null 2>&1 \
  || { echo "FAIL: 0071 did not apply"; exit 1; }

check "only the lines dated by hand are marked so" \
  "$(psql -tA -c "select string_agg(name, ',' order by name) from project_items where due_date_by_hand")" "Alianças,Bolo"

check "open lines on the old rule carry the 0071 date from the creation day" \
  "$(psql -tA -c "
     with l as (select max(n.weeks_before) w from project_items i join project_type_needs n on n.id = i.need_id
                 where i.project_id = '$P' and i.status in ('todo', 'doing'))
     select count(*) from project_items i join project_type_needs n on n.id = i.need_id
       join projects p on p.id = i.project_id, l
      where i.project_id = '$P' and i.status in ('todo', 'doing') and not i.due_date_by_hand
        and i.due_date is distinct from
              project_due_date(p.target_date, n.weeks_before, l.w, (p.created_at at time zone 'Africa/Luanda')::date)")" "0"

check "the longest open lead now falls due the day after the projecto was made" \
  "$(psql -tA -c "select (i.due_date = (p.created_at at time zone 'Africa/Luanda')::date + 1)::text
                    from project_items i join projects p on p.id = i.project_id
                   where i.project_id = '$P' and i.name = 'Local'")" "true"

check "no date moved earlier" \
  "$(psql -tA -c "select count(*) from project_items i join m71_before b using (id) where i.due_date < b.due_date")" "0"

check "done, skipped, the owner's own line and both lines dated by hand are untouched" \
  "$(psql -tA -c "select string_agg(i.name, ',' order by i.name) from project_items i join m71_before b using (id)
                   where i.project_id = '$P' and i.due_date is not distinct from b.due_date
                     and i.name in ('Fotografia', 'Catering', 'Prova do menu', 'Bolo', 'Alianças')")" "Alianças,Bolo,Catering,Fotografia,Prova do menu"

check "a projecto with no date is untouched" \
  "$(psql -tA -c "select count(*) from project_items where project_id = '$P_NODATE' and due_date is not null")" "0"

[ "$RC" -eq 0 ] && echo "PASS: 0071 re-dates open lines on the old rule later only, from each projecto's creation"
exit $RC
