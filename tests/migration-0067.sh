#!/usr/bin/env bash
# =====================================================================
# Rehearsal of 0067 (slice 35b) on a database built as live is: Supabase's
# platform grants, every migration before 0067, and the data 0067 meets:
#
#   * a refund dispute recorded before 0067, and a statement the client
#     confirmed: after 0067 the dispute has exactly one help request,
#     with a 48-hour deadline counted from the migration, a message that
#     says it was opened late and when the dispute was made, and the team
#     emailed for it; the confirmed one has none;
#   * an account already suspended (no reason, as main suspends): 0067
#     emails nobody and gives it no reason; reinstating it afterwards
#     sends one email;
#   * a newsletter row unsubscribed 40 days ago: 0067 itself deletes
#     nothing (that is the daily job's), and the purge then does;
#   * values a neighbouring migration added to the outbox's kinds and the
#     audit trail's targets survive 0067's widening of the same CHECKs;
#   * what the build deployed today does gives the same answers after
#     0067: main's setAccountStatus (no reason: the email says none was
#     given), supportQueue, the help form, answerRefund (which now also
#     opens a request), and job_health.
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
  [[ "$n" < "0067" ]] || continue
  psql -q -v ON_ERROR_STOP=1 -f "$f" >/dev/null 2>&1 || { echo "FAIL: could not build to 0066 ($f)"; exit 1; }
done
psql -q -v ON_ERROR_STOP=1 -f "$ROOT/tests/bootstrap/00_auth_shim.sql" >/dev/null || exit 1

OWNER=91670000-0000-0000-0000-0000000000a1
CLIENT=91670000-0000-0000-0000-0000000000a2
SUSPENDED=91670000-0000-0000-0000-0000000000a3
LATER=91670000-0000-0000-0000-0000000000a4
ADMIN=91670000-0000-0000-0000-0000000000a9

psql -q -v ON_ERROR_STOP=1 >/dev/null <<SQL || { echo "FAIL: fixtures"; exit 1; }
begin;
select tests_user('$OWNER', 'dona@g67m.ao', 'provider');
select tests_user('$CLIENT', 'cliente@g67m.ao', 'client');
select tests_user('$SUSPENDED', 'suspensa@g67m.ao', 'client');
select tests_user('$LATER', 'depois@g67m.ao', 'client');
select tests_user('$ADMIN', 'admin@g67m.ao', 'admin');
select tests_provider('$OWNER', 'venue', 'g67m');
insert into bookings (provider_id, client_id, resource_id, status, starts_at, ends_at, cancellation_reason)
select p.id, '$CLIENT', r.id, 'cancelled_provider', now() + interval '10 days', now() + interval '11 days', 'Avaria.'
  from providers p join resources r on r.provider_id = p.id where p.slug = 't-g67m-venue';
insert into refund_attestations (booking_id, amount_minor, method, sent_by, created_at, client_response, client_note, responded_at)
select b.id, 3000000, 'transferencia', '$OWNER', timestamptz '2026-12-10 09:00+01', 'disputed', 'Nada chegou.',
       timestamptz '2026-12-12 10:00+01'
  from bookings b where b.client_id = '$CLIENT';
insert into refund_attestations (booking_id, amount_minor, method, sent_by, client_response, responded_at)
select b.id, 50000, 'numerario', '$OWNER', 'received', now() - interval '1 day'
  from bookings b where b.client_id = '$CLIENT';
-- One more, still unanswered, for main's answerRefund after 0067.
insert into refund_attestations (booking_id, amount_minor, method, sent_by)
select b.id, 70000, 'multicaixa_express', '$OWNER' from bookings b where b.client_id = '$CLIENT';
update profiles set status = 'suspended' where id = '$SUSPENDED';
insert into newsletter_subscribers (email, status, unsubscribed_at, source)
values ('saiu@g67m.ao', 'unsubscribed', now() - interval '40 days', 'footer');
-- A neighbouring migration (0064-0066) widening the same CHECKs first.
alter table notification_outbox drop constraint notification_outbox_kind_check;
alter table notification_outbox add constraint notification_outbox_kind_check
  check (kind in ($(psql -tA -c "select string_agg(quote_literal(m[1]), ', ')
                                   from pg_constraint c, regexp_matches(pg_get_constraintdef(c.oid), '''([a-z_]+)''', 'g') m
                                  where c.conname = 'notification_outbox_kind_check'"), 'zz_neighbour_kind'));
alter table audit_log drop constraint audit_log_target_type_check;
alter table audit_log add constraint audit_log_target_type_check
  check (target_type in ($(psql -tA -c "select string_agg(quote_literal(m[1]), ', ')
                                         from pg_constraint c, regexp_matches(pg_get_constraintdef(c.oid), '''([a-z_]+)''', 'g') m
                                        where c.conname = 'audit_log_target_type_check'"), 'zz_neighbour'));
commit;
SQL

DISPUTED=$(psql -tA -c "select id from refund_attestations where client_response = 'disputed'")
OPEN_ATT=$(psql -tA -c "select id from refund_attestations where client_response is null")
SUSPENDED_OUTBOX_BEFORE=$(psql -tA -c "select count(*) from notification_outbox where recipient_id = '$SUSPENDED'")

as_role() {
  psql -tA -v ON_ERROR_STOP=1 2>&1 <<SQL | grep -vE '^(BEGIN|COMMIT|ROLLBACK|SET|INSERT 0 [0-9]+|UPDATE [0-9]+)?$' | sed 's/^psql:<stdin>:[0-9]*: //' | tr '\n' ' ' | sed 's/ $//'
begin;
set local role $1;
select set_config('request.jwt.claims', case when '$2' = '' then '' else json_build_object('sub', '$2')::text end, true) \g /dev/null
$3;
$4;
SQL
}

RC=0
check() { if [ "$2" = "$3" ]; then echo "PASS: $1"; else echo "FAIL: $1"; echo "   got:      $2"; echo "   expected: $3"; RC=1; fi; }

check "before 0067: a recorded dispute has no help request" \
  "$(psql -tA -c "select count(*) from support_requests")" "0"

OUT="$(psql -q -v ON_ERROR_STOP=1 --single-transaction -f "$ROOT/supabase/migrations/0067_ops_notices_and_jobs.sql" 2>&1)" \
  || { echo "FAIL: 0067 did not apply"; echo "   got: $OUT"; exit 1; }

check "0067: the dispute from before has exactly one help request, the client's, about a payment" \
  "$(psql -tA -c "select count(*) || '/' || min(profile_id::text) || '/' || min(topic) || '/' || min(status)
                    from support_requests where refund_attestation_id = $DISPUTED")" "1/$CLIENT/pagamento/open"
check "0067: the confirmed statement has none" \
  "$(psql -tA -c "select count(*) from support_requests")" "1"
check "0067: its deadline is 48 hours from the migration, not from the dispute" \
  "$(psql -tA -c "select respond_by between now() + interval '47 hours 55 minutes' and now() + interval '48 hours'
                    from support_requests where refund_attestation_id = $DISPUTED")" "t"
check "0067: its message says it was opened late, the dispute's date in Luanda, and the client's note" \
  "$(psql -tA -c "select (message like 'Aberto ao activar os pedidos automáticos, para uma disputa registada a 12/12/2026.%')::text
                         || '/' || (message like '%Nada chegou.%')::text
                    from support_requests where refund_attestation_id = $DISPUTED")" "true/true"
check "0067: the team is emailed for it, with the deadline" \
  "$(psql -tA -c "select count(*) from notification_outbox where kind = 'support_request_new' and recipient_id = '$ADMIN'
                    and (context->>'dispute')::boolean and context->>'respond_by' is not null")" "1"
check "0067: the account suspended before gets no email and no reason" \
  "$(psql -tA -c "select (select count(*) from notification_outbox where recipient_id = '$SUSPENDED')::text
                         || '/' || coalesce(suspension_reason, 'null') from profiles where id = '$SUSPENDED'")" \
  "$SUSPENDED_OUTBOX_BEFORE/null"
check "0067: deletes no newsletter row itself" \
  "$(psql -tA -c "select count(*) from newsletter_subscribers where email = 'saiu@g67m.ao'")" "1"
check "0067: a neighbouring migration's outbox kind and audit target survive" \
  "$(psql -tA -c "select (pg_get_constraintdef(o.oid) like '%zz_neighbour_kind%' and pg_get_constraintdef(o.oid) like '%account_suspended%')::text
                         || '/' || (pg_get_constraintdef(a.oid) like '%zz_neighbour''%' and pg_get_constraintdef(a.oid) like '%setting%')::text
                    from pg_constraint o, pg_constraint a
                   where o.conname = 'notification_outbox_kind_check' and a.conname = 'audit_log_target_type_check'")" "true/true"

# ---- what the deployed build (main) does, after 0067 -------------------------
check "after 0067: main's setAccountStatus suspends without a reason, and sends one email saying none was given" \
  "$(as_role authenticated "$ADMIN" "update profiles set status = 'suspended' where id = '$LATER'" "commit")
$(psql -tA -c "select count(*) || '/' || coalesce(min(context->>'reason'), 'null') from notification_outbox
                where recipient_id = '$LATER' and kind = 'account_suspended'")" "
1/null"
check "after 0067: reinstating the account suspended before 0067 sends one email" \
  "$(as_role authenticated "$ADMIN" "update profiles set status = 'active' where id = '$SUSPENDED'" "commit")
$(psql -tA -c "select count(*) from notification_outbox where recipient_id = '$SUSPENDED' and kind = 'account_reinstated'")" "
1"
check "after 0067: main's supportQueue reads the queue" \
  "$(as_role authenticated "$ADMIN" "select count(*) from (select * from support_requests where status = 'open' order by created_at asc limit 100) q" "rollback")" "1"
check "after 0067: main's help form files as a visitor" \
  "$(as_role anon "" "insert into support_requests (profile_id, email, topic, booking_ref, message) values (null, 'v@g67m.ao', 'outro', null, 'Uma pergunta qualquer.')" "rollback")" ""
check "after 0067: main's answerRefund disputes as the client, and that opens one more request" \
  "$(as_role authenticated "$CLIENT" "update refund_attestations set client_response = 'disputed', client_note = 'Também não.' where id = $OPEN_ATT" "commit")
$(psql -tA -c "select count(*) from support_requests where refund_attestation_id = $OPEN_ATT")" "
1"
check "after 0067: job_health still reports expire and notify, and now daily" \
  "$(psql -tA -c "select string_agg(check_name, ',' order by check_name) from job_health()")" "daily,expire,notify,outbox"
check "after 0067: the purge, run by the daily job, deletes the row unsubscribed 40 days ago" \
  "$(as_role service_role "" "select purge_unsubscribed_newsletter()" "commit")" "1"

[ "$RC" -eq 0 ] && echo "PASS: 0067 opens requests for disputes already recorded, sends nothing on its own, and the deployed build's paths still work"
exit $RC
