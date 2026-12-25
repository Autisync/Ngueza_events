#!/usr/bin/env bash
# =====================================================================
# Take one encrypted, data-only backup (slice 70b).
#
#   pg_dump (data only) | count COPY rows | gzip | age -r <public key> > file
#
# Nothing in clear is ever written to disk: the dump goes from pg_dump
# straight into age through pipes. What lands on disk is the encrypted
# file and a small manifest (sizes, sha256, row counts per table).
#
# What is in the dump, following docs/backup-restore.md (schema from the
# migrations, data from a dump):
#   - the data of every table and sequence in schema public;
#   - auth.users and auth.identities: every profile row points at an
#     auth.users row, and an account cannot sign in without its identity.
#     Without them a restore into a new project has no accounts at all.
#     Sessions, refresh tokens and second factors are left out: sessions
#     would be stale, and second-factor secrets are not copied off-site
#     (administrators enrol again after a project-loss restore).
#
# Environment:
#   BACKUP_DATABASE_URL   required; never printed
#   BACKUP_AGE_RECIPIENT  required; age public key (age1...)
#   OB_OUT_DIR            required; where the two files go
#   PG_DUMP               pg_dump to use (default: pg_dump on PATH)
#   OB_NOW                UTC time to name the backup after, ISO 8601
#                         (default: now). Tests use it.
#   OB_REQUIRED_TABLES    tables the dump must hold (default below)
#   OB_NONEMPTY_TABLES    tables that must hold at least one row (default
#                         below): live always has the owner's account and
#                         the categories and locations the site lists. An
#                         empty or freshly migrated database (a staging or
#                         wrong project) fails here, on the very first run,
#                         when there is no previous backup to compare with.
#
# Writes file=, manifest=, daily_key=, monthly_key= (empty unless the 1st
# of the month) to $GITHUB_OUTPUT when in Actions, and to stdout.
# =====================================================================
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
# shellcheck source=scripts/offsite-backup/lib.sh
. "$HERE/lib.sh"

: "${BACKUP_AGE_RECIPIENT:?BACKUP_AGE_RECIPIENT is required}"
: "${OB_OUT_DIR:?OB_OUT_DIR is required}"
PG_DUMP="${PG_DUMP:-pg_dump}"
REQUIRED="${OB_REQUIRED_TABLES:-public.profiles public.providers public.categories public.locations auth.users}"
NONEMPTY="${OB_NONEMPTY_TABLES-auth.users public.profiles public.categories public.locations}"

ob_require_tools "$PG_DUMP" gzip age python3 awk
# The psql that sits next to this pg_dump, if there is one.
PSQL=psql
if [ -x "$(dirname "$(command -v "$PG_DUMP")")/psql" ]; then
  PSQL="$(dirname "$(command -v "$PG_DUMP")")/psql"
fi
ob_require_tools "$PSQL"

ob_pg_env_from_url BACKUP_DATABASE_URL
ob_pg_host_is_local || export PGSSLMODE="${PGSSLMODE:-require}"
export PGAPPNAME=ngueza-offsite-backup
export PGCONNECT_TIMEOUT="${PGCONNECT_TIMEOUT:-20}"

# ---- names --------------------------------------------------------------
stamp="" datepath="" monthpath="" day="" iso=""
eval "$(OB_NOW="${OB_NOW:-}" python3 -I -c '
import os, datetime
s = os.environ["OB_NOW"]
t = datetime.datetime.fromisoformat(s.replace("Z", "+00:00")) if s else datetime.datetime.now(datetime.timezone.utc)
t = t.astimezone(datetime.timezone.utc)
print("stamp=" + t.strftime("%Y%m%dT%H%M%SZ"))
print("datepath=" + t.strftime("%Y/%m/%d"))
print("monthpath=" + t.strftime("%Y/%m"))
print("day=" + t.strftime("%d"))
print("iso=" + t.strftime("%Y-%m-%dT%H:%M:%SZ"))
')"
name="ngueza-$stamp.sql.gz.age"
daily_key="daily/$datepath/$name"
monthly_key=""
if [ "$day" = "01" ]; then monthly_key="monthly/$monthpath/$name"; fi

mkdir -p "$OB_OUT_DIR"
umask 077
file="$OB_OUT_DIR/$name"
manifest="$file.manifest.json"
work=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/ob-dump.XXXXXX")
trap 'rm -rf "$work"; rm -f "$file.partial"' EXIT

# ---- pre-flight ---------------------------------------------------------
ob_info "connecting to $(ob_pg_describe)"
read -r server_num who bypass readonly can_auth < <(
  "$PSQL" -X -At -F ' ' -v ON_ERROR_STOP=1 -c "
    select current_setting('server_version_num'),
           current_user,
           (select rolbypassrls or rolsuper from pg_roles where rolname = current_user),
           current_setting('default_transaction_read_only'),
           exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
                    where n.nspname = 'auth' and c.relname = 'users'
                      and has_schema_privilege(n.oid, 'usage')
                      and has_table_privilege(c.oid, 'select'))" 2>"$work/pre.log"
) || { sed 's/^/   /' "$work/pre.log" >&2; ob_fail "could not query the database"; }
ob_mask "$who"

server_major=$((server_num / 10000))
client_major=$("$PG_DUMP" --version | sed -E 's/.* ([0-9]+)(\.[0-9]+)*.*/\1/')
ob_info "server Postgres $server_major, pg_dump $client_major"
[ "$client_major" -ge "$server_major" ] || ob_fail "pg_dump $client_major is older than the server ($server_major); install postgresql-client-$server_major"

[ "$bypass" = "t" ] || ob_fail "the backup role cannot bypass row-level security, so pg_dump would fail on the first table with a policy. Give it BYPASSRLS (docs/backup-offsite.md, step 3)."
[ "$can_auth" = "t" ] || ob_fail "the backup role cannot read auth.users. Grant it pg_read_all_data (docs/backup-offsite.md, step 3)."
if [ "$readonly" != "on" ]; then
  msg="the backup connects as a role whose sessions are not read-only by default. Use the dedicated read-only role (docs/backup-offsite.md, step 3)."
  if ob_in_actions; then echo "::warning::$msg"; else ob_warn "$msg"; fi
fi

# ---- the dump -----------------------------------------------------------
ob_info "dumping (data only: schema public, auth.users, auth.identities)"
rc=0
"$PG_DUMP" --data-only --format=plain --no-owner --no-privileges \
    --lock-wait-timeout=120s \
    --table='public.*' --table=auth.users --table=auth.identities \
    2>"$work/pg_dump.log" \
  | ob_tee_copy_counts "$work/counts" \
  | gzip -n -6 \
  | age -r "$BACKUP_AGE_RECIPIENT" > "$file.partial" || rc=$?

# The trees (categories, locations, project_types, project_type_needs)
# have self-references: pg_dump warns about circular foreign keys, which
# the restore handles by loading with triggers off. Show anything else.
grep -vE 'circular foreign-key constraints|^pg_dump: detail: |^pg_dump: hint: (You might not be able to restore|Consider using a full dump)' \
  "$work/pg_dump.log" | sed 's/^/   /' >&2 || true
[ "$rc" = "0" ] || ob_fail "the dump pipeline failed (exit $rc); nothing was kept"

ob_is_age_file "$file.partial" || ob_fail "the output does not start with the age header"
[ -s "$work/counts" ] || ob_fail "the dump holds no table data"
for t in $REQUIRED; do
  grep -q "^$t " "$work/counts" || ob_fail "the dump does not hold $t"
done
empty=""
for t in $NONEMPTY; do
  grep -Eq "^$t [1-9]" "$work/counts" || empty="$empty $t"
done
[ -z "$empty" ] || ob_fail "these tables have no rows:$empty. That is not the live database (a new, staging or wrong project?); check BACKUP_DATABASE_URL (docs/backup-offsite.md, step 4). Nothing was kept."
mv "$file.partial" "$file"

bytes=$(ob_bytes "$file")
sha=$(ob_sha256 "$file")
latest_migration=$(basename "$(find "$ROOT/supabase/migrations" -name '*.sql' | LC_ALL=C sort | tail -1)")

OB_COUNTS="$work/counts" OB_NAME="$name" OB_BYTES="$bytes" OB_SHA="$sha" \
OB_ISO="$iso" OB_SERVER="$server_num" OB_CLIENT="$("$PG_DUMP" --version)" \
OB_MIGRATION="$latest_migration" OB_COMMIT="${GITHUB_SHA:-$(git -C "$ROOT" rev-parse HEAD 2>/dev/null || echo unknown)}" \
OB_RECIPIENT="$BACKUP_AGE_RECIPIENT" \
python3 -I -c '
import hashlib, json, os
tables = {}
with open(os.environ["OB_COUNTS"]) as f:
    for line in f:
        t, n = line.rsplit(" ", 1)
        tables[t] = int(n)
m = {
    "format": "ngueza-offsite-backup/1",
    "file": os.environ["OB_NAME"],
    "created_at": os.environ["OB_ISO"],
    "bytes": int(os.environ["OB_BYTES"]),
    "sha256": os.environ["OB_SHA"],
    "encryption": {
        "tool": "age",
        "recipient_prefix": os.environ["OB_RECIPIENT"][:12],
        "recipient_sha256": hashlib.sha256(os.environ["OB_RECIPIENT"].encode()).hexdigest(),
    },
    "dump": {
        "kind": "data-only",
        "format": "plain SQL, gzip",
        "includes": ["schema public (tables and sequences)", "auth.users", "auth.identities"],
        "restore": "replay supabase/migrations at the commit below, then load: scripts/offsite-backup/restore-from-r2.sh",
    },
    "server_version_num": int(os.environ["OB_SERVER"]),
    "pg_dump": os.environ["OB_CLIENT"],
    "repository": {"commit": os.environ["OB_COMMIT"], "latest_migration": os.environ["OB_MIGRATION"]},
    "total_rows": sum(tables.values()),
    "tables": tables,
}
print(json.dumps(m, indent=2, sort_keys=False))
' > "$manifest"

# The run log of this public repository is readable by anyone: no row
# counts or sizes there (they reveal business volume). They are in the
# manifest, in the private bucket.
tables=$(wc -l < "$work/counts" | tr -d ' ')
echo "✓ $name: $tables tables, sha256 $sha"

emit() {
  if [ -n "${GITHUB_OUTPUT:-}" ]; then echo "$1" >> "$GITHUB_OUTPUT"; fi
  echo "$1"
}
emit "file=$file"
emit "manifest=$manifest"
emit "daily_key=$daily_key"
emit "monthly_key=$monthly_key"
