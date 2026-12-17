#!/usr/bin/env bash
# =====================================================================
# Two links for one target, confirmed at the same moment (0063, slice 58).
#
# confirm_report() treats every spelling of one mailbox as one reporter
# (report_email_key: Gmail dots, +tags), but the unique index on reports
# only sees the exact address. 'ana.race@gmail.com' and 'anarace@gmail.com'
# are different keys to the index, so two confirmations running at once
# would each see no open report and each file one, unless confirm_report
# serialises on (mailbox, target) with its advisory lock.
#
# Deterministic: the first confirmation is held open for two seconds, and
# the second starts while it is. With the lock the second waits, then sees
# the first report and answers 'duplicate'. Without it, both answer
# 'confirmed' and the mailbox holds two open reports.
# =====================================================================
set -uo pipefail
: "${PGDATABASE:=ngueza}"

case "$PGDATABASE" in
  *test*|ngueza) ;;
  *) echo "refusing to run against '$PGDATABASE' — use a disposable database"; exit 2 ;;
esac

OWNER=91586000-0000-0000-0000-000000000001
H1=$(printf 'c1%.0s' $(seq 32))
H2=$(printf 'c2%.0s' $(seq 32))

psql -v ON_ERROR_STOP=1 -q >/dev/null <<SQL || { echo "FAIL: fixture setup did not apply"; exit 1; }
select tests_user('$OWNER', 'dona@g58c.ao', 'provider');
do \$\$
declare v_pub uuid := (select id from providers where slug = 't-g58c-venue');
begin
  if v_pub is null then
    v_pub := tests_provider('$OWNER', 'venue', 'g58c');
  end if;
  delete from reports where target_id = v_pub;
  delete from report_confirmations where target_id = v_pub;
  insert into report_confirmations (token_hash, email, target_type, target_id, reason, expires_at) values
    ('$H1', 'ana.race@gmail.com', 'provider', v_pub, 'fake_listing', now() + interval '1 hour'),
    ('$H2', 'anarace@gmail.com',  'provider', v_pub, 'wrong_info',   now() + interval '1 hour');
end \$\$;
SQL

OUT=$(mktemp -d)
trap 'rm -rf "$OUT"' EXIT

psql -tA -q >"$OUT/s1" 2>&1 <<SQL &
begin;
set local role service_role;
select confirm_report('$H1');
select pg_sleep(2) \g /dev/null
commit;
SQL
S1=$!
sleep 0.5
psql -tA -q >"$OUT/s2" 2>&1 <<SQL
begin;
set local role service_role;
select confirm_report('$H2');
commit;
SQL
wait "$S1"

R1=$(tr -d '\n' <"$OUT/s1"); R2=$(tr -d '\n' <"$OUT/s2")
OPEN=$(psql -tAc "select count(*) from reports r join providers p on p.id = r.target_id
                   where p.slug = 't-g58c-venue' and r.status in ('open', 'reviewing')")
echo "first link: $R1, second link (started while the first was open): $R2, open reports by that mailbox: $OPEN"
psql -q -c "delete from reports where target_id = (select id from providers where slug = 't-g58c-venue')" \
        -c "delete from report_confirmations where token_hash in ('$H1', '$H2')" >/dev/null

RC=0
if [ "$R1" = "confirmed" ] && [ "$R2" = "duplicate" ] && [ "$OPEN" = "1" ]; then
  echo "PASS: two spellings of one mailbox confirmed at once file one report"
else
  echo "FAIL: expected confirmed, duplicate and 1 open report"
  RC=1
fi

# =====================================================================
# Mails sent per IP, asked for at the same moment (0064, slice 58b).
#
# request_report_confirmation() decides whether to mail from the IP's two
# windows and counts the mail into both in one locked step. Read-then-
# write without the lock would let simultaneous requests from one IP all
# read "2 sent" and all mail. $N sessions, one IP, a mailbox each, released
# together: exactly 3 may be told send_mail, and the IP's windows must
# hold exactly the 3 mails sent, not the $N attempts.
# =====================================================================
N=${ATTEMPTS:-20}
IP=41.58.99.99
psql -q -v ON_ERROR_STOP=1 >/dev/null <<SQL || { echo "FAIL: setup of the per-IP race"; exit 1; }
delete from rate_limit_hits where bucket like 'report:mailip:%';
delete from report_confirmations where email like 'corrida%@g58b.ao';
SQL
for i in $(seq "$N"); do
  psql -tA -q >"$OUT/ip$i" 2>&1 <<SQL &
begin;
set local role service_role;
select pg_sleep(greatest(0, extract(epoch from (date_trunc('second', clock_timestamp()) + interval '2 seconds' - clock_timestamp())))) \g /dev/null
select send_mail from request_report_confirmation('corrida$i@g58b.ao', 'provider',
         (select id from providers where slug = 't-g58c-venue'), 'other', null,
         md5('corrida$i') || md5('g58b$i'), 24, '$IP');
commit;
SQL
done
wait
SENT=$(cat "$OUT"/ip* | grep -c '^t$')
HELD=$(cat "$OUT"/ip* | grep -cE '^(t|f)$')
HITS=$(psql -tAc "select string_agg(hits::text, '/' order by bucket desc) from rate_limit_hits
                   where bucket in ('report:mailip:h', 'report:mailip:d')
                     and key in (encode(sha256(convert_to('report:mailip:h', 'UTF8') || '\x00'::bytea || convert_to('$IP', 'UTF8')), 'hex'),
                                 encode(sha256(convert_to('report:mailip:d', 'UTF8') || '\x00'::bytea || convert_to('$IP', 'UTF8')), 'hex'))")
echo "$N requests from one IP at once: $HELD held, $SENT mailed, the IP's hour/day windows hold $HITS"
psql -q -c "delete from report_confirmations where email like 'corrida%@g58b.ao'" \
        -c "delete from rate_limit_hits where bucket like 'report:mailip:%'" >/dev/null
if [ "$HELD" = "$N" ] && [ "$SENT" = "3" ] && [ "$HITS" = "3/3" ]; then
  echo "PASS: simultaneous requests from one IP send 3 mails, and only those are counted"
else
  echo "FAIL: expected $N held, 3 mailed and 3/3 counted"
  cat "$OUT"/ip* | grep -vE '^(t|f)$' | sort | uniq -c | head -5
  RC=1
fi
exit $RC
