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
#      trigger off, broke a foreign key or left a sequence behind;
#   6. a backup older than the checkout (a fake 9999 migration with a new
#      table referencing profiles and a backfill): with the level recorded
#      in the .meta file, and inferred from a read-only folder, the newer
#      migration runs after the load and backfills the restored rows; a
#      data-only load into the newer schema and a wrong --level are
#      refused untouched; the verifier lists the notifications waiting;
#   7. what docs/backup-restore.md says about accounts after a restore
#      without auth: signing up again with a restored email is refused,
#      re-creating an account with its old id keeps the profile;
#   8. no script prints a password given in a URL, a query string or a
#      key=value conninfo, even when the connection fails.
# =====================================================================
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=scripts/backup-lib.sh
. "$ROOT/scripts/backup-lib.sh"

backup_require_tools psql pg_dump pg_restore

prefix="${DRILL_PREFIX:-ngz_drill}"
case "$prefix" in
  *prod*) backup_fail "refusing prefix '$prefix'" ;;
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
                          -c "drop database if exists \"$replica_db\"" -c "drop database if exists \"${prefix}_guard\"" \
                          -c "drop database if exists \"${prefix}_restore_newer\"" \
                          -c "drop database if exists \"${prefix}_restore_inferred\"" \
                          -c "drop database if exists \"${prefix}_restore_wrong\"" >/dev/null 2>&1 || true
    chmod -R u+w "$work" 2>/dev/null || true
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

echo "═══ 6. a backup older than the checkout"
# A real recovery restores last night's (or last month's) backup with
# today's checkout, which may carry migrations the backup was not taken
# at. They must run AFTER the load: their backfills must reach the
# restored rows, and a newer table referencing a backed-up one must not
# stop the load from emptying it. A fake 9999 migration stands in for
# them, in a copy of the migrations.
newer_dir="$work/migrations-newer"
mkdir -p "$newer_dir"
cp "$ROOT"/supabase/migrations/*.sql "$newer_dir/"
cat > "$newer_dir/9999_drill_newer.sql" <<'SQL'
create table public.drill_newer (
  profile_id uuid primary key references public.profiles (id) on delete cascade,
  email      citext not null
);
alter table public.drill_newer enable row level security;
-- A backfill, as 0063 (profiles.email) and 0066 (content_hides) have.
insert into public.drill_newer (profile_id, email) select id, email from public.profiles;
SQL
profiles=$(backup_psql "$source_url" -c "select count(*) from public.profiles")
[ "$profiles" -gt 0 ] || backup_fail "the source has no profiles to backfill from"
all_migrations=("$ROOT"/supabase/migrations/*.sql)
level=$(basename "${all_migrations[${#all_migrations[@]} - 1]}" | cut -c1-4)

# (a) The level the backup was taken at, recorded beside it by
# backup-dump.sh.
[ -r "$dump.meta" ] || backup_fail "backup-dump.sh wrote no $dump.meta"
grep -qx "migration_level=$level" "$dump.meta" \
  || { cat "$dump.meta" >&2; backup_fail "$dump.meta does not record migration_level=$level, the source's level"; }
if grep -qiE 'password|postgres(ql)?://' "$dump.meta"; then backup_fail "$dump.meta holds a URL or a password"; fi
newer_db="${prefix}_restore_newer"
newer_url=$(url_for "$newer_db" "$restore_port")
recreate "$newer_db"
BACKUP_MIGRATIONS_DIR="$newer_dir" "$ROOT/scripts/backup-restore.sh" "$newer_url" "$dump" --local-bootstrap \
  >"$work/newer.log" 2>&1 || { cat "$work/newer.log" >&2; backup_fail "a restore with a migration newer than the backup failed"; }
grep -q "1 migration(s) newer than the backup" "$work/newer.log" \
  || { cat "$work/newer.log" >&2; backup_fail "the restore did not apply the newer migration after the load"; }
got=$(backup_psql "$newer_url" -c "select count(*) from public.drill_newer")
[ "$got" = "$profiles" ] || backup_fail "the newer migration's backfill reached $got of $profiles restored profiles"
"$ROOT/scripts/backup-verify.sh" "$newer_url" --dump "$dump" >"$work/newer-verify.log" 2>&1 \
  || { cat "$work/newer-verify.log" >&2; backup_fail "the verifier failed the restore with a newer migration"; }
echo "   PASS: with the level recorded, migrations newer than the backup run after the load and backfill its $profiles profiles"

# (b) No record (it was lost, or the backup predates it), from a folder
# the operator cannot write to: the level is inferred from the columns
# the backup holds, and the restore writes nothing next to the backup.
ro="$work/readonly"
mkdir -p "$ro"
cp "$dump" "$ro/drill.dump"
chmod 500 "$ro"
inferred_db="${prefix}_restore_inferred"
inferred_url=$(url_for "$inferred_db" "$restore_port")
recreate "$inferred_db"
BACKUP_MIGRATIONS_DIR="$newer_dir" "$ROOT/scripts/backup-restore.sh" "$inferred_url" "$ro/drill.dump" --local-bootstrap \
  >"$work/inferred.log" 2>&1 || { cat "$work/inferred.log" >&2; backup_fail "a restore with no recorded level, from a read-only folder, failed"; }
grep -q "inferred" "$work/inferred.log" || { cat "$work/inferred.log" >&2; backup_fail "the restore did not say it inferred the level"; }
got=$(backup_psql "$inferred_url" -c "select count(*) from public.drill_newer")
[ "$got" = "$profiles" ] || backup_fail "with an inferred level, the backfill reached $got of $profiles restored profiles"
"$ROOT/scripts/backup-verify.sh" "$inferred_url" --dump "$ro/drill.dump" >"$work/inferred-verify.log" 2>&1 \
  || { cat "$work/inferred-verify.log" >&2; backup_fail "the verifier failed the restore with an inferred level"; }
echo "   PASS: with no record, from a read-only folder, the level is inferred and the backfill still reaches every profile"

# (c) Loading into a schema newer than the backup (--data-only) cannot
# run the newer migrations after the load, so it is refused, untouched.
if "$ROOT/scripts/backup-restore.sh" "$newer_url" "$dump" --data-only --replace-data >"$work/dataonly.log" 2>&1; then
  backup_fail "a data-only load into a schema newer than the backup was not refused"
fi
grep -q "schema differs from the backup" "$work/dataonly.log" \
  || { cat "$work/dataonly.log" >&2; backup_fail "the data-only load failed for another reason than the schema check"; }
got=$(backup_psql "$newer_url" -c "select count(*) from public.drill_newer")
[ "$got" = "$profiles" ] || backup_fail "the refused data-only load still changed '$newer_db'"
echo "   PASS: a data-only load into a schema newer than the backup is refused and changes nothing"

# (d) A wrong level (here 0060, given by hand) is caught by the column
# check before any row is loaded, and the message says what to do.
wrong_db="${prefix}_restore_wrong"
recreate "$wrong_db"
if "$ROOT/scripts/backup-restore.sh" "$(url_for "$wrong_db" "$restore_port")" "$dump" --local-bootstrap --level 0060 \
     >"$work/wrong.log" 2>&1; then
  backup_fail "a restore at the wrong level (0060) was not refused"
fi
if ! grep -q "At migration 0060 (given with --level), the schema differs from the backup" "$work/wrong.log" \
   || ! grep -q -e "--level infer" "$work/wrong.log"; then
  cat "$work/wrong.log" >&2; backup_fail "the restore at the wrong level failed for another reason than the column check"
fi
loaded=$(backup_psql "$(url_for "$wrong_db" "$restore_port")" -c "select count(*) from public.profiles")
backup_psql "$restore_admin" -c "drop database if exists \"$wrong_db\"" >/dev/null
[ "$loaded" = "0" ] || backup_fail "the restore at the wrong level still loaded rows"
echo "   PASS: a wrong level is refused by the column check before any row is loaded"

# (e) What has to happen before the app's cron runs against a restored
# database: the verifier lists the notifications waiting to go out.
pending=$(backup_psql "$source_url" -c "select count(*) from public.notification_outbox where status in ('pending', 'sending')")
grep -q "REVIEW: $pending notification(s) in notification_outbox" "$work/newer-verify.log" \
  || { cat "$work/newer-verify.log" >&2; backup_fail "the verifier did not list the $pending notifications waiting to go out"; }
echo "   PASS: the verifier lists the $pending notifications a restored database would send again"

echo "═══ 7. accounts after a restore without auth"
# docs/backup-restore.md says what happens to people when the backup has
# no auth schema. Pin it to what the database does: a new account with
# a restored email is refused (profiles_email_key), and an account
# re-created with the restored profile's id keeps that profile.
restore_url=$(url_for "$restore_db" "$restore_port")
if out=$(backup_psql "$restore_url" -c "begin" \
      -c "insert into auth.users (id, email) select gen_random_uuid(), email from public.profiles order by id limit 1" \
      -c "rollback" 2>&1); then
  backup_fail "signing up again with a restored email was accepted; docs/backup-restore.md says it is refused"
fi
grep -q profiles_email_key <<<"$out" \
  || { printf '%s\n' "$out" >&2; backup_fail "signing up again failed for another reason than profiles_email_key"; }
kept=$(backup_psql "$restore_url" -c "begin" \
  -c "insert into auth.users (id, email) select id, email from public.profiles order by id limit 1" \
  -c "select count(*) from public.profiles p join auth.users u using (id) where u.email = p.email::text" \
  -c "rollback" | grep -E '^[0-9]+$' | tail -1)
[ "$kept" = "1" ] || backup_fail "an account re-created with the restored profile's id did not keep that profile"
echo "   PASS: signing up again with a restored email is refused; an account re-created with its old id keeps its profile"

echo "═══ 8. no credentials in any message"
secret="Drill5ecret$$"
leak=$(
  "$ROOT/scripts/backup-verify.sh" "host=127.0.0.1 port=1 user=u password=$secret dbname=x_test" 2>&1
  "$ROOT/scripts/backup-dump.sh" "host=127.0.0.1 port=1 password='$secret' dbname=x" "$work/never.dump" 2>&1
  "$ROOT/scripts/backup-restore.sh" "postgresql://u:${secret}%ZZ@127.0.0.1:1/x_restore" "$dump" 2>&1
  "$ROOT/scripts/backup-verify.sh" "postgresql://u@127.0.0.1:1/x_test?password=$secret&sslmode=disable" 2>&1
  true
)
if grep -q "$secret" <<<"$leak"; then
  printf '%s\n' "$leak" | grep "$secret" | sed "s/$secret/<the password>/g" >&2
  backup_fail "a script printed the password it was given"
fi
grep -q "cannot connect" <<<"$leak" || { printf '%s\n' "$leak" >&2; backup_fail "the scripts did not report the failed connections"; }
echo "   PASS: a password in a URL, a query string or a key=value conninfo is never printed, even when the connection fails"

echo
echo "✓ restore drill passed in $(( $(date +%s) - started ))s"
