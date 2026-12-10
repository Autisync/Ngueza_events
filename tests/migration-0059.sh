#!/usr/bin/env bash
# =====================================================================
# Rehearsal of 0059 (slice 40b) on a database that already has sessions,
# the way live will meet it.
#
# Builds a disposable database to 0058, signs people in (auth.sessions
# rows of various ages, as Supabase leaves them), applies 0059, and checks:
#   * every existing session gets an activity row, starting from its last
#     token refresh, so the deploy does not sign out people who used the
#     site recently just because they signed in long ago;
#   * a session that really has been idle past its limit is still cut;
#   * a session already past the 30-day absolute limit is cut;
#   * what today's build does keeps working: a client registering a
#     business keeps their session, and an administrator suspending an
#     account ends that account's sessions (the refresh then fails).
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
  [[ "$n" > "0058" ]] && continue
  psql -q -v ON_ERROR_STOP=1 -f "$f" >/dev/null 2>&1 || { echo "FAIL: could not build to 0058 ($f)"; exit 1; }
done
psql -q -v ON_ERROR_STOP=1 -f "$ROOT/tests/bootstrap/00_auth_shim.sql" >/dev/null || exit 1

USER1=91759000-0000-0000-0000-000000000001
USER2=91759000-0000-0000-0000-000000000002
ADMIN=91759000-0000-0000-0000-000000000009
# Signed in 20 days ago, token last refreshed yesterday: in use.
S_RECENT=91759000-0000-0000-0001-000000000001
# Signed in 20 days ago, last refreshed 15 days ago: idle past 14 days.
S_IDLE=91759000-0000-0000-0001-000000000002
# Signed in 40 days ago, refreshed an hour ago: past the 30-day limit.
S_OLD=91759000-0000-0000-0001-000000000003
# Signed in an hour ago, never refreshed.
S_NEW=91759000-0000-0000-0001-000000000004
S_USER2=91759000-0000-0000-0002-000000000001
S_ADMIN=91759000-0000-0000-0009-000000000001

psql -q -v ON_ERROR_STOP=1 >/dev/null <<SQL || { echo "FAIL: fixtures"; exit 1; }
begin;
select tests_user('$USER1', 'um@g59m.ao', 'client');
select tests_user('$USER2', 'dois@g59m.ao', 'client');
select tests_user('$ADMIN', 'admin@g59m.ao', 'admin');
insert into auth.sessions (id, user_id, created_at, updated_at, refreshed_at, aal) values
  ('$S_RECENT', '$USER1', now() - interval '20 days', now() - interval '1 day',
   (now() - interval '1 day') at time zone 'UTC', 'aal1'),
  ('$S_IDLE',   '$USER1', now() - interval '20 days', now() - interval '15 days',
   (now() - interval '15 days') at time zone 'UTC', 'aal1'),
  ('$S_OLD',    '$USER1', now() - interval '40 days', now() - interval '1 hour',
   (now() - interval '1 hour') at time zone 'UTC', 'aal1'),
  ('$S_NEW',    '$USER1', now() - interval '1 hour', now() - interval '1 hour', null, 'aal1'),
  ('$S_USER2',  '$USER2', now() - interval '1 hour', now() - interval '1 hour', null, 'aal1'),
  ('$S_ADMIN',  '$ADMIN', now() - interval '10 minutes', now() - interval '10 minutes', null, 'aal1');
insert into auth.refresh_tokens (token, user_id, revoked, created_at, session_id)
select md5(id::text), user_id::text, false, created_at, id from auth.sessions;
commit;
SQL

# One statement as one person on one session; prints the result, or the error.
as_on() {
  psql -tA -v ON_ERROR_STOP=1 2>&1 <<SQL | grep -vE '^(BEGIN|COMMIT|SET)?$' | tr '\n' ' ' | sed 's/ $//'
begin;
set role authenticated;
select tests_login_on('$1', '$2') \g /dev/null
$3;
commit;
SQL
}
q() { psql -tA -c "$1"; }

RC=0
check() { if [ "$2" = "$3" ]; then echo "PASS: $1"; else echo "FAIL: $1"; echo "   got:      $2"; echo "   expected: $3"; RC=1; fi; }

psql -q -v ON_ERROR_STOP=1 -f "$ROOT/supabase/migrations/0059_sessions.sql" >/dev/null 2>&1 \
  || { echo "FAIL: 0059 did not apply"; exit 1; }

check "0059: every existing session has an activity row" \
  "$(q "select count(*) from auth.sessions s where not exists (select 1 from session_activity a where a.session_id = s.id)")" "0"
check "0059: activity starts from the last refresh, not from signing in" \
  "$(q "select (last_seen_at = (select updated_at from auth.sessions where id = '$S_RECENT')) from session_activity where session_id = '$S_RECENT'")" "t"
check "0059: a session signed in 20 days ago and used yesterday survives the deploy" \
  "$(as_on "$USER1" "$S_RECENT" "select session_check('$S_RECENT')")" "ok"
check "0059: a session idle for 15 days is cut" \
  "$(as_on "$USER1" "$S_IDLE" "select session_check('$S_IDLE')")" "idle"
check "0059: a session signed in 40 days ago is cut, however active" \
  "$(as_on "$USER1" "$S_OLD" "select session_check('$S_OLD')")" "expired"
check "0059: a session signed in an hour ago is fine" \
  "$(as_on "$USER1" "$S_NEW" "select session_check('$S_NEW')")" "ok"
check "0059: the cut sessions are gone, with their refresh tokens" \
  "$(q "select count(*) from auth.sessions where id in ('$S_IDLE', '$S_OLD')") $(q "select count(*) from auth.refresh_tokens where session_id in ('$S_IDLE', '$S_OLD')")" "0 0"
check "0059: the person sees the two sessions left" \
  "$(as_on "$USER1" "$S_NEW" "select count(*) from my_sessions()")" "2"

# Today's build, unchanged, after 0059.
psql -q -v ON_ERROR_STOP=1 >/dev/null <<SQL || { echo "FAIL: supplier fixture"; exit 1; }
select tests_provider('$USER2', 'service', 'g59m');
SQL
check "0059: today's onboarding (client becomes supplier) keeps the session" \
  "$(as_on "$USER2" "$S_USER2" "update profiles set role = 'provider' where id = '$USER2' and role = 'client'") $(q "select count(*) from auth.sessions where id = '$S_USER2'")" "UPDATE 1 1"
check "0059: today's suspension by an administrator ends the account's sessions" \
  "$(as_on "$ADMIN" "$S_ADMIN" "update profiles set status = 'suspended' where id = '$USER1'") $(q "select count(*) from auth.sessions where user_id = '$USER1'")" "UPDATE 1 0"

exit $RC
