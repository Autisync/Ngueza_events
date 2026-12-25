#!/usr/bin/env bash
# =====================================================================
# Restore a data-only backup (scripts/backup-dump.sh) into a database,
# the way docs/backup-restore.md says (slice 70a):
#
#   1. schema: replay supabase/migrations/*.sql, in order, into a target
#      whose schema public is empty, UP TO THE LEVEL THE BACKUP WAS TAKEN
#      AT, and check the result holds exactly the backup's tables and
#      columns;
#   2. data: in ONE transaction, empty the tables the backup holds (the
#      migrations insert defaults into a few of them: amenities, price
#      units, document kinds, platform settings, ...; the backup's rows
#      are the ones to keep) and load the backup with triggers disabled;
#   3. the migrations newer than the backup, each in its own transaction,
#      with triggers on: as on live, their backfills (0063's
#      profiles.email, 0066's content_hides, ...) run on the real rows,
#      and their new tables exist only once the load has emptied and
#      filled the ones they reference.
#
# The level comes from DUMP_FILE.meta (written by backup-dump.sh), or
# --level. Without either, it is inferred: the first migration after
# which the schema holds exactly the backup's tables and columns. A
# migration after that one that changes no column cannot be told apart,
# so it is replayed after the load as well; one that cannot run twice
# fails there, loudly, and --level settles it.
#
#   scripts/backup-restore.sh TARGET_URL DUMP_FILE [options]
#
#   --level NNNN|infer the migration the backup was taken at, overriding
#                      the .meta file; "infer" ignores the .meta file
#   --data-only        the target already has the schema; skip steps 1
#                      and 3. Its tables and columns must be exactly the
#                      backup's: a newer schema is refused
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
#
# Nothing is written next to the backup (it may sit on a read-only or
# encrypted volume): logs go to a private temporary folder.
# =====================================================================
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=scripts/backup-lib.sh
. "$ROOT/scripts/backup-lib.sh"

usage() {
  echo "usage: $0 TARGET_URL DUMP_FILE [--level NNNN|infer] [--data-only] [--replace-data] [--local-bootstrap] [--replica] [--allow-any-name]" >&2
  exit 2
}

[ $# -ge 2 ] || usage
target="$1"; dump="$2"; shift 2
data_only=0 replace=0 bootstrap=0 replica=0 any_name=0 level_arg=""
while [ $# -gt 0 ]; do
  case "$1" in
    --level) [ $# -ge 2 ] || usage; level_arg="$2"; shift ;;
    --data-only) data_only=1 ;;
    --replace-data) replace=1 ;;
    --local-bootstrap) bootstrap=1 ;;
    --replica) replica=1 ;;
    --allow-any-name) any_name=1 ;;
    *) usage ;;
  esac
  shift
done
case "$level_arg" in
  ''|infer) ;;
  [0-9][0-9][0-9][0-9]) ;;
  *) backup_fail "--level takes a four-digit migration number (for example 0071) or 'infer'" ;;
esac

backup_require_tools psql pg_restore
[ -r "$dump" ] || backup_fail "cannot read $dump"
pg_restore --list "$dump" >/dev/null 2>&1 || backup_fail "$dump is not a pg_dump custom-format file"

logs=$(mktemp -d "${TMPDIR:-/tmp}/ngueza-restore.XXXXXX")
chmod 700 "$logs"
trap 'rm -rf "$logs"' EXIT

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

# Tables the backup holds, and their columns.
dump_tables=$(backup_dump_counts "$dump" | awk '{print $1}')
[ -n "$dump_tables" ] || backup_fail "$dump holds no table of schema public"
dump_cols=$(backup_dump_columns "$dump")

migrations_dir=$(backup_migrations_dir)
migrations=("$migrations_dir"/*.sql)
[ -e "${migrations[0]}" ] || backup_fail "no migrations in $migrations_dir"
latest=$(basename "${migrations[${#migrations[@]} - 1]}" | cut -c1-4)

# ---- the level the backup was taken at --------------------------------
level="" level_from=""
if [ "$level_arg" = "infer" ]; then
  :
elif [ -n "$level_arg" ]; then
  level="$level_arg"; level_from="given with --level"
elif [ -r "$dump.meta" ]; then
  if [ "$(backup_meta_get "$dump.meta" dump_sha256)" = "$(backup_sha256 "$dump")" ]; then
    level=$(backup_meta_get "$dump.meta" migration_level)
    [ -z "$level" ] || level_from="recorded in $(basename "$dump").meta, taken at $(backup_meta_get "$dump.meta" taken_at)"
  else
    backup_warn "$(basename "$dump").meta does not match this dump (its sha256 differs); ignoring it"
  fi
fi
if [ -n "$level" ]; then
  if [ "$level" \> "$latest" ]; then
    backup_fail "the backup was taken at migration $level, and this checkout stops at $latest. Check out a commit that has migration $level (main, or the commit production runs)."
  fi
  ls "$migrations_dir/$level"_*.sql >/dev/null 2>&1 || backup_fail "this checkout has no migration $level"
fi

columns_differ_fail() {
  # $1: what was compared; $2: the advice
  local diff
  diff=$(backup_columns_diff "$dump_cols" "$(backup_schema_columns "$target")")
  printf '%s\n' "$diff" | head -30 | sed 's/^/   /' >&2
  [ "$(printf '%s\n' "$diff" | wc -l)" -le 30 ] || echo "   ... and $(( $(printf '%s\n' "$diff" | wc -l) - 30 )) more" >&2
  backup_fail "$1 schema differs from the backup's tables and columns (above). $2"
}

apply_migration() {
  # $1: file; $2: when, for the message
  backup_psql "$target" --single-transaction -f "$1" >/dev/null 2>"$logs/migration.log" || {
    backup_scrub "$target" <"$logs/migration.log" | sed 's/^/   /' >&2
    backup_fail "migration $(basename "$1") failed$2"
  }
}

# ---- 1. schema, up to the backup's level ---------------------------------
newer=()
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
  n=0 reached=""
  for f in "${migrations[@]}"; do
    num=$(basename "$f" | cut -c1-4)
    if [ -n "$reached" ] || { [ -n "$level" ] && [ "$num" \> "$level" ]; }; then
      newer+=("$f"); continue
    fi
    apply_migration "$f" ""
    n=$((n + 1))
    if [ -n "$level" ]; then
      [ "$num" != "$level" ] || reached="$num"
    elif [ -z "$(backup_columns_diff "$dump_cols" "$(backup_schema_columns "$target")")" ]; then
      reached="$num"; level="$num"; level_from="inferred: the first migration whose tables and columns are the backup's"
    fi
  done
  if [ -z "$reached" ]; then
    columns_differ_fail "No migration level of this checkout matches: after all $n migrations, the" \
      "Was the backup taken from a newer schema than this checkout? Check out a newer commit."
  fi
  if [ -n "$(backup_columns_diff "$dump_cols" "$(backup_schema_columns "$target")")" ]; then
    columns_differ_fail "At migration $level ($level_from), the" \
      "The level is wrong. Recreate '$name' empty and run again with --level infer (or --level NNNN)."
  fi
  echo "→ schema: $n migrations replayed, up to $level, the backup's level ($level_from)"
else
  if [ -n "$(backup_columns_diff "$dump_cols" "$(backup_schema_columns "$target")")" ]; then
    columns_differ_fail "The target's" \
      "A data-only load needs the schema exactly at the backup's level; it cannot replay newer migrations after the load. Restore into an empty database instead (no --data-only): that replays the migrations up to the backup's level, loads, then applies the newer ones."
  fi
fi

# ---- 2. data -----------------------------------------------------------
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
    >/dev/null 2>"$logs/restore.log"; then
  grep -E 'ERROR|FATAL|DETAIL' "$logs/restore.log" | head -20 | backup_scrub "$target" | sed 's/^/   /' >&2
  backup_fail "the data did not load; nothing was changed in '$name'"
fi

# ---- 3. the migrations newer than the backup ---------------------------
if [ "${#newer[@]}" -gt 0 ]; then
  for f in "${newer[@]}"; do
    apply_migration "$f" " after the load (the backup's rows are loaded at level $level; fix the cause, then apply this and the later migrations by hand, or recreate '$name' and pass --level)"
  done
  echo "→ ${#newer[@]} migration(s) newer than the backup applied after the load: $(for f in "${newer[@]}"; do basename "$f" .sql; done | paste -sd ' ' -)"
elif [ "$data_only" = "0" ]; then
  echo "→ no migration newer than the backup"
fi

# The shim grants on roles migration 0012 creates; apply it again now
# that they exist, as scripts/db-reset.sh does. Idempotent.
if [ "$bootstrap" = "1" ] && [ "$data_only" = "0" ]; then
  backup_psql "$target" -f "$ROOT/tests/bootstrap/00_auth_shim.sql" >/dev/null
fi

backup_psql "$target" -c "analyze" >/dev/null

rows=$(backup_dump_counts "$dump" | awk '{s += $2} END {print s + 0}')
echo "✓ restored $(printf '%s\n' "$dump_tables" | wc -l | tr -d ' ') tables, $rows rows into '$name'. Now run scripts/backup-verify.sh."
