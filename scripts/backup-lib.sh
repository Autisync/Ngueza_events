#!/usr/bin/env bash
# =====================================================================
# Shared helpers for scripts/backup-*.sh (slice 70a). Sourced, not run.
#
# Two rules every backup script keeps:
#   * a database URL is never printed. It may carry a password, and CI
#     logs and terminal scrollback outlive the incident. Scripts name a
#     database by what the server reports (current_database(), and the
#     host without credentials), never by the URL they were given;
#   * nothing here reads .env.local. The caller passes the URL.
# =====================================================================

# Print to stderr; in GitHub Actions, also as an error annotation.
backup_fail() {
  if [ "${GITHUB_ACTIONS:-}" = "true" ]; then
    echo "::error::$*" >&2
  fi
  echo "✗ $*" >&2
  exit 1
}

backup_warn() {
  if [ "${GITHUB_ACTIONS:-}" = "true" ]; then
    echo "::warning::$*" >&2
  fi
  echo "! $*" >&2
}

# A URL with any user:password@ and password=... removed, for messages
# that must say which kind of address was given without repeating it.
backup_redact() {
  printf '%s' "$1" | sed -E \
    -e 's#(://)[^@/]*@#\1***@#' \
    -e 's#([?&]password=)[^&]*#\1***#'
}

backup_require_tools() {
  local t
  for t in "$@"; do
    command -v "$t" >/dev/null 2>&1 || backup_fail "$t is not installed"
  done
}

# psql against a URL, quiet, unaligned, stopping on the first error.
# PGCONNECT_TIMEOUT keeps a wrong host from hanging a scheduled job;
# client_min_messages hides the migrations' "already exists, skipping".
backup_psql() {
  local url="$1"; shift
  PGCONNECT_TIMEOUT="${PGCONNECT_TIMEOUT:-15}" \
  PGOPTIONS="${PGOPTIONS:-} -c client_min_messages=warning" \
    psql "$url" -X -q -At -v ON_ERROR_STOP=1 "$@"
}

# "<database> on <host>" as the server reports it. Fails if the URL does
# not connect; the error psql prints names the host, never the password.
backup_describe() {
  local url="$1" out
  out=$(backup_psql "$url" -c \
    "select current_database() || ' on ' || coalesce(inet_server_addr()::text, 'local socket')") \
    || backup_fail "cannot connect to the database given ($(backup_redact "$url" | sed -E 's#^([a-z]+://[^/]*).*#\1/…#'))"
  printf '%s' "$out"
}

backup_dbname() {
  backup_psql "$1" -c "select current_database()"
}

# pg_dump and pg_restore refuse (or worse, half-work) against a server
# newer than themselves. Say so plainly before they do.
backup_check_client_version() {
  local url="$1" server client
  server=$(backup_psql "$url" -c "select current_setting('server_version_num')::int / 10000")
  client=$(pg_dump --version | sed -E 's/[^0-9]*([0-9]+).*/\1/')
  if [ "$client" -lt "$server" ]; then
    backup_fail "pg_dump is version $client but the server is $server: install postgresql-client-$server"
  fi
}

# Every ordinary table in public, one per line. Lists from these helpers
# are sorted bytewise (LC_ALL=C), whatever the database's collation, so
# join and comm can pair them.
backup_public_tables() {
  backup_psql "$1" -c "
    select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r', 'p')
     order by 1" | LC_ALL=C sort
}

# "<table> <rows>" for every ordinary table in public, sorted by table.
backup_row_counts() {
  local url="$1" sql
  sql=$(backup_psql "$url" -c "
    select coalesce(string_agg(format('select %L as t, count(*) as n from public.%I', c.relname, c.relname),
                               ' union all ' order by c.relname), 'select null, null where false')
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r', 'p')")
  backup_psql "$url" -F ' ' -c "select t, n from ($sql) x" | LC_ALL=C sort
}

# "<table> <rows> <md5>" for every ordinary table in public: the md5 of
# every row's text form, in a stable order. Reads every row, so meant for
# the drill's small seeded databases, not for a large live one.
backup_row_checksums() {
  local url="$1" sql
  sql=$(backup_psql "$url" -c "
    select coalesce(string_agg(format(
             'select %L as t, count(*) as n, md5(coalesce(string_agg(x::text, E''\n'' order by x::text collate \"C\"), '''')) as h from public.%I x',
             c.relname, c.relname), ' union all ' order by c.relname), 'select null, null, null where false')
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r', 'p')")
  backup_psql "$url" -F ' ' -c "select t, n, h from ($sql) x" | LC_ALL=C sort
}

# "<table> <rows>" for every table in a data-only custom-format dump,
# read from the dump itself: the counts are exactly the snapshot pg_dump
# took, which a count against a live source a minute later is not. COPY
# text format escapes newlines inside values, so one line is one row.
backup_dump_counts() {
  pg_restore --data-only -f - "$1" | awk '
    /^COPY [^ ]+ .* FROM stdin;$/ {
      t = $2; sub(/^public\./, "", t); gsub(/"/, "", t); n = 0; inblk = 1; next
    }
    inblk && $0 == "\\." { print t, n; inblk = 0; next }
    inblk { n++ }
  ' | LC_ALL=C sort
}
