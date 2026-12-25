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

if [ -e "$out" ] && [ "$force" != "1" ]; then
  backup_fail "$out already exists; pass --force to overwrite it"
fi

where=$(backup_describe "$src") || exit 1
echo "→ backing up $where (data only, schema public)"
backup_check_client_version "$src"

umask 077
tmp="$out.partial"
rm -f "$tmp"
# The circular-foreign-key warning for categories, locations,
# project_types and project_type_needs is expected: they are trees (parent_id), and the
# restore loads them with triggers disabled. Anything else pg_dump says
# is shown as it is.
if ! pg_dump "$src" --format=custom --data-only --schema=public --file="$tmp" 2> "$tmp.log"; then
  sed 's/^/   /' "$tmp.log" >&2
  rm -f "$tmp" "$tmp.log"
  backup_fail "pg_dump failed"
fi
grep -vE 'circular foreign-key constraints|^pg_dump: detail: (categories|locations|project_types|project_type_needs)$|^pg_dump: hint: (You might not be able to restore|Consider using a full dump)' \
  "$tmp.log" | sed 's/^/   /' >&2 || true
rm -f "$tmp.log"
mv "$tmp" "$out"

tables=$(pg_restore --list "$out" | grep -c ' TABLE DATA public ' || true)
rows=$(backup_dump_counts "$out" | awk '{s += $2} END {print s + 0}')
[ "$tables" -gt 0 ] || backup_fail "the dump holds no table of schema public"

echo "✓ $out: $tables tables, $rows rows, $(wc -c < "$out" | tr -d ' ') bytes"
