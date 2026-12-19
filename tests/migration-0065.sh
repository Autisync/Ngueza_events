#!/usr/bin/env bash
# =====================================================================
# Rehearsal of 0065 (slice 41c) on a database built as live is: Supabase's
# platform grants, every migration before 0065, and accounts already in it:
# a client who signed up by email (terms and privacy recorded, no 18+
# statement: it was never recorded anywhere), a client who signed up with
# Google (nothing recorded), a supplier with a booking request waiting,
# and an administrator.
#
#   * before 0065: the Google account books like anyone else, having
#     accepted nothing.
#   * 0065 changes no existing row and invents no record: every account
#     lacks the 18+ statement, the Google one everything; nobody's
#     acceptance is copied, moved or removed.
#   * after 0065 the build deployed today would be refused when its
#     clients book: the reason 0065 is applied AFTER the slice-41c deploy,
#     which asks first (lib/legal.ts acceptanceSchemaReady). What is in
#     flight is not stranded: the supplier still answers the request made
#     before, and an administrator is not stopped.
#   * what the slice-41c build probes for is absent before and present
#     after.
#   * after the screen (accept_signup_terms) the same account books.
#   * to reverse (the deploy reverted after 0065): dropping the six
#     *_require_signup_acceptance triggers is enough for the build
#     deployed today to book again.
# =====================================================================
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export PGDATABASE="${MIGRATION_TEST_DATABASE:-ngz_migtest}"

case "$PGDATABASE" in
  *test*) ;;
  *) echo "refusing to run against '$PGDATABASE' — use a disposable database"; exit 2 ;;
esac

psql -q -d postgres -c "drop database if exists \"$PGDATABASE\";" -c "create database \"$PGDATABASE\";" || exit 1
psql -q -v ON_ERROR_STOP=1 -f "$ROOT/tests/bootstrap/00_platform_grants.sql" >/dev/null || exit 1
psql -q -v ON_ERROR_STOP=1 -f "$ROOT/tests/bootstrap/00_auth_shim.sql" >/dev/null || exit 1
for f in "$ROOT"/supabase/migrations/*.sql; do
  n=$(basename "$f" | cut -c1-4)
  [[ "$n" < "0065" ]] || continue
  psql -q -v ON_ERROR_STOP=1 -f "$f" >/dev/null 2>&1 || { echo "FAIL: could not build to before 0065 ($f)"; exit 1; }
done
psql -q -v ON_ERROR_STOP=1 -f "$ROOT/tests/bootstrap/00_auth_shim.sql" >/dev/null || exit 1

EMAIL=91650000-0000-0000-0000-000000000001
GOOGLE=91650000-0000-0000-0000-000000000002
OWNER=91650000-0000-0000-0000-000000000003
ADMIN=91650000-0000-0000-0000-000000000009

# tests_user records nothing on a database without 0065: these accounts
# are as live has them.
psql -q -v ON_ERROR_STOP=1 >/dev/null <<SQL || { echo "FAIL: fixtures"; exit 1; }
begin;
select tests_user('$EMAIL', 'email@g65m.ao', 'client');
select tests_user('$GOOGLE', 'google@g65m.ao', 'client');
select tests_user('$OWNER', 'dona@g65m.ao', 'provider');
select tests_user('$ADMIN', 'admin@g65m.ao', 'admin');
insert into legal_acceptances (profile_id, document_id, context)
select '$EMAIL', id, 'signup' from legal_current where kind in ('terms', 'privacy');
insert into legal_acceptances (profile_id, document_id, context)
select '$OWNER', id, 'signup' from legal_current where kind in ('terms', 'privacy');
select tests_provider('$OWNER', 'venue', 'g65m');
insert into bookings (provider_id, client_id, resource_id, status, starts_at, ends_at)
select p.id, '$EMAIL', r.id, 'requested', now() + interval '30 days', now() + interval '30 days 10 hours'
  from providers p join resources r on r.provider_id = p.id where p.slug = 't-g65m-venue';
commit;
SQL

VENUE=$(psql -tA -c "select id from providers where slug = 't-g65m-venue'")
SPACE=$(psql -tA -c "select r.id from resources r where r.provider_id = '$VENUE'")
WAITING=$(psql -tA -c "select id from bookings where client_id = '$EMAIL'")

as_role() {
  psql -tA -v ON_ERROR_STOP=1 2>&1 <<SQL | grep -vE '^(BEGIN|ROLLBACK|SET|INSERT 0 [0-9]+|UPDATE [0-9]+)?$' | sed 's/^psql:<stdin>:[0-9]*: //' | tr '\n' ' ' | sed 's/ $//'
begin;
set local role $1;
select set_config('request.jwt.claims', case when '$2' = '' then '' else json_build_object('sub', '$2')::text end, true) \g /dev/null
$3;
rollback;
SQL
}

RC=0
check() { if [ "$2" = "$3" ]; then echo "PASS: $1"; else echo "FAIL: $1"; echo "   got:      $2"; echo "   expected: $3"; RC=1; fi; }

# What main's lib/booking.ts requestBooking() writes for a client, as that
# client: a request on a free day.
book() {
  echo "insert into bookings (provider_id, client_id, resource_id, starts_at, ends_at)
        values ('$VENUE', '$1', '$SPACE', now() + interval '$2 days', now() + interval '$2 days 10 hours')
        returning status"
}
PROBE="select to_regprocedure('public.signup_requirements_missing(uuid)') is not null
          and to_regprocedure('public.accept_signup_terms(uuid[], boolean)') is not null
          and to_regclass('public.age_confirmations') is not null"
LEGAL_ROWS="select count(*) || '/' || count(*) filter (where profile_id = '$EMAIL') || '/' || count(*) filter (where profile_id = '$GOOGLE') from legal_acceptances"

# ---- before 0065 -------------------------------------------------------------
check "before 0065: the Google account books, having accepted nothing" \
  "$(as_role authenticated "$GOOGLE" "$(book "$GOOGLE" 40)")" "requested"
check "before 0065: the slice-41c build finds nothing to ask with, so asks nobody" \
  "$(psql -tA -c "$PROBE")" "f"
BEFORE_LEGAL="$(psql -tA -c "$LEGAL_ROWS")"

# ---- 0065 ----------------------------------------------------------------------
psql -q -v ON_ERROR_STOP=1 -f "$ROOT/supabase/migrations/0065_signup_acceptance.sql" >/dev/null 2>&1 \
  || { echo "FAIL: 0065 did not apply"; exit 1; }

check "0065: the slice-41c build finds what it asks with" "$(psql -tA -c "$PROBE")" "t"
check "0065: no acceptance is copied, moved or removed" "$(psql -tA -c "$LEGAL_ROWS")" "$BEFORE_LEGAL"
check "0065: no 18+ statement is invented" "$(psql -tA -c "select count(*) from age_confirmations")" "0"
check "0065: the email account lacks only the 18+ statement, the Google one everything" \
  "$(psql -tA -c "select signup_requirements_missing('$EMAIL')::text || ' ' || signup_requirements_missing('$GOOGLE')::text")" \
  "{age} {terms,privacy,age}"
check "0065: the request waiting is untouched" \
  "$(psql -tA -c "select status from bookings where id = '$WAITING'")" "requested"

case "$(as_role authenticated "$EMAIL" "$(book "$EMAIL" 50)")" in
  *"accept the terms and confirm you are 18 or over first"*)
    echo "PASS: 0065: a client of the build deployed today is refused (so 0065 waits for the slice-41c deploy)" ;;
  *) echo "FAIL: 0065: a client without the 18+ statement still books"; RC=1 ;;
esac
check "0065: the supplier still answers the request made before" \
  "$(as_role authenticated "$OWNER" "update bookings set status = 'accepted' where id = '$WAITING' returning status")" "accepted"
check "0065: an administrator, with nothing recorded, is not stopped" \
  "$(as_role authenticated "$ADMIN" "insert into bookings (provider_id, resource_id, status, starts_at, ends_at)
     values ('$VENUE', '$SPACE', 'blocked', now() + interval '60 days', now() + interval '60 days 10 hours') returning status")" \
  "blocked"
check "0065: after the screen, the email account books" \
  "$(as_role authenticated "$EMAIL" "select accept_signup_terms('{}', true); $(book "$EMAIL" 50)")" "{} requested"
check "0065: after the screen, the Google account books" \
  "$(as_role authenticated "$GOOGLE" "select accept_signup_terms(array(select id from legal_current where kind in ('terms', 'privacy')), true);
     $(book "$GOOGLE" 51)")" "{} requested"

# ---- to reverse ------------------------------------------------------------------
# If the slice-41c deploy is reverted after 0065, the build that comes back
# has no screen: the six *_require_signup_acceptance triggers must be dropped
# first, in a new migration. Dropping exactly those, and nothing else, must
# be enough for its clients to book again. (Rolled back here.)
check "to reverse: 0065 adds exactly six *_require_signup_acceptance triggers" \
  "$(psql -tA -c "select count(*) from pg_trigger where tgname like '%\_require\_signup\_acceptance' and not tgisinternal")" "6"
REVERSED="$(psql -tA -v ON_ERROR_STOP=1 2>&1 <<SQL | grep -vE '^(BEGIN|ROLLBACK|SET|DO|INSERT 0 [0-9]+)?$' | tr '\n' ' ' | sed 's/ $//'
begin;
do \$\$ declare t record; begin
  for t in select tgname, tgrelid::regclass as rel from pg_trigger
            where tgname like '%\_require\_signup\_acceptance' and not tgisinternal loop
    execute format('drop trigger %I on %s', t.tgname, t.rel);
  end loop;
end \$\$;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '$GOOGLE')::text, true) \g /dev/null
$(book "$GOOGLE" 70);
rollback;
SQL
)"
check "to reverse: with those triggers dropped, the Google account with nothing recorded books again (the build deployed today works)" \
  "$REVERSED" "requested"

[ "$RC" -eq 0 ] && echo "PASS: 0065 records nothing it was not told, strands nothing, and needs the slice-41c build first"
exit $RC
