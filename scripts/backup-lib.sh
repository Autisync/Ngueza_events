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

# The passwords a connection string carries, one per line: the
# user:PASSWORD@ of a URL, and every password=VALUE, whether in a URL's
# query string or in a libpq key=value conninfo (quoted or not).
backup_secrets() {
  local raw s
  raw=$(
    printf '%s\n' "$1" | sed -nE 's#^[A-Za-z][A-Za-z0-9+.-]*://[^/@:]*:([^/@]*)@.*#\1#p'
    printf '%s\n' "$1" \
      | grep -oE "password[[:space:]]*=[[:space:]]*('([^'\\\\]|\\\\.)*'|[^[:space:]&']+)" \
      | sed -E "s/^password[[:space:]]*=[[:space:]]*//; s/^'(.*)'\$/\1/" || true
  )
  # Each as given, and as libpq reads it: percent-decoded (a URL) and
  # with backslash escapes removed (a quoted conninfo value).
  while IFS= read -r s; do
    [ -n "$s" ] || continue
    printf '%s\n' "$s"
    printf '%b\n' "$(printf '%s' "$s" | sed -E 's/\\/\\\\/g; s/%([0-9A-Fa-f]{2})/\\x\1/g')"
    printf '%s\n' "$s" | sed -E 's/\\(.)/\1/g'
  done <<<"$raw" | awk 'length($0) > 0 && !seen[$0]++'
}

# stdin to stdout with every password in the connection string $1
# replaced by ***. For anything psql, pg_dump or pg_restore print: libpq
# repeats a malformed URL's tokens in its errors, password included. The
# secrets travel in the environment, not on a command line.
backup_scrub() {
  BACKUP_SCRUB_SECRETS="$(backup_secrets "$1")" awk '
    BEGIN { n = split(ENVIRON["BACKUP_SCRUB_SECRETS"], s, "\n") }
    {
      line = $0
      for (i = 1; i <= n; i++) {
        if (s[i] == "") continue
        out = ""
        while ((p = index(line, s[i])) > 0) {
          out = out substr(line, 1, p - 1) "***"
          line = substr(line, p + length(s[i]))
        }
        line = out line
      }
      print line
    }'
}

# Which server a connection string names, for a message: the host (and
# port) only, never a user, a password or anything else it carries.
backup_where_given() {
  local s="$1" host="" port=""
  case "$s" in
    *://*)
      host=$(printf '%s' "$s" | sed -E 's#^[^:]*://([^/?]*@)?([^/?]*).*#\2#')
      ;;
    *=*)
      host=$(printf '%s\n' "$s" | grep -oE "(^|[[:space:]])host[[:space:]]*=[[:space:]]*[^[:space:]']+" | sed -E 's/.*=[[:space:]]*//' | head -1)
      port=$(printf '%s\n' "$s" | grep -oE "(^|[[:space:]])port[[:space:]]*=[[:space:]]*[0-9]+" | sed -E 's/.*=[[:space:]]*//' | head -1)
      [ -z "$port" ] || host="${host:-localhost}:$port"
      ;;
  esac
  printf 'host %s' "${host:-not shown}" | backup_scrub "$s"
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

# "<database> on <host>" as the server reports it. Fails if the string
# does not connect, naming only the host it gives; what psql said is
# shown with every password in the string replaced.
backup_describe() {
  local url="$1" out err rc=0
  err=$(mktemp "${TMPDIR:-/tmp}/ngueza-backup.XXXXXX")
  out=$(backup_psql "$url" -c \
    "select current_database() || ' on ' || coalesce(inet_server_addr()::text, 'local socket')" 2>"$err") || rc=$?
  if [ "$rc" -ne 0 ]; then
    backup_scrub "$url" <"$err" | sed 's/^/   /' >&2
    rm -f "$err"
    backup_fail "cannot connect to the database given ($(backup_where_given "$url"))"
  fi
  rm -f "$err"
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

# The migrations a restore replays. BACKUP_MIGRATIONS_DIR is for the drill
# (a copy with one more migration stands in for a checkout newer than the
# backup); a real restore uses the checkout's own.
backup_migrations_dir() {
  printf '%s' "${BACKUP_MIGRATIONS_DIR:-$ROOT/supabase/migrations}"
}

# "<table> <column>" for every column a data-only dump holds, read from
# its COPY headers. pg_dump leaves generated columns out of COPY, so the
# schema side below does too.
backup_dump_columns() {
  pg_restore --data-only -f - "$1" | awk '
    !inblk && /^COPY [^ ]+ \(.*\) FROM stdin;$/ {
      t = $2; sub(/^public\./, "", t); gsub(/"/, "", t)
      cols = $0; sub(/^COPY [^ ]+ \(/, "", cols); sub(/\) FROM stdin;$/, "", cols)
      n = split(cols, c, ", ")
      for (i = 1; i <= n; i++) { gsub(/"/, "", c[i]); print t, c[i] }
      inblk = 1; next
    }
    !inblk && /^COPY [^ ]+ FROM stdin;$/ { inblk = 1; next }
    inblk && $0 == "\\." { inblk = 0 }
  ' | LC_ALL=C sort
}

# The same for the ordinary tables of schema public in a database.
backup_schema_columns() {
  backup_psql "$1" -F ' ' -c "
    select c.relname, a.attname
      from pg_attribute a join pg_class c on c.oid = a.attrelid
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind = 'r'
       and a.attnum > 0 and not a.attisdropped and a.attgenerated = ''" | LC_ALL=C sort
}

# What differs between a dump's columns ($1) and a schema's ($2), one
# line each, "only in the backup: t.c" / "only in the schema: t.c".
# Empty when they match.
backup_columns_diff() {
  LC_ALL=C comm -3 <(printf '%s\n' "$1" | grep .) <(printf '%s\n' "$2" | grep .) \
    | awk -F '\t' '$1 != "" { split($1, a, " "); print "only in the backup: " a[1] "." a[2] }
                   $2 != "" { split($2, a, " "); print "only in the schema: " a[1] "." a[2] }'
}

backup_sha256() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | awk '{print $1}'
  else shasum -a 256 "$1" | awk '{print $1}'; fi
}

# The migration level of a database, by the same read-only probes
# scripts/live-migration-status.sh uses (one object each migration
# creates): the number of the last migration before the first one
# missing. Prints nothing, with a warning, if the probes cannot run.
# A probe found after the first missing one is warned about: the
# database was then changed by hand.
backup_probe_level() {
  local url="$1" sql status first last
  sql=$(awk "/<<'SQL'\$/ { on = 1; next } on && /^SQL\$/ { exit } on { print }" "$ROOT/scripts/live-migration-status.sh")
  if [ -z "$sql" ] || ! status=$(backup_psql "$url" -c "$sql" 2>/dev/null); then
    backup_warn "could not read the migration level (scripts/live-migration-status.sh's probes did not run); a restore will infer it from the backup's columns"
    return 0
  fi
  first=$(printf '%s\n' "$status" | awk '/EM FALTA/ { print $1; exit }')
  last=$(printf '%s\n' "$status" | awk -v f="$first" 'f == "" || $1 < f { l = $1 } END { print l }')
  if [ -n "$first" ] && printf '%s\n' "$status" | awk -v f="$first" '$1 > f && /aplicada/ { x = 1 } END { exit !x }'; then
    backup_warn "migration $first is missing but later ones read as applied; recording level $last, and a restore will check it against the backup's columns"
  fi
  printf '%s' "$last"
}

# key=value from a backup's .meta file, or nothing.
backup_meta_get() {
  [ -r "$1" ] || return 0
  sed -n "s/^$2=//p" "$1" | head -1
}
