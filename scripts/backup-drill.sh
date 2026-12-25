#!/usr/bin/env bash
# =====================================================================
# The restore drill (slice 70a): back up a seeded database, restore it
# into a fresh one, and prove the result, end to end, with the same
# scripts a real recovery uses. Local Postgres and CI only. It never
# connects to anything but the server(s) named by PGHOST / PGPORT.
#
#   scripts/backup-drill.sh
#
#   DRILL_PREFIX        database name prefix (default ngz_drill)
#   DRILL_RESTORE_PORT  port of a second, empty Postgres server to restore
#                       into, on the same PGHOST. CI uses one, so nothing
#                       the source cluster holds (roles, extensions) can
#                       make the restore pass by accident. Unset: restore
#                       into a second database on the same server
#   DRILL_SQL_TESTS     tests/sql files to run on the restored rows
#   KEEP=1              keep the databases and the dump afterwards
#
# Steps:
#   1. source: migrations + reference + demo + example seeds, plus
#      tests/fixtures/backup-drill-activity.sql (bookings, reviews,
#      payments, projects, ... the tables the seeds leave empty);
#   2. backup: scripts/backup-dump.sh, data only, schema public;
#   3. restore twice, into fresh databases: once with --disable-triggers
#      (the runbook's way), once with session_replication_role = replica
#      (the way that works without a superuser, as on Supabase);
#   4. verify each: scripts/backup-verify.sh with the dump's row counts,
#      the source's rows and catalogue, assertions from tests/sql and
#      scripts/verify-remote.sh;
#   5. prove the guards: a restore into a database not named for it is
#      refused, and the verifier fails a restore that lost a row, left a
#      trigger off, broke a foreign key or left a sequence behind.
# =====================================================================
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=scripts/backup-lib.sh
. "$ROOT/scripts/backup-lib.sh"

backup_require_tools psql pg_dump pg_restore

prefix="${DRILL_PREFIX:-ngz_drill}"
case "$prefix" in
  *prod*|*production*) backup_fail "refusing prefix '$prefix'" ;;
esac
restore_port="${DRILL_RESTORE_PORT:-}"
# RLS and grants on the restored rows. Each passes on a seeded database
# today; one that counts every row of a table (02_rls, 21_reports, ...)
# describes an empty database and cannot run here.
sql_tests="${DRILL_SQL_TESTS:-06_function_grants 09_provider_guards 10_catalog_rules 13_service_areas 16_provider_private_columns 17_sessions 20_table_grants 24_document_requirements}"

source_db="${prefix}_source_test"
restore_db="${prefix}_restore"
replica_db="${prefix}_restore_replica"

# URLs carry no credentials: host, user and password come from the
# usual PG* environment, which libpq reads itself.
url_for() {
  local db="$1" port="${2:-}"
  if [ -n "$port" ]; then printf 'postgresql:///%s?port=%s' "$db" "$port"
  else printf 'postgresql:///%s' "$db"; fi
}
source_url=$(url_for "$source_db")
restore_admin=$(url_for postgres "$restore_port")

recreate() {
  local db="$1"
  backup_psql "$restore_admin" -c "drop database if exists \"$db\"" -c "create database \"$db\"" >/dev/null
}

work=$(mktemp -d "${TMPDIR:-/tmp}/ngueza-drill.XXXXXX")
chmod 700 "$work"
dump="$work/drill.dump"

cleanup() {
  local rc=$?
  if [ "${KEEP:-0}" = "1" ]; then
    echo "kept: $source_db, $restore_db, $replica_db, $dump"
  else
    psql "$(url_for postgres)" -X -q -c "drop database if exists \"$source_db\"" >/dev/null 2>&1 || true
    psql "$restore_admin" -X -q -c "drop database if exists \"$restore_db\"" \
                          -c "drop database if exists \"$replica_db\"" -c "drop database if exists \"${prefix}_guard\"" >/dev/null 2>&1 || true
    rm -rf "$work"
  fi
  exit $rc
}
trap cleanup EXIT

started=$(date +%s)

echo "═══ 1. the source: a seeded database with activity"
PGDATABASE="$source_db" WITH_REFERENCE=1 WITH_DEMO=1 WITH_EXAMPLES=1 \
  "$ROOT/scripts/db-reset.sh" >"$work/source.log" 2>&1 \
  || { tail -20 "$work/source.log" >&2; backup_fail "could not build $source_db"; }
backup_psql "$source_url" -f "$ROOT/tests/fixtures/backup-drill-activity.sql" >/dev/null
echo "✓ $source_db ready"

echo "═══ 2. the backup"
"$ROOT/scripts/backup-dump.sh" "$source_url" "$dump"

for variant in disable-triggers replica; do
  if [ "$variant" = "replica" ]; then db="$replica_db"; flag=(--replica)
  else db="$restore_db"; flag=(); fi
  url=$(url_for "$db" "$restore_port")

  echo "═══ 3. restore into a fresh database ($variant)"
  recreate "$db"
  "$ROOT/scripts/backup-restore.sh" "$url" "$dump" --local-bootstrap ${flag[@]+"${flag[@]}"}

  echo "═══ 4. verify ($variant)"
  "$ROOT/scripts/backup-verify.sh" "$url" --dump "$dump" --compare-url "$source_url" \
    --sql-tests "$sql_tests" --functional
done

echo "═══ 5. the guards"
# A restore into a database whose name does not say it is a restore
# target is refused before it touches anything.
guard_db="${prefix}_guard"
recreate "$guard_db"
if "$ROOT/scripts/backup-restore.sh" "$(url_for "$guard_db" "$restore_port")" "$dump" --local-bootstrap \
     >"$work/guard.log" 2>&1; then
  backup_psql "$restore_admin" -c "drop database if exists \"$guard_db\"" >/dev/null
  backup_fail "a restore into '$guard_db' was not refused"
fi
grep -q "refusing to restore" "$work/guard.log" || { cat "$work/guard.log" >&2; backup_fail "the restore failed for another reason than the name guard"; }
touched=$(backup_psql "$(url_for "$guard_db" "$restore_port")" -c "select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public'")
backup_psql "$restore_admin" -c "drop database if exists \"$guard_db\"" >/dev/null
[ "$touched" = "0" ] || backup_fail "the refused restore still changed '$guard_db'"
echo "   PASS: a restore into '$guard_db' is refused and changes nothing"

# The verifier fails a restore that lost a row, left a trigger off, left
# a row pointing at nothing, or left a sequence behind its rows. A drill
# whose checker cannot fail proves nothing.
replica_url=$(url_for "$replica_db" "$restore_port")
backup_psql "$replica_url" \
  -c "delete from public.job_runs where job = 'notify'" \
  -c "alter table public.reviews disable trigger user" \
  -c "select setval(pg_get_serial_sequence('public.events', 'id'), 1)" \
  -c "set session_replication_role = replica" \
  -c "delete from public.amenities where id = (select amenity_id from public.resource_amenities order by 1 limit 1)" \
  >/dev/null
if "$ROOT/scripts/backup-verify.sh" "$replica_url" --dump "$dump" >"$work/broken.log" 2>&1; then
  cat "$work/broken.log"
  backup_fail "the verifier passed a broken restore"
fi
for expect in "job_runs: backup 2, restored 1" "reviews\\." "resource_amenities_amenity_id_fkey" "events_id_seq"; do
  grep -q "$expect" "$work/broken.log" \
    || { cat "$work/broken.log"; backup_fail "the verifier did not report: $expect"; }
done
echo "   PASS: the verifier fails a restore that lost a row, left a trigger off, broke a foreign key or left a sequence behind"

echo
echo "✓ restore drill passed in $(( $(date +%s) - started ))s"
