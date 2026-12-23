#!/usr/bin/env bash
# =====================================================================
# Rehearsal of 0064 (slice 58b) on a database built as live is: Supabase's
# platform grants, every migration up to 0063, a visitor's report pending
# confirmation and the mailbox windows it counted.
#
#   * before 0064: shows the gap. One IP has the form mail as many
#     addresses as it types: five fresh mailboxes from one IP, five mails.
#   * applies 0064 over a pending report and the counters it left.
#   * the build deployed today calls request_report_confirmation() with 7
#     arguments (main's lib/reports.ts, verbatim): that still resolves,
#     answers pending and mails, and its requests share the 'unknown' IP
#     allowance until the deploy, so they too stop at 3 mails an hour;
#   * the new build passes the IP: 3 mails an hour from one IP, the 4th
#     answered pending and not mailed; the pending report from before
#     0064 still confirms; the mailbox windows from before still count;
#   * grants: still the server's only (service_role), not a visitor's or a
#     signed-in user's; no 7-argument function is left behind.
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
  [[ "$n" < "0064" ]] || continue
  psql -q -v ON_ERROR_STOP=1 -f "$f" >/dev/null 2>&1 || { echo "FAIL: could not build to 0063 ($f)"; exit 1; }
done
psql -q -v ON_ERROR_STOP=1 -f "$ROOT/tests/bootstrap/00_auth_shim.sql" >/dev/null || exit 1

OWNER=91640000-0000-0000-0000-000000000001
CLIENT=91640000-0000-0000-0000-000000000002
TOKEN_BEFORE=$(printf 'b0%.0s' $(seq 32))

psql -q -v ON_ERROR_STOP=1 >/dev/null <<SQL || { echo "FAIL: fixtures"; exit 1; }
select tests_user('$OWNER', 'dona@g64m.ao', 'provider');
select tests_user('$CLIENT', 'cliente@g64m.ao', 'client');
select tests_provider('$OWNER', 'venue', 'g64m');
SQL
VENUE=$(psql -tA -c "select id from providers where slug = 't-g64m-venue'")

RC=0
check() { if [ "$2" = "$3" ]; then echo "PASS: $1"; else echo "FAIL: $1"; echo "   got:      $2"; echo "   expected: $3"; RC=1; fi; }

as_server() {
  psql -tA -v ON_ERROR_STOP=1 2>&1 <<SQL | grep -vE '^(BEGIN|COMMIT|SET)?$' | sed 's/^psql:<stdin>:[0-9]*: //' | tr '\n' ' ' | sed 's/ $//'
begin;
set local role service_role;
$1;
commit;
SQL
}

# main's lib/reports.ts requestVisitorReport(), verbatim but for the
# parameters: what the deployed build runs.
MAIN_CALL() {
  echo "select outcome || '/' || send_mail from request_report_confirmation('$1', 'provider', '$VENUE',
          'fake_listing', null, '$2', 24)"
}

# ---- before 0064: the gap ------------------------------------------------------
# A visitor's report held before the migration, with the mailbox counters
# it left, to confirm after.
check "before 0064: a visitor's report is held (main's call)" \
  "$(as_server "$(MAIN_CALL antes@g64m.ao "$TOKEN_BEFORE")")" "pending/true"
SENT=0
for i in 1 2 3 4 5; do
  [ "$(as_server "$(MAIN_CALL "canhao$i@g64m.ao" "$(printf "a$i%.0s" $(seq 32))")")" = "pending/true" ] && SENT=$((SENT + 1))
done
check "before 0064: five fresh mailboxes from one sender are all mailed (no per-IP cap on mail)" "$SENT" "5"
psql -q -c "delete from rate_limit_hits where bucket like 'report:%' and key <> encode(sha256(convert_to('report:email:h', 'UTF8') || '\\x00'::bytea || convert_to('antes@g64m.ao', 'UTF8')), 'hex')" >/dev/null

# ---- 0064 -----------------------------------------------------------------------
OUT="$(psql -q -v ON_ERROR_STOP=1 --single-transaction -f "$ROOT/supabase/migrations/0064_report_mail_ip_limit.sql" 2>&1)" \
  || { echo "FAIL: 0064 did not apply"; echo "   got: $OUT"; exit 1; }
echo "PASS: 0064 applies over a pending report and the counters it left"

check "0064: one request_report_confirmation() is left, with the IP last" \
  "$(psql -tA -c "select string_agg(oid::regprocedure::text, ' ') from pg_proc where proname = 'request_report_confirmation'")" \
  "request_report_confirmation(text,text,uuid,text,text,text,integer,text)"
check "0064: only the server may call it" \
  "$(psql -tA -c "select string_agg(r || '=' || has_function_privilege(r, 'request_report_confirmation(text, text, uuid, text, text, text, integer, text)', 'execute'), ' ' order by r)
                   from unnest(array['anon', 'authenticated', 'service_role']) r")" \
  "anon=false authenticated=false service_role=true"

# The deployed build, between the apply and the deploy: 7 arguments still
# resolve; with no IP its requests share the 'unknown' allowance.
OLD=""
for i in 1 2 3 4; do
  OLD="$OLD $(as_server "$(MAIN_CALL "velha$i@g64m.ao" "$(printf "c$i%.0s" $(seq 32))")")"
done
check "0064: the deployed build's 7-argument call still works, and without an IP stops at 3 mails" \
  "${OLD# }" "pending/true pending/true pending/true pending/false"

# The new build passes the IP.
NEW_CALL() {
  echo "select outcome || '/' || send_mail from request_report_confirmation('$1', 'provider', '$VENUE',
          'fake_listing', null, '$2', 24, '$3')"
}
NEW=""
for i in 1 2 3 4; do
  NEW="$NEW $(as_server "$(NEW_CALL "nova$i@g64m.ao" "$(printf "d$i%.0s" $(seq 32))" 41.64.0.1)")"
done
check "0064: one IP gets 3 mails an hour; the 4th is told pending and not mailed" \
  "${NEW# }" "pending/true pending/true pending/true pending/false"
check "0064: another IP is not affected" \
  "$(as_server "$(NEW_CALL outra@g64m.ao "$(printf 'e1%.0s' $(seq 32))" 41.64.0.2)")" "pending/true"

check "0064: the mailbox counted before 0064 still counts (2 more this hour, then none)" \
  "$(for i in 1 2 3; do as_server "$(NEW_CALL antes@g64m.ao "$(printf "f$i%.0s" $(seq 32))" "41.64.1.$i")"; printf ' '; done | sed 's/ $//')" \
  "pending/true pending/true pending/false"
check "0064: a link mailed before 0064 still confirms" \
  "$(as_server "select confirm_report('$TOKEN_BEFORE')")" "confirmed"

[ "$RC" -eq 0 ] && echo "PASS: 0064 caps mails per IP, and the deployed build's report path still works"
exit $RC
