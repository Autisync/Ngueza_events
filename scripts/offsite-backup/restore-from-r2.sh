#!/usr/bin/env bash
# =====================================================================
# Restore an off-site backup into a scratch database (slice 70b).
# For the OWNER, on their own machine. CI never holds the private key.
#
#   scripts/offsite-backup/restore-from-r2.sh --identity PATH \
#       (--object KEY | --file PATH) [--manifest PATH] [--target URL] \
#       [--keep-download] [--i-know-this-is-not-live]
#
#   --identity PATH  the age private key file (age-keygen's output). Read
#                    by age only; never copied, never printed.
#   --object KEY     download this key from R2, e.g.
#                    daily/2026/12/25/ngueza-20261225T031512Z.sql.gz.age
#                    (needs R2_ACCOUNT_ID, R2_ACCESS_KEY_ID,
#                    R2_SECRET_ACCESS_KEY, R2_BUCKET in the environment;
#                    a read-only token is enough)
#   --file PATH      a backup already downloaded (the manifest is read
#                    from PATH.manifest.json unless --manifest says where)
#   --target URL     where to restore. Default: $RESTORE_DATABASE_URL, or
#                    postgresql://localhost:5432/ngueza_restore
#
# What it does, in order, and it stops at the first thing that is wrong:
#   1. the file's size and sha256 must match the manifest, and it must be
#      an age file;
#   2. the target must be on this machine (localhost, 127.0.0.1, ::1 or a
#      socket) AND its database name must contain "restore", unless
#      --i-know-this-is-not-live is given. Checked before connecting;
#   3. decrypts once to read it without loading anything: every row count
#      must match the manifest, and every line outside the data must be a
#      statement pg_dump writes in a data-only dump (SET, setval, COPY ...
#      FROM stdin). A forged file cannot run psql commands or COPY ... TO
#      PROGRAM on this machine;
#   4. builds a fresh database from supabase/migrations (a local scratch
#      database named for restores is dropped and created again; any other
#      target must have an empty schema public). On plain Postgres the test
#      auth shim stands in for Supabase's auth schema, widened to the
#      columns the backup carries;
#   5. decrypts again and loads the data in ONE transaction with triggers
#      off (session_replication_role = replica), after emptying the tables
#      the migrations put default rows in. Nothing changes if it fails;
#   6. compares every table's row count with the manifest.
#
# Never prints a credential. Nothing decrypted is written to disk.
# =====================================================================
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
# shellcheck source=scripts/offsite-backup/lib.sh
. "$HERE/lib.sh"

usage() {
  sed -n '6,12p' "$0" | sed 's/^# \{0,1\}//' >&2
  exit 2
}

identity="" object="" file="" manifest="" not_live=0 keep=0
# shellcheck disable=SC2034  # read by name: ob_pg_env_from_url RESTORE_URL
RESTORE_URL="${RESTORE_DATABASE_URL:-postgresql://localhost:5432/ngueza_restore}"
while [ $# -gt 0 ]; do
  # shellcheck disable=SC2034  # RESTORE_URL is read by name
  case "$1" in
    --identity) identity="${2:-}"; shift 2 ;;
    --object) object="${2:-}"; shift 2 ;;
    --file) file="${2:-}"; shift 2 ;;
    --manifest) manifest="${2:-}"; shift 2 ;;
    --target) RESTORE_URL="${2:-}"; shift 2 ;;
    --keep-download) keep=1; shift ;;
    --i-know-this-is-not-live) not_live=1; shift ;;
    -h|--help) usage ;;
    *) echo "unknown argument: $1" >&2; usage ;;
  esac
done
[ -n "$identity" ] || usage
[ -r "$identity" ] || ob_fail "cannot read the identity file"
if [ -n "$object" ] && [ -n "$file" ]; then ob_fail "give --object or --file, not both"; fi
[ -n "$object" ] || [ -n "$file" ] || usage
ob_require_tools age gzip psql python3 awk

# ---- 2. the target, before anything else touches it --------------------
ob_pg_env_from_url RESTORE_URL
target_db="$PGDATABASE"
lname=$(printf '%s' "$target_db" | tr '[:upper:]' '[:lower:]')
local_scratch=0
if ob_pg_host_is_local && [[ "$lname" == *restore* ]]; then
  local_scratch=1
elif [ "$not_live" != "1" ]; then
  ob_fail "refusing to restore into $(ob_pg_describe): the target must be on this machine and its database name must contain \"restore\". Pass --i-know-this-is-not-live only if you are certain it is not the live database."
else
  ob_warn "restoring into $(ob_pg_describe), which is not a local scratch database (--i-know-this-is-not-live)"
fi
ob_pg_host_is_local || export PGSSLMODE="${PGSSLMODE:-require}"
export PGOPTIONS="-c client_min_messages=warning"
export PGAPPNAME=ngueza-offsite-restore

work=$(mktemp -d "${TMPDIR:-/tmp}/ob-restore.XXXXXX")
chmod 700 "$work"
cleanup() {
  if [ "$keep" = "1" ] && [ -n "$object" ] && [ -f "$work/backup.age" ]; then
    echo "kept the encrypted download in $work"
    rm -f "$work/scan" "$work/load.log"
  else
    rm -rf "$work"
  fi
}
trap cleanup EXIT

# ---- 1. the file and its manifest --------------------------------------
if [ -n "$object" ]; then
  case "$object" in
    daily/*.sql.gz.age|monthly/*.sql.gz.age) ;;
    *) ob_fail "--object must be a daily/... or monthly/... key ending in .sql.gz.age" ;;
  esac
  ob_s3_setup
  ob_info "downloading $object"
  ob_s3 cp "s3://$OB_BUCKET/$object" "$work/backup.age" --only-show-errors
  ob_s3 cp "s3://$OB_BUCKET/$object.manifest.json" "$work/manifest.json" --only-show-errors
  file="$work/backup.age"
  manifest="$work/manifest.json"
else
  [ -r "$file" ] || ob_fail "cannot read $file"
  manifest="${manifest:-$file.manifest.json}"
fi
[ -r "$manifest" ] || ob_fail "cannot read the manifest ($manifest)"

mget() { OB_M="$manifest" OB_K="$1" python3 -I -c 'import json, os; print(json.load(open(os.environ["OB_M"]))[os.environ["OB_K"]])'; }
[ "$(mget format)" = "ngueza-offsite-backup/1" ] || ob_fail "the manifest is not an NGUEZA off-site backup manifest"
want_bytes=$(mget bytes)
want_sha=$(mget sha256)
have_bytes=$(ob_bytes "$file")
have_sha=$(ob_sha256 "$file")
[ "$have_bytes" = "$want_bytes" ] || ob_fail "size mismatch: the file has $have_bytes bytes, the manifest says $want_bytes"
[ "$have_sha" = "$want_sha" ] || ob_fail "sha256 mismatch: the file is not the one the manifest describes"
ob_is_age_file "$file" || ob_fail "the file is not age-encrypted"
echo "✓ file matches its manifest ($have_bytes bytes, sha256 $have_sha)"
echo "  Compare that sha256 with the one in the GitHub run's summary for the same day:"
echo "  the bucket holds both file and manifest, the run log is somewhere else."

OB_M="$manifest" python3 -I -c '
import json, os
m = json.load(open(os.environ["OB_M"]))
for t, n in m["tables"].items():
    print(t, n)
' | LC_ALL=C sort > "$work/manifest.counts"

decrypt() { age -d -i "$identity" "$file" | gzip -dc; }

# ---- 3. read it once, load nothing --------------------------------------
# Identifiers as pg_dump writes them: bare lower-case, or double-quoted.
ob_info "decrypting to check it (nothing is loaded yet)"
rc=0
decrypt | LC_ALL=C awk -v q="'" '
  BEGIN {
    id = "([a-z_][a-z0-9_$]*|\"([^\"" q "]|\"\")+\")"
    copy_re = "^COPY " id "\\." id " \\(" id "(, " id ")*\\) FROM stdin;$"
    set_re = "^SET (statement_timeout|lock_timeout|idle_in_transaction_session_timeout|transaction_timeout|client_encoding|standard_conforming_strings|check_function_bodies|xmloption|client_min_messages|row_security|default_tablespace|default_table_access_method) = [A-Za-z0-9_" q "]*;$"
    setval_re = "^SELECT pg_catalog\\.setval\\(" q "[^" q "]+" q ", -?[0-9]+, (true|false)\\);$"
    path_re = "^SELECT pg_catalog\\.set_config\\(" q "search_path" q ", " q q ", false\\);$"
    restrict_re = "^\\\\(un)?restrict [A-Za-z0-9]+$"
    refresh_re = "^REFRESH MATERIALIZED VIEW " id "\\." id ";$"
  }
  incopy && $0 == "\\." { print "C", t, n; incopy = 0; next }
  incopy { n++; next }
  $0 == "" || /^--/ { next }
  $0 ~ copy_re {
    t = $2; n = 0; incopy = 1
    cols = $0; sub(/^COPY [^ ]+ \(/, "", cols); sub(/\) FROM stdin;$/, "", cols)
    print "H", t, cols
    next
  }
  $0 ~ set_re || $0 ~ setval_re || $0 ~ path_re || $0 ~ restrict_re || $0 ~ refresh_re { next }
  { print "BAD", NR; exit 3 }
  END { if (incopy) print "TRUNCATED" }
' > "$work/scan" || rc=$?
if grep -q '^BAD ' "$work/scan"; then
  ob_fail "line $(awk '$1 == "BAD" {print $2}' "$work/scan") of the backup is not something pg_dump writes in a data-only dump. Not loading it: the file may have been forged."
fi
[ "$rc" = "0" ] || ob_fail "could not decrypt and read the backup (wrong identity file?)"
if grep -q '^TRUNCATED' "$work/scan"; then ob_fail "the backup ends in the middle of a table"; fi
awk '$1 == "C" {print $2, $3}' "$work/scan" | LC_ALL=C sort > "$work/dump.counts"
if ! diff -u "$work/manifest.counts" "$work/dump.counts" > "$work/counts.diff"; then
  sed 's/^/   /' "$work/counts.diff" >&2
  ob_fail "the decrypted backup's row counts differ from the manifest"
fi
tables=$(wc -l < "$work/dump.counts" | tr -d ' ')
echo "✓ decrypted: $tables tables, every row count matches the manifest"

# ---- 4. a fresh schema ---------------------------------------------------
if [ "$local_scratch" = "1" ]; then
  ob_info "recreating the scratch database $target_db"
  PGDATABASE=postgres ob_psql -c "drop database if exists \"$target_db\"" -c "create database \"$target_db\""
fi
server_major=$(ob_psql -c "select current_setting('server_version_num')::int / 10000")
is_supabase=$(ob_psql -c "select exists (select 1 from pg_roles where rolname = 'supabase_admin')")
existing=$(ob_psql -c "select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind in ('r','p','v','m','S')")
[ "$existing" = "0" ] || ob_fail "$(ob_pg_describe) already has $existing relations in schema public; restore into an empty database"

dump_migration=$(OB_M="$manifest" python3 -I -c 'import json, os; print(json.load(open(os.environ["OB_M"]))["repository"]["latest_migration"])')
here_migration=$(basename "$(find "$ROOT/supabase/migrations" -name '*.sql' | LC_ALL=C sort | tail -1)")
if [ "$dump_migration" != "$here_migration" ]; then
  ob_warn "the backup was taken by a checkout whose latest migration is $dump_migration; this checkout's is $here_migration. If a table is missing below, check out the commit in the manifest."
fi

if [ "$is_supabase" = "f" ]; then
  ob_info "plain Postgres: test platform grants and auth shim first (tests/bootstrap)"
  ob_psql -f "$ROOT/tests/bootstrap/00_platform_grants.sql" >/dev/null
  ob_psql -f "$ROOT/tests/bootstrap/00_auth_shim.sql" >/dev/null
fi
n=0
for f in "$ROOT"/supabase/migrations/*.sql; do
  ob_psql --single-transaction -f "$f" >/dev/null 2>"$work/migration.log" || {
    sed 's/^/   /' "$work/migration.log" >&2
    ob_fail "migration $(basename "$f") failed"
  }
  n=$((n + 1))
done
[ "$is_supabase" = "t" ] || ob_psql -f "$ROOT/tests/bootstrap/00_auth_shim.sql" >/dev/null
echo "✓ schema: $n migrations replayed"

# The shim has only the columns our code reads; live auth tables have many
# more. On plain Postgres only, add what the backup carries, as text: COPY
# reads text into text, so every value survives.
if [ "$is_supabase" = "f" ]; then
  while read -r _ t cols; do
    case "$t" in auth.*) ;; *) continue ;; esac
    sql=$(OB_T="$t" OB_C="$cols" python3 -I -c '
import os, re
t, cols = os.environ["OB_T"], os.environ["OB_C"]
ident = r"(?:[a-z_][a-z0-9_$]*|\"(?:[^\"\x27]|\"\")+\")"
names = re.findall(ident, cols)
print("create table if not exists %s (%s);" % (t, ", ".join(n + " text" for n in names)))
for n in names:
    print("alter table %s add column if not exists %s text;" % (t, n))
')
    ob_psql -c "$sql" >/dev/null
  done < <(grep '^H auth\.' "$work/scan")
fi

missing=""
while read -r t _; do
  ok=$(ob_psql -c "select to_regclass('$t') is not null")
  [ "$ok" = "t" ] || missing="$missing $t"
done < "$work/dump.counts"
[ -z "$missing" ] || ob_fail "the backup holds tables this schema does not have:$missing. Check out the commit named in the manifest (repository.commit) and run this again."

# ---- 5. load --------------------------------------------------------------
# The migrations insert default rows into a few tables (amenities, price
# units, document kinds, platform settings, legal documents, switches).
# The backup's rows are the ones to keep: empty every public table the
# backup holds first, in the same transaction as the load (all of them
# together, as TRUNCATE refuses a table another one still points at).
# An auth table is emptied only if it holds rows: Supabase's own auth
# tables point at auth.users, and a fresh project has no accounts.
truncate_list=""
while read -r t _; do
  case "$t" in
    public.*) ;;
    *) [ "$(ob_psql -c "select count(*) from $t")" != "0" ] || continue ;;
  esac
  truncate_list="$truncate_list${truncate_list:+, }$t"
done < "$work/dump.counts"

ob_info "loading the data (one transaction, triggers off)"
if ! {
  echo "set session_replication_role = replica;"
  if [ -n "$truncate_list" ]; then echo "truncate table $truncate_list;"; fi
  # pg_dump 17 writes SET transaction_timeout, unknown to older servers.
  if [ "$server_major" -lt 17 ]; then decrypt | grep -v '^SET transaction_timeout = '; else decrypt; fi
} | ob_psql --single-transaction -f - >/dev/null 2>"$work/load.log"; then
  grep -E 'ERROR|FATAL|invalid command' "$work/load.log" | head -5 | sed 's/^/   /' >&2
  if grep -q 'invalid command \\restrict' "$work/load.log"; then
    ob_warn "this psql is too old for the backup; install a current one (brew install postgresql@17)"
  fi
  ob_fail "the data did not load; nothing was changed in $target_db"
fi
ob_psql -c "analyze" >/dev/null

# ---- 6. compare -----------------------------------------------------------
: > "$work/target.counts"
while read -r t _; do
  printf '%s %s\n' "$t" "$(ob_psql -c "select count(*) from $t")" >> "$work/target.counts"
done < "$work/dump.counts"
if ! diff -u "$work/manifest.counts" "$work/target.counts" > "$work/counts.diff"; then
  sed 's/^/   /' "$work/counts.diff" >&2
  ob_fail "row counts in $target_db differ from the manifest"
fi
rls_off=$(ob_psql -c "select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity")
excl=$(ob_psql -c "select count(*) from pg_constraint where conname = 'bookings_no_double_booking'")
[ "$rls_off" = "0" ] || ob_fail "$rls_off tables in public have row-level security off"
[ "$excl" = "1" ] || ob_fail "bookings_no_double_booking is missing"

rows=$(awk '{s += $2} END {print s + 0}' "$work/target.counts")
echo "✓ restored $tables tables, $rows rows into $target_db; every count matches the manifest"
echo "  Next: ./scripts/verify-remote.sh against it (docs/backup-restore.md, «Verifying»)."
