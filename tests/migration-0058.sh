#!/usr/bin/env bash
# =====================================================================
# Rehearsal of 0057 and 0058 (slice 55b) on a database that has
# suppliers, in the order live will meet them.
#
# This builds a disposable database to 0056, writes suppliers, and runs
# the queries both builds make as the signed-in user (the painel list,
# the upload routes' and service areas' ownership check, the admin review
# page and queue, the admin console's email search, quote matching), then
# checks:
#   * with 0057 alone, the slice-55 build's queries still work and the new
#     build's queries give the same answers: 0057 is safe to apply first;
#   * with 0058, the slice-55 build's queries are refused (which is why
#     0058 waits for the deploy), the new build's queries still give the
#     same answers, and a signed-in stranger can no longer read who owns a
#     supplier.
#
# The OLD_* queries are representative, cut down to the part that touches
# the five columns; they are not origin/main's code verbatim. The full
# check of the deployed build is its own integration suite run against a
# database migrated to 0057 only (slice 55b's PR records that run).
# =====================================================================
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export PGDATABASE="${MIGRATION_TEST_DATABASE:-ngz_migtest}"

case "$PGDATABASE" in
  *test*) ;;
  *) echo "refusing to run against '$PGDATABASE' — use a disposable database"; exit 2 ;;
esac

psql -q -d postgres -c "drop database if exists \"$PGDATABASE\";" -c "create database \"$PGDATABASE\";" || exit 1
psql -q -v ON_ERROR_STOP=1 -f "$ROOT/tests/bootstrap/00_auth_shim.sql" >/dev/null || exit 1
for f in "$ROOT"/supabase/migrations/*.sql; do
  n=$(basename "$f" | cut -c1-4)
  [[ "$n" > "0056" ]] && continue
  psql -q -v ON_ERROR_STOP=1 -f "$f" >/dev/null 2>&1 || { echo "FAIL: could not build to 0056 ($f)"; exit 1; }
done
psql -q -v ON_ERROR_STOP=1 -f "$ROOT/tests/bootstrap/00_auth_shim.sql" >/dev/null || exit 1

OWNER=91580000-0000-0000-0000-000000000001
STRANGER=91580000-0000-0000-0000-000000000002
CLIENT=91580000-0000-0000-0000-000000000003
ADMIN=91580000-0000-0000-0000-000000000009

# ---- suppliers, as live has them ------------------------------------------
# A published venue with a contact email; an unpublished service an
# administrator rejected; the stranger's own venue; an open request the
# venue matches.
psql -q -v ON_ERROR_STOP=1 >/dev/null <<SQL || { echo "FAIL: fixtures"; exit 1; }
begin;
select tests_user('$OWNER', 'dona@g58m.ao', 'provider');
select tests_user('$STRANGER', 'outro@g58m.ao', 'provider');
select tests_user('$CLIENT', 'cliente@g58m.ao', 'client');
select tests_user('$ADMIN', 'admin@g58m.ao', 'admin');
select tests_provider('$OWNER', 'venue', 'g58m');
select tests_provider('$OWNER', 'service', 'g58m', false);
select tests_provider('$STRANGER', 'venue', 'g58mx');
update providers set email = 'reservas@g58m.ao', created_at = now() - interval '1 day' where slug = 't-g58m-venue';
insert into quote_requests (client_id, category_id, location_id, description)
select '$CLIENT', category_id, location_id, 'Preciso de um salão (g58m)' from providers where slug = 't-g58m-venue';
set role authenticated;
select tests_login_as('$ADMIN');
update providers set verification_status = 'rejected', rejection_reason = 'Documento ilegível'
 where slug = 't-g58m-service';
reset role;
commit;
SQL

VENUE=$(psql -tA -c "select id from providers where slug = 't-g58m-venue'")
SERVICE=$(psql -tA -c "select id from providers where slug = 't-g58m-service'")

# One query as one signed-in person; prints the rows, or the error.
as_user() {
  psql -tA -v ON_ERROR_STOP=1 2>&1 <<SQL | grep -vE '^(BEGIN|ROLLBACK|SET)?$' | tr '\n' ' ' | sed 's/ $//'
begin;
set role authenticated;
select tests_login_as('$1') \g /dev/null
$2;
rollback;
SQL
}

# The slice-55 build's queries (main before this slice).
OLD_PAINEL="select p.slug, coalesce(p.rejection_reason, '-') from providers p where p.owner_id = '$OWNER' order by p.created_at"
OLD_OWNS="select count(*) from providers where id = '$VENUE' and owner_id = '$OWNER'"
OLD_AREAS="select 1 from providers where id = '$VENUE' and owner_id = '$OWNER'"
OLD_ADMIN="select pr.email, coalesce(p.rejection_reason, '-') from providers p join profiles pr on pr.id = p.owner_id where p.id = '$SERVICE'"
OLD_QUEUE="select pr.email from providers p join profiles pr on pr.id = p.owner_id where p.verification_status = 'rejected' order by coalesce(p.submitted_at, p.updated_at)"
OLD_CONSOLE="select slug from providers where name ilike '%nada%' or email ilike '%reservas@g58m%'"
# The slice-55b build's queries (lib/painel.ts, app/api/painel/*, lib/admin.ts, lib/console.ts).
NEW_PAINEL="select p.slug, coalesce((select pv.rejection_reason from provider_private(p.id) pv), '-') from providers p where p.id in (select owned_provider_ids()) order by p.created_at"
NEW_OWNS="select count(*) from providers where id = '$VENUE' and owns_provider(id)"
NEW_ADMIN="select pr.email, coalesce(pv.rejection_reason, '-') from providers p cross join lateral provider_private(p.id) pv join profiles pr on pr.id = pv.owner_id where p.id = '$SERVICE'"
NEW_QUEUE="select pr.email from providers p cross join lateral provider_private(p.id) pv join profiles pr on pr.id = pv.owner_id where p.verification_status = 'rejected' order by coalesce(p.submitted_at, p.updated_at)"
NEW_CONSOLE="select p.slug from providers p where p.name ilike '%nada%' or p.id in (select provider_ids_by_email('%reservas@g58m%'))"
QUOTES="select count(*) from quote_requests where description = 'Preciso de um salão (g58m)'"
LEAK="select owner_id from providers where id = '$VENUE'"

PAINEL_ROWS="t-g58m-venue|- t-g58m-service|Documento ilegível"

RC=0
check() { if [ "$2" = "$3" ]; then echo "PASS: $1"; else echo "FAIL: $1"; echo "   got:      $2"; echo "   expected: $3"; RC=1; fi; }
refused() { case "$2" in *"permission denied for table providers"*) echo "PASS: $1";; *) echo "FAIL: $1"; echo "   got: $2"; RC=1;; esac; }

# ---- 0057: expand ------------------------------------------------------------
psql -q -v ON_ERROR_STOP=1 -f "$ROOT/supabase/migrations/0057_provider_private_read.sql" >/dev/null 2>&1 \
  || { echo "FAIL: 0057 did not apply"; exit 1; }

check "0057: the slice-55 painel still lists the owner's suppliers, rejection reason included" \
  "$(as_user "$OWNER" "$OLD_PAINEL")" "$PAINEL_ROWS"
check "0057: the slice-55 upload check still recognises the owner" "$(as_user "$OWNER" "$OLD_OWNS")" "1"
check "0057: the slice-55 service-areas check still recognises the owner" "$(as_user "$OWNER" "$OLD_AREAS")" "1"
check "0057: the slice-55 admin queue still names the owner" "$(as_user "$ADMIN" "$OLD_QUEUE")" "dona@g58m.ao"
check "0057: the slice-55 admin review page still names the owner" \
  "$(as_user "$ADMIN" "$OLD_ADMIN")" "dona@g58m.ao|Documento ilegível"
check "0057: the slice-55 console still finds a supplier by email" "$(as_user "$ADMIN" "$OLD_CONSOLE")" "t-g58m-venue"
check "0057: the new painel query gives the same list" "$(as_user "$OWNER" "$NEW_PAINEL")" "$PAINEL_ROWS"
check "0057: the new painel query gives the stranger only their own" \
  "$(as_user "$STRANGER" "$NEW_PAINEL")" "t-g58mx-venue|-"
check "0057: the new upload check" "$(as_user "$OWNER" "$NEW_OWNS") $(as_user "$STRANGER" "$NEW_OWNS")" "1 0"
check "0057: the new admin review query" "$(as_user "$ADMIN" "$NEW_ADMIN")" "dona@g58m.ao|Documento ilegível"
check "0057: the new admin queue query" "$(as_user "$ADMIN" "$NEW_QUEUE")" "dona@g58m.ao"
check "0057: the new console query" "$(as_user "$ADMIN" "$NEW_CONSOLE")" "t-g58m-venue"
check "0057: the matching supplier reads the request; the stranger does not" \
  "$(as_user "$OWNER" "$QUOTES") $(as_user "$STRANGER" "$QUOTES")" "1 0"

# ---- 0058: contract (after the deploy) -------------------------------------------
psql -q -v ON_ERROR_STOP=1 -f "$ROOT/supabase/migrations/0058_provider_private_columns.sql" >/dev/null 2>&1 \
  || { echo "FAIL: 0058 did not apply"; exit 1; }

refused "0058: a signed-in stranger can no longer read who owns a supplier" "$(as_user "$STRANGER" "$LEAK")"
refused "0058: the slice-55 painel is refused (so 0058 waits for the deploy)" "$(as_user "$OWNER" "$OLD_PAINEL")"
refused "0058: the slice-55 upload check is refused" "$(as_user "$OWNER" "$OLD_OWNS")"
refused "0058: the slice-55 admin review page is refused" "$(as_user "$ADMIN" "$OLD_ADMIN")"
refused "0058: the slice-55 admin queue is refused" "$(as_user "$ADMIN" "$OLD_QUEUE")"
refused "0058: the slice-55 service-areas check is refused" "$(as_user "$OWNER" "$OLD_AREAS")"
refused "0058: the slice-55 console search is refused" "$(as_user "$ADMIN" "$OLD_CONSOLE")"
check "0058: the new painel query gives the same list" "$(as_user "$OWNER" "$NEW_PAINEL")" "$PAINEL_ROWS"
check "0058: the new upload check" "$(as_user "$OWNER" "$NEW_OWNS") $(as_user "$STRANGER" "$NEW_OWNS")" "1 0"
check "0058: the new admin review query" "$(as_user "$ADMIN" "$NEW_ADMIN")" "dona@g58m.ao|Documento ilegível"
check "0058: the new admin queue query" "$(as_user "$ADMIN" "$NEW_QUEUE")" "dona@g58m.ao"
check "0058: the new console query finds nothing for a non-administrator" "$(as_user "$STRANGER" "$NEW_CONSOLE")" ""
check "0058: the new console query" "$(as_user "$ADMIN" "$NEW_CONSOLE")" "t-g58m-venue"
check "0058: the matching supplier still reads the request; the stranger does not" \
  "$(as_user "$OWNER" "$QUOTES") $(as_user "$STRANGER" "$QUOTES")" "1 0"

[ "$RC" -eq 0 ] && echo "PASS: 0057 is safe before the deploy; 0058 closes the columns after it"
exit $RC
