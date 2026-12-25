#!/usr/bin/env bash
# =====================================================================
# Take a data-only backup of schema public, exactly as
# docs/backup-restore.md says (slice 70a).
#
#   scripts/backup-dump.sh SOURCE_URL OUTPUT_FILE [--force]
#
# The schema is NOT in the file: it is restored by replaying
# supabase/migrations (see backup-restore.sh). The auth schema is not in
# it either; docs/backup-restore.md explains what that means.
#
# Beside it, OUTPUT_FILE.meta records the migration level the database
# was at (by scripts/live-migration-status.sh's read-only probes), when
# it was taken and the dump's sha256. The restore replays the migrations
# up to that level, loads the data, then applies the newer ones, so
# their backfills reach the restored rows. Keep the two files together;
# without the .meta the restore infers the level from the dump's columns.
#
# SOURCE_URL is passed in, never read from a file, and never printed.
# Against Supabase use the session pooler (port 5432); pg_dump needs one
# long-lived connection. The file holds personal data: it is written
# readable by its owner only.
# =====================================================================
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=scripts/backup-lib.sh
. "$ROOT/scripts/backup-lib.sh"

usage() { echo "usage: $0 SOURCE_URL OUTPUT_FILE [--force]" >&2; exit 2; }

[ $# -ge 2 ] || usage
src="$1"; out="$2"; shift 2
force=0
for a in "$@"; do
  case "$a" in
    --force) force=1 ;;
    *) usage ;;
  esac
done

backup_require_tools psql pg_dump pg_restore

if { [ -e "$out" ] || [ -e "$out.meta" ]; } && [ "$force" != "1" ]; then
  backup_fail "$out or $out.meta already exists; pass --force to overwrite it"
fi

where=$(backup_describe "$src") || exit 1
echo "→ backing up $where (data only, schema public)"
backup_check_client_version "$src"

umask 077
tmp="$out.partial"
rm -f "$tmp"
# The level is read just before pg_dump's snapshot. A migration landing
# in between leaves it one behind the data: the restore's column check
# then refuses the recorded level (if that migration changed columns),
# or replays the migration again after the load (if it did not).
level=$(backup_probe_level "$src")
taken_at=$(backup_psql "$src" -c "select to_char(now() at time zone 'utc', 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"')")
server_version=$(backup_psql "$src" -c "show server_version")

# The circular-foreign-key warning for categories, locations,
# project_types and project_type_needs is expected: they are trees (parent_id), and the
# restore loads them with triggers disabled. Anything else pg_dump says
# is shown as it is.
if ! pg_dump "$src" --format=custom --data-only --schema=public --file="$tmp" 2> "$tmp.log"; then
  backup_scrub "$src" <"$tmp.log" | sed 's/^/   /' >&2
  rm -f "$tmp" "$tmp.log"
  backup_fail "pg_dump failed"
fi
grep -vE 'circular foreign-key constraints|^pg_dump: detail: (categories|locations|project_types|project_type_needs)$|^pg_dump: hint: (You might not be able to restore|Consider using a full dump)' \
  "$tmp.log" | backup_scrub "$src" | sed 's/^/   /' >&2 || true
rm -f "$tmp.log"
mv "$tmp" "$out"

all_migrations=("$ROOT"/supabase/migrations/*.sql)
latest=$(basename "${all_migrations[${#all_migrations[@]} - 1]}" | cut -c1-4)
{
  echo "# NGUEZA data-only backup, written by scripts/backup-dump.sh. No credentials."
  echo "format=1"
  echo "dump_file=$(basename "$out")"
  echo "dump_sha256=$(backup_sha256 "$out")"
  echo "taken_at=$taken_at"
  echo "server_version=$server_version"
  [ -z "$level" ] || echo "migration_level=$level"
  echo "checkout_latest=$latest"
} >"$out.meta"
# The probes know this checkout's migrations only: take a backup from a
# checkout at least as new as what is deployed, or the level recorded is
# this checkout's last (the restore's column check then catches it).
if [ -n "$level" ] && [ "$level" \< "$latest" ]; then
  backup_warn "the database is at migration $level, older than this checkout's $latest: recorded as $level"
fi

tables=$(pg_restore --list "$out" | grep -c ' TABLE DATA public ' || true)
rows=$(backup_dump_counts "$out" | awk '{s += $2} END {print s + 0}')
[ "$tables" -gt 0 ] || backup_fail "the dump holds no table of schema public"

echo "✓ $out: $tables tables, $rows rows, $(wc -c < "$out" | tr -d ' ') bytes, at migration ${level:-unknown} (in $out.meta)"
