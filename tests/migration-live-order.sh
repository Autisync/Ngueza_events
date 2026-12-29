#!/usr/bin/env bash
# =====================================================================
# Live order and file order end in the same schema.
#
# A fresh database (CI, a new environment, a restore drill) applies the
# migrations in file order. Live does not: a slice written first and
# merged late lands after higher-numbered migrations already applied
# there. scripts/live-migration-status.sh names those migrations in LATE.
# A migration that looks at what exists when it runs (0081 section 11
# loops over every RLS table) then sees a different database on live than
# in file order, and the two schemas drift apart without any test failing.
#
# This builds both and diffs pg_dump --schema-only:
#   * file order: every migration in file order;
#   * live order: every migration NOT in LATE in file order, then the LATE
#     ones in file order.
# The true live history is a little different (0081 and 0082 went in
# before 0073), but every migration not in LATE is already applied on
# live; what is still to come is the LATE ones, in file order, on top of
# all the rest. That is the order modelled here.
#
# Both databases get the same bootstrap as scripts/db-reset.sh: platform
# grants, the auth shim before and again after the migrations. No seed.
# Any difference fails and prints the diff.
# =====================================================================
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BASE="${TEST_DATABASE:-ngueza_test}"
DB_FILE="${BASE}_lofile"
DB_LIVE="${BASE}_lolive"

case "$BASE" in
  *prod*|*production*) echo "refusing to run against '$BASE'"; exit 2 ;;
esac

STATUS_SCRIPT="$ROOT/scripts/live-migration-status.sh"
LATE_LINE=$(grep -E '^LATE="[^"]*"' "$STATUS_SCRIPT" | head -1)
if [ -z "$LATE_LINE" ]; then
  echo "FAIL: no LATE=\"...\" line in scripts/live-migration-status.sh; cannot model the live order"
  exit 1
fi
LATE=$(echo "$LATE_LINE" | sed -E 's/^LATE="([^"]*)".*/\1/')
LATE=" $(echo $LATE) "
for n in $LATE; do
  case "$n" in
    [0-9][0-9][0-9][0-9]) ;;
    *) echo "FAIL: LATE holds '$n', not a four-digit migration number"; exit 1 ;;
  esac
  ls "$ROOT"/supabase/migrations/"$n"_*.sql >/dev/null 2>&1 \
    || { echo "FAIL: LATE names $n, but there is no supabase/migrations/${n}_*.sql"; exit 1; }
done

TMP=$(mktemp -d "${TMPDIR:-/tmp}/live-order.XXXXXX")
cleanup() {
  psql -q -d postgres -c "drop database if exists \"$DB_FILE\";" -c "drop database if exists \"$DB_LIVE\";" >/dev/null 2>&1
  rm -rf "$TMP"
}
trap cleanup EXIT

FILE_ORDER=""
EARLY=""
LATE_FILES=""
for f in "$ROOT"/supabase/migrations/*.sql; do
  FILE_ORDER="$FILE_ORDER $f"
  n=$(basename "$f" | cut -c1-4)
  case "$LATE" in
    *" $n "*) LATE_FILES="$LATE_FILES $f" ;;
    *) EARLY="$EARLY $f" ;;
  esac
done

build() {
  local db=$1; shift
  psql -q -d postgres -c "drop database if exists \"$db\";" -c "create database \"$db\";" >/dev/null 2>"$TMP/err" \
    || { echo "FAIL: could not create $db"; cat "$TMP/err"; return 1; }
  psql -q -d "$db" -v ON_ERROR_STOP=1 -f "$ROOT/tests/bootstrap/00_platform_grants.sql" >/dev/null 2>"$TMP/err" \
    && psql -q -d "$db" -v ON_ERROR_STOP=1 -f "$ROOT/tests/bootstrap/00_auth_shim.sql" >/dev/null 2>>"$TMP/err" \
    || { echo "FAIL: bootstrap of $db"; grep -m5 ERROR "$TMP/err"; return 1; }
  local f
  for f in "$@"; do
    psql -q -d "$db" -v ON_ERROR_STOP=1 -f "$f" >/dev/null 2>"$TMP/err" \
      || { echo "FAIL: $db stopped at $(basename "$f")"; grep -m5 ERROR "$TMP/err"; return 1; }
  done
  psql -q -d "$db" -v ON_ERROR_STOP=1 -f "$ROOT/tests/bootstrap/00_auth_shim.sql" >/dev/null 2>"$TMP/err" \
    || { echo "FAIL: auth shim after the migrations on $db"; grep -m5 ERROR "$TMP/err"; return 1; }
}

dump() {
  pg_dump --schema-only --no-owner -d "$1" 2>"$TMP/err" > "$TMP/raw" \
    || { echo "FAIL: pg_dump of $1"; cat "$TMP/err"; return 1; }
  grep -vE '^--|^\\(restrict|unrestrict)( |$)' "$TMP/raw" | sed '/^$/d' > "$2"
}

# shellcheck disable=SC2086
build "$DB_FILE" $FILE_ORDER || exit 1
# shellcheck disable=SC2086
build "$DB_LIVE" $EARLY $LATE_FILES || exit 1
dump "$DB_FILE" "$TMP/file.sql" || exit 1
dump "$DB_LIVE" "$TMP/live.sql" || exit 1

if diff -u "$TMP/file.sql" "$TMP/live.sql" > "$TMP/diff"; then
  echo "ok: file order and live order (late:$(echo $LATE | sed 's/^/ /')) end in the same schema"
  exit 0
fi
echo "FAIL: file order and live order (late:$(echo $LATE | sed 's/^/ /')) end in different schemas"
echo "      (--- file order, +++ live order)"
cat "$TMP/diff"
exit 1
