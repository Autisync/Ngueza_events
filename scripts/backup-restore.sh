#!/usr/bin/env bash
# =====================================================================
# Restore a data-only backup (scripts/backup-dump.sh) into a database,
# the way docs/backup-restore.md says (slice 70a):
#
#   1. schema: replay supabase/migrations/*.sql, in order, into a target
#      whose schema public is empty;
#   2. data: in ONE transaction, empty the tables the backup holds (the
#      migrations insert defaults into a few of them: amenities, price
#      units, document kinds, platform settings, ...; the backup's rows
#      are the ones to keep) and load the backup with triggers disabled.
#
#   scripts/backup-restore.sh TARGET_URL DUMP_FILE [options]
#
#   --data-only        the target already has the schema; skip step 1
#   --replace-data     with --data-only: empty tables that already hold
#                      rows (otherwise refused)
#   --local-bootstrap  bare local Postgres only: first install the test
#                      platform grants and auth shim (tests/bootstrap), as
#                      scripts/db-reset.sh does. Refused on Supabase.
#   --replica          disable triggers with session_replication_role =
#                      replica instead of ALTER TABLE ... DISABLE TRIGGER
#                      ALL. The latter needs a superuser; on Supabase the
#                      postgres role is not one (see the runbook).
#   --allow-any-name   restore into a database whose name contains
#                      neither "restore" nor "test"
#
# The name rule is the guard against restoring over the wrong database:
# a restore empties every table the backup holds. A real recovery into a
# Supabase project (database "postgres") needs --allow-any-name, typed
# on purpose.
# =====================================================================
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=scripts/backup-lib.sh
. "$ROOT/scripts/backup-lib.sh"

usage() {
  echo "usage: $0 TARGET_URL DUMP_FILE [--data-only] [--replace-data] [--local-bootstrap] [--replica] [--allow-any-name]" >&2
  exit 2
}

[ $# -ge 2 ] || usage
target="$1"; dump="$2"; shift 2
data_only=0 replace=0 bootstrap=0 replica=0 any_name=0
for a in "$@"; do
  case "$a" in
    --data-only) data_only=1 ;;
    --replace-data) replace=1 ;;
    --local-bootstrap) bootstrap=1 ;;
    --replica) replica=1 ;;
    --allow-any-name) any_name=1 ;;
    *) usage ;;
  esac
done

backup_require_tools psql pg_restore
[ -r "$dump" ] || backup_fail "cannot read $dump"
pg_restore --list "$dump" >/dev/null 2>&1 || backup_fail "$dump is not a pg_dump custom-format file"

where=$(backup_describe "$target") || exit 1
name=$(backup_dbname "$target")
backup_check_client_version "$target"
server_major=$(backup_psql "$target" -c "select current_setting('server_version_num')::int / 10000")

lname=$(printf '%s' "$name" | tr '[:upper:]' '[:lower:]')
case "$lname" in
  *restore*|*test*) ;;
  *)
    [ "$any_name" = "1" ] || backup_fail "refusing to restore into '$name': its name contains neither 'restore' nor 'test'. A restore empties every table the backup holds. Pass --allow-any-name if this really is the target."
    backup_warn "restoring into '$name' (--allow-any-name)"
    ;;
esac

echo "→ restoring into $where"

# Tables the backup holds, and the rows each had when it was taken.
dump_tables=$(backup_dump_counts "$dump" | awk '{print $1}')
[ -n "$dump_tables" ] || backup_fail "$dump holds no table of schema public"

# ---- 1. schema ---------------------------------------------------------
if [ "$data_only" = "0" ]; then
  existing=$(backup_psql "$target" -c "
    select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'S')")
  [ "$existing" = "0" ] || backup_fail "'$name' already has $existing relations in schema public. Restore into an empty database, or pass --data-only to load into this schema."

  if [ "$bootstrap" = "1" ]; then
    is_supabase=$(backup_psql "$target" -c "select exists (select 1 from pg_roles where rolname = 'supabase_admin')")
    [ "$is_supabase" = "f" ] || backup_fail "--local-bootstrap is for a bare local Postgres; this server is a Supabase project"
    echo "→ platform grants and auth shim (local only)"
    backup_psql "$target" -f "$ROOT/tests/bootstrap/00_platform_grants.sql" >/dev/null
    backup_psql "$target" -f "$ROOT/tests/bootstrap/00_auth_shim.sql" >/dev/null
  fi

  # Each migration in its own transaction, as scripts/apply-migrations-from.sh
  # applied it to live: one that fails leaves nothing half done.
  n=0
  for f in "$ROOT"/supabase/migrations/*.sql; do
    backup_psql "$target" --single-transaction -f "$f" >/dev/null 2>"$dump.migration.log" || {
      sed 's/^/   /' "$dump.migration.log" >&2; rm -f "$dump.migration.log"
      backup_fail "migration $(basename "$f") failed"
    }
    n=$((n + 1))
  done
  rm -f "$dump.migration.log"
  echo "→ schema: $n migrations replayed"

  # The shim grants on roles migration 0012 creates; apply it again now
  # that they exist, as scripts/db-reset.sh does. Idempotent.
  if [ "$bootstrap" = "1" ]; then
    backup_psql "$target" -f "$ROOT/tests/bootstrap/00_auth_shim.sql" >/dev/null
  fi
fi

# ---- 2. data -----------------------------------------------------------
target_tables=$(backup_public_tables "$target")
missing=$(LC_ALL=C comm -23 <(printf '%s\n' "$dump_tables") <(printf '%s\n' "$target_tables"))
[ -z "$missing" ] || backup_fail "the backup holds tables this schema does not have: $(printf '%s' "$missing" | paste -sd ' ' -). Was it taken from a newer migration than this checkout?"
newer=$(LC_ALL=C comm -13 <(printf '%s\n' "$dump_tables") <(printf '%s\n' "$target_tables"))
[ -z "$newer" ] || backup_warn "tables newer than the backup keep what the migrations put in them: $(printf '%s' "$newer" | paste -sd ' ' -)"

occupied=$(backup_row_counts "$target" | awk 'NR == FNR { keep[$1] = 1; next } ($1 in keep) && $2 > 0 { print $1 "(" $2 ")" }' \
  <(printf '%s\n' "$dump_tables") - | paste -sd ' ' -)
if [ -n "$occupied" ]; then
  if [ "$data_only" = "1" ] && [ "$replace" = "0" ]; then
    backup_fail "these tables already hold rows: $occupied. Pass --replace-data to replace them with the backup's."
  fi
  echo "→ replacing the rows already in: $occupied"
fi

truncate_list=$(printf '%s\n' "$dump_tables" | awk '{ printf "%s public.\"%s\"", (NR > 1 ? "," : ""), $1 }')

if [ "$replica" = "1" ]; then
  restore_flags=()
  disable_sql="set local session_replication_role = replica;"
  echo "→ loading the data (triggers off: session_replication_role = replica)"
else
  restore_flags=(--disable-triggers)
  disable_sql=""
  echo "→ loading the data (triggers off: --disable-triggers)"
fi

# One transaction: the tables are emptied and loaded together, or not at
# all. --disable-triggers is required, not optional: the trees
# (categories, locations, project_type_needs) have circular foreign keys
# that refuse every row order, and booking_events' append-only trigger
# refuses any write, a restore included. Triggers come back on when the
# load ends; RLS and constraints are never off.
if ! {
  echo "\\set ON_ERROR_STOP on"
  echo "$disable_sql"
  echo "truncate table $truncate_list;"
  # pg_restore 17 writes "SET transaction_timeout", which an older
  # server does not know; it only matters on 17 and later.
  pg_restore --data-only --no-owner --no-privileges ${restore_flags[@]+"${restore_flags[@]}"} -f - "$dump" \
    | if [ "$server_major" -lt 17 ]; then grep -v '^SET transaction_timeout = '; else cat; fi
} | PGCONNECT_TIMEOUT="${PGCONNECT_TIMEOUT:-15}" psql "$target" -X -q -v ON_ERROR_STOP=1 --single-transaction -f - \
    >/dev/null 2>"$dump.restore.log"; then
  grep -E 'ERROR|FATAL|DETAIL' "$dump.restore.log" | head -20 | sed 's/^/   /' >&2
  rm -f "$dump.restore.log"
  backup_fail "the data did not load; nothing was changed in '$name'"
fi
rm -f "$dump.restore.log"

backup_psql "$target" -c "analyze" >/dev/null

rows=$(backup_dump_counts "$dump" | awk '{s += $2} END {print s + 0}')
echo "✓ restored $(printf '%s\n' "$dump_tables" | wc -l | tr -d ' ') tables, $rows rows into '$name'. Now run scripts/backup-verify.sh."
