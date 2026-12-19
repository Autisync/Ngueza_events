#!/usr/bin/env bash
# =====================================================================
# Rehearsal of 0063 (slice 58) on a database built as live is: Supabase's
# platform grants, every migration up to 0062, and reports already in the
# table (an anonymous one, one with a detail longer than the new form
# allows, and a client's).
#
#   * before 0063: shows the bug. A visitor, and a signed-in supplier, can
#     insert a report in a client's name (reports_insert_any).
#     And a signed-in user can rewrite their own profiles.email, which is
#     how the admin queue names an account reporter.
#   * an account with two OPEN reports of one target (possible only through
#     the old direct insert) does not stop 0063: rows from before are
#     reporter_verified = false and outside the one-open-per-account index.
#   * after 0063: the same inserts are refused by grant; the old reports
#     are untouched, and marked reporter_verified = false (anyone could
#     have chosen their reporter); and what the build deployed today does
#     with reports gives the same answers before and after: main's admin
#     queue query, the open count, resolving a report (the over-long one
#     included), who reads what. It inserts no report, so nothing it does
#     depends on the policy 0063 drops.
#   * file_report() works for a verified client, also over an open report
#     someone wrote in the client's name before 0063.
#   * a profiles.email rewritten before 0063 is put back from auth.users,
#     and a user can no longer rewrite it. Also when two rewritten profiles
#     hold each other's address (B moved away, D took B's): a single
#     UPDATE would abort 0063 on profiles_email_key.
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
  [[ "$n" < "0063" ]] || continue
  psql -q -v ON_ERROR_STOP=1 -f "$f" >/dev/null 2>&1 || { echo "FAIL: could not build to 0062 ($f)"; exit 1; }
done
psql -q -v ON_ERROR_STOP=1 -f "$ROOT/tests/bootstrap/00_auth_shim.sql" >/dev/null || exit 1

OWNER=91630000-0000-0000-0000-000000000001
CLIENT=91630000-0000-0000-0000-000000000002
ADMIN=91630000-0000-0000-0000-000000000009
FORGER=91630000-0000-0000-0000-000000000003
SWAP_B=91630000-0000-0000-0000-000000000004
SWAP_D=91630000-0000-0000-0000-000000000005

psql -q -v ON_ERROR_STOP=1 >/dev/null <<SQL || { echo "FAIL: fixtures"; exit 1; }
begin;
select tests_user('$OWNER', 'dona@g63m.ao', 'provider');
select tests_user('$CLIENT', 'cliente@g63m.ao', 'client');
select tests_user('$ADMIN', 'admin@g63m.ao', 'admin');
select tests_user('$FORGER', 'forja@g63m.ao', 'client');
select tests_user('$SWAP_B', 'bea@g63m.ao', 'client');
select tests_user('$SWAP_D', 'dan@g63m.ao', 'client');
select tests_provider('$OWNER', 'venue', 'g63m');
insert into reports (target_type, target_id, reason, detail, created_at)
select 'provider', id, 'fake_listing', 'Anónima, de antes.', now() - interval '2 days' from providers where slug = 't-g63m-venue';
insert into reports (target_type, target_id, reason, detail, created_at)
select 'provider', id, 'other', repeat('x', 1500), now() - interval '36 hours' from providers where slug = 't-g63m-venue';
insert into reports (reporter_id, target_type, target_id, reason, created_at)
select '$CLIENT', 'provider', id, 'wrong_info', now() - interval '1 day' from providers where slug = 't-g63m-venue';
commit;
SQL

VENUE=$(psql -tA -c "select id from providers where slug = 't-g63m-venue'")
CLIENT_REPORT=$(psql -tA -c "select id from reports where reporter_id = '$CLIENT'")
LONG_REPORT=$(psql -tA -c "select id from reports where char_length(detail) = 1500")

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
refused() { case "$2" in *"permission denied for"*) echo "PASS: $1";; *) echo "FAIL: $1"; echo "   got: $2"; RC=1;; esac; }

# main's lib/admin.ts reportQueue(), verbatim: what the deployed admin
# queue runs.
MAIN_QUEUE="select r.id, r.target_type, r.target_id, r.reason, r.detail, r.status, r.created_at,
              pr.email as reporter_email,
              p.name as provider_name, p.slug as provider_slug
         from reports r
         left join profiles pr on pr.id = r.reporter_id
         left join providers p on p.id = r.target_id and r.target_type = 'provider'
        where r.status in ('open','reviewing')
        order by r.created_at"

declare -a NAMES ROLES USERS SQLS EXPECT
add() { NAMES+=("$1"); ROLES+=("$2"); USERS+=("$3"); SQLS+=("$4"); EXPECT+=("$5"); }
add "an administrator reads the open queue (main's reportQueue)" authenticated "$ADMIN" \
  "select string_agg(coalesce(reporter_email::text, 'anónimo') || '/' || provider_slug, ' ' order by created_at) from ($MAIN_QUEUE) q" \
  "anónimo/t-g63m-venue anónimo/t-g63m-venue cliente@g63m.ao/t-g63m-venue"
add "an administrator's open count (main's queueCounts)" authenticated "$ADMIN" \
  "select count(*) from reports where status in ('open','reviewing')" "3"
add "an administrator resolves a report (main's resolveReport)" authenticated "$ADMIN" \
  "update reports set status = 'upheld', resolution_note = 'g63m', resolved_by = '$ADMIN', resolved_at = now()
    where id = '$CLIENT_REPORT' and status in ('open', 'reviewing') returning status" "upheld"
add "an administrator resolves an old report with a 1500-character detail (main's resolveReport)" authenticated "$ADMIN" \
  "update reports set status = 'dismissed', resolution_note = 'g63m', resolved_by = '$ADMIN', resolved_at = now()
    where id = '$LONG_REPORT' and status in ('open', 'reviewing') returning status" "dismissed"
add "the reporter reads their own report" authenticated "$CLIENT" "select count(*) from reports" "1"
add "the supplier reads no report about them" authenticated "$OWNER" "select count(*) from reports" "0"
add "a visitor reads no report" anon "" "select count(*) from reports" "0"
add "a visitor reads the supplier (provider page)" anon "" "select slug from providers where id = '$VENUE'" "t-g63m-venue"

run_paths() {
  for i in "${!NAMES[@]}"; do
    check "$1: ${NAMES[$i]}" "$(as_role "${ROLES[$i]}" "${USERS[$i]}" "${SQLS[$i]}")" "${EXPECT[$i]}"
  done
}

SPOOF="insert into reports (reporter_id, target_type, target_id, reason) values ('$CLIENT', 'provider', '$VENUE', 'offensive')"

# ---- before 0063: the bug ------------------------------------------------------
check "before 0063: a visitor files a report in a client's name (as on live)" \
  "$(as_role anon "" "$SPOOF; select 'ok'")" "ok"
check "before 0063: a supplier files a report in a client's name" \
  "$(as_role authenticated "$OWNER" "$SPOOF; select 'ok'")" "ok"
run_paths "before 0063"

FORGE="update profiles set email = 'presidente@ngueza.co.ao' where id = '$FORGER' returning email"
check "before 0063: a user rewrites their own profiles.email to someone else's address" \
  "$(as_role authenticated "$FORGER" "$FORGE")" "presidente@ngueza.co.ao"
# Kept, this time, to see 0063 put it back.
psql -q -v ON_ERROR_STOP=1 >/dev/null <<SQL || { echo "FAIL: forging the email"; exit 1; }
begin;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '$FORGER')::text, true);
$FORGE;
commit;
SQL

# B moves its profile email away, then D takes B's real address: each
# step allowed before 0063. Restoring D to dan@ is free, but restoring B
# to bea@ collides with D until D has moved.
psql -q -v ON_ERROR_STOP=1 >/dev/null <<SQL || { echo "FAIL: swapping the emails"; exit 1; }
begin;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '$SWAP_B')::text, true);
update profiles set email = 'tmp-b@g63m.ao' where id = '$SWAP_B';
commit;
begin;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '$SWAP_D')::text, true);
update profiles set email = 'bea@g63m.ao' where id = '$SWAP_D';
commit;
SQL
# The restore as one UPDATE (the first version of 0063) aborts on this.
case "$(psql -tA -v ON_ERROR_STOP=1 2>&1 <<SQL
begin;
update profiles p set email = u.email from auth.users u
 where u.id = p.id and u.email is not null and p.email is distinct from u.email;
rollback;
SQL
)" in
  *profiles_email_key*) echo "PASS: before 0063: a one-step restore aborts on two swapped profile emails" ;;
  *) echo "FAIL: before 0063: the swap fixture does not make a one-step restore collide"; RC=1 ;;
esac

# A second open report in the client's name, as the old insert allowed.
psql -q -c "insert into reports (reporter_id, target_type, target_id, reason) values ('$CLIENT', 'provider', '$VENUE', 'other')" >/dev/null

# ---- 0063 ---------------------------------------------------------------------------
OUT="$(psql -q -v ON_ERROR_STOP=1 --single-transaction -f "$ROOT/supabase/migrations/0063_reports.sql" 2>&1)" \
  || { echo "FAIL: 0063 did not apply"; echo "   got: $OUT"; exit 1; }
echo "PASS: 0063 applies over two old open reports by one account"
check "0063: both old open reports by that account are kept, unverified" \
  "$(psql -tA -c "select count(*) || '/' || count(*) filter (where reporter_verified) from reports where reporter_id = '$CLIENT'")" "2/0"
psql -q -c "delete from reports where reporter_id = '$CLIENT' and reason = 'other'" >/dev/null

check "0063: a rewritten profiles.email is back to the address the person signs in with" \
  "$(psql -tA -c "select email from profiles where id = '$FORGER'")" "forja@g63m.ao"
check "0063: two profiles holding each other's address are both back to their own" \
  "$(psql -tA -c "select string_agg(email::text, ' ' order by email) from profiles where id in ('$SWAP_B', '$SWAP_D')")" \
  "bea@g63m.ao dan@g63m.ao"
check "0063: no profile email differs from its auth email, and none is left on a placeholder" \
  "$(psql -tA -c "select count(*) from profiles p join auth.users u on u.id = p.id
                   where (u.email is not null and p.email is distinct from u.email) or p.email::text like '%@restore.invalid'")" "0"
case "$(as_role authenticated "$FORGER" "$FORGE")" in
  *"only an administrator may change"*) echo "PASS: 0063: a user can no longer rewrite their own profiles.email" ;;
  *) echo "FAIL: 0063: a user can still rewrite their own profiles.email"; RC=1 ;;
esac

refused "0063: a visitor can no longer file a report in a client's name" "$(as_role anon "" "$SPOOF")"
refused "0063: a supplier can no longer file a report in a client's name" "$(as_role authenticated "$OWNER" "$SPOOF")"
refused "0063: nor in their own name, directly" \
  "$(as_role authenticated "$OWNER" "insert into reports (reporter_id, target_type, target_id, reason) values ('$OWNER', 'provider', '$VENUE', 'other')")"
check "0063: the reports from before are untouched, and none is marked as a verified reporter" \
  "$(psql -tA -c "select count(*) || '/' || count(reporter_id) || '/' || count(reporter_email) || '/' || count(*) filter (where reporter_verified) from reports")" "3/1/0/0"
check "0063: a verified account reports through file_report(), as itself" \
  "$(as_role authenticated "$OWNER" "select file_report('provider', '$VENUE', 'offensive', null); select reporter_id || '/' || reporter_verified from reports where reason = 'offensive'")" \
  "filed $OWNER/true"
check "0063: an open report written in the client's name before does not block the client's own" \
  "$(as_role authenticated "$CLIENT" "select file_report('provider', '$VENUE', 'offensive', null)")" "filed"

run_paths "after 0063"

[ "$RC" -eq 0 ] && echo "PASS: 0063 closes the impersonation and the deployed build's report paths still work"
exit $RC
