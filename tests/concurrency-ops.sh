#!/usr/bin/env bash
# =====================================================================
# Slice 35b (0067) under real concurrency: separate psql sessions at once.
#
#   1. A dispute, held open for two seconds while a second session
#      disputes the same statement as the client: the second waits on the
#      row, then is refused (the client answers once, 0045). One help
#      request.
#   2. Twenty administrator sessions at once set the same statement to
#      'disputed' (an administrator may rewrite an answer): every update
#      lands, and still one help request, by the unique link and
#      ON CONFLICT DO NOTHING.
#   3. Twenty administrator sessions at once suspend the same account (a
#      double-clicked or replayed form, twenty times over), half of them
#      without the app's "status is distinct from" guard: one suspension
#      email. Then twenty reinstate it at once: one reinstatement email.
# =====================================================================
set -uo pipefail
: "${PGDATABASE:=ngueza}"

case "$PGDATABASE" in
  *test*|ngueza) ;;
  *) echo "refusing to run against '$PGDATABASE' — use a disposable database"; exit 2 ;;
esac

OWNER=91675000-0000-0000-0000-000000000001
CLIENT=91675000-0000-0000-0000-000000000002
TARGET=91675000-0000-0000-0000-000000000003
ADMIN=91675000-0000-0000-0000-000000000009
N=${ATTEMPTS:-20}

cleanup() {
  psql -q -v ON_ERROR_STOP=1 >/dev/null 2>&1 <<SQL
delete from notification_outbox where recipient_id in ('$OWNER', '$CLIENT', '$TARGET', '$ADMIN')
   or (kind = 'support_request_new' and context->>'email' = 'cliente@g67c.ao');
delete from support_requests where email = 'cliente@g67c.ao';
delete from refund_attestations where booking_id in (select id from bookings where client_id = '$CLIENT');
delete from bookings where client_id = '$CLIENT';
update profiles set status = 'active' where id = '$TARGET';
SQL
}

psql -v ON_ERROR_STOP=1 -q >/dev/null <<SQL || { echo "FAIL: fixture setup did not apply"; exit 1; }
select tests_user('$OWNER',  'dona@g67c.ao',    'provider');
select tests_user('$CLIENT', 'cliente@g67c.ao', 'client');
select tests_user('$TARGET', 'alvo@g67c.ao',    'client');
select tests_user('$ADMIN',  'admin@g67c.ao',   'admin');
do \$\$
declare v_pub uuid := (select id from providers where slug = 't-g67c-venue');
begin
  if v_pub is null then
    v_pub := tests_provider('$OWNER', 'venue', 'g67c');
  end if;
end \$\$;
SQL
cleanup

ATT=$(psql -tA -v ON_ERROR_STOP=1 <<SQL
with b as (
  insert into bookings (provider_id, client_id, resource_id, status, starts_at, ends_at, cancellation_reason)
  select p.id, '$CLIENT', r.id, 'cancelled_provider', now() + interval '40 days', now() + interval '41 days', 'Avaria.'
    from providers p join resources r on r.provider_id = p.id where p.slug = 't-g67c-venue'
  returning id
)
insert into refund_attestations (booking_id, amount_minor, method, sent_by)
select id, 100000, 'transferencia', '$OWNER' from b returning id;
SQL
)
ATT=$(echo "$ATT" | head -1)
[ -n "$ATT" ] || { echo "FAIL: no refund statement to dispute"; exit 1; }

OUT=$(mktemp -d)
trap 'rm -rf "$OUT"; cleanup' EXIT
requests() { psql -tAc "select count(*) from support_requests where refund_attestation_id = $ATT"; }
fail=0

# ---- 1. the client, twice at once --------------------------------------
psql -tA -q >"$OUT/c1" 2>&1 <<SQL &
begin;
set local role authenticated;
select tests_login_as('$CLIENT') \g /dev/null
update refund_attestations set client_response = 'disputed' where id = $ATT;
select pg_sleep(2) \g /dev/null
commit;
SQL
C1=$!
sleep 0.5
psql -tA -q >"$OUT/c2" 2>&1 <<SQL
begin;
set local role authenticated;
select tests_login_as('$CLIENT') \g /dev/null
update refund_attestations set client_response = 'disputed' where id = $ATT;
commit;
SQL
wait "$C1"
R=$(requests)
if grep -q 'already answered' "$OUT/c2" && [ "$R" = "1" ]; then
  echo "PASS: a client disputing twice at once: the second waits and is refused; 1 help request"
else
  echo "FAIL: client race: second session said '$(tr '\n' ' ' <"$OUT/c2")', $R help requests"; fail=1
fi

# ---- 2. twenty administrators at once ----------------------------------
for i in $(seq 1 "$N"); do
  psql -tA -q >/dev/null 2>"$OUT/a$i" <<SQL &
begin;
set local role authenticated;
select tests_login_as('$ADMIN');
update refund_attestations set client_response = 'disputed', responded_at = now() where id = $ATT;
commit;
SQL
done
wait
ERRS=$(cat "$OUT"/a* | grep -c ERROR || true)
R=$(requests)
if [ "$ERRS" = "0" ] && [ "$R" = "1" ]; then
  echo "PASS: $N administrators disputing one statement at once: all succeed, 1 help request"
else
  echo "FAIL: administrator race: $ERRS errors, $R help requests"; fail=1
fi

# ---- 3. twenty suspensions, then twenty reinstatements, at once ---------
for i in $(seq 1 "$N"); do
  GUARD=$([ $((i % 2)) -eq 0 ] && echo "and status is distinct from 'suspended'" || echo "")
  psql -tA -q >/dev/null 2>"$OUT/s$i" <<SQL &
begin;
set local role authenticated;
select tests_login_as('$ADMIN');
update profiles set status = 'suspended', suspension_reason = 'Teste de concorrência.'
 where id = '$TARGET' $GUARD;
commit;
SQL
done
wait
SENT=$(psql -tAc "select count(*) from notification_outbox where recipient_id = '$TARGET' and kind = 'account_suspended'")
ERRS=$(cat "$OUT"/s* | grep -c ERROR || true)
for i in $(seq 1 "$N"); do
  psql -tA -q >/dev/null 2>"$OUT/r$i" <<SQL &
begin;
set local role authenticated;
select tests_login_as('$ADMIN');
update profiles set status = 'active' where id = '$TARGET';
commit;
SQL
done
wait
BACK=$(psql -tAc "select count(*) from notification_outbox where recipient_id = '$TARGET' and kind = 'account_reinstated'")
ERRS=$((ERRS + $(cat "$OUT"/r* | grep -c ERROR || true)))
if [ "$ERRS" = "0" ] && [ "$SENT" = "1" ] && [ "$BACK" = "1" ]; then
  echo "PASS: $N suspensions of one account at once send 1 email; $N reinstatements send 1"
else
  echo "FAIL: suspension race: $ERRS errors, $SENT suspension and $BACK reinstatement emails"; fail=1
fi

exit $fail
