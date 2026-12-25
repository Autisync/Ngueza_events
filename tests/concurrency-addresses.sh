#!/usr/bin/env bash
# =====================================================================
# Races for home services (0079, slice 59c).
#
# The address adds no availability rule: a request still holds nothing,
# and a hold is counted by bookings_enforce_concurrency as in 0078. These
# check that the commit-time address rule and the purge stay exact when
# many sessions act at once:
#
#   H1  40 home requests at once, 20 with an address and 20 without (the
#       59b form's shape): exactly the 20 with one commit, each with its
#       own address;
#   H2  30 accepted home requests for one slot of a 1-at-once offering
#       asked for payment at once: exactly 1 holds, and no address moves;
#   H3  the daily purge run 10 times at once while 10 new home requests
#       arrive: the old addresses are deleted exactly once in all (the
#       counts add up), and every new one stays;
#   H4  account erasure racing a home request still in flight (review of
#       59c), both ways round: a request that began first and commits
#       after the erasure leaves no address on the deleted account; a
#       request made while the erasure is uncommitted is refused.
# =====================================================================
set -uo pipefail
: "${PGDATABASE:=ngueza}"

case "$PGDATABASE" in
  *test*|ngueza) ;;
  *) echo "refusing to run against '$PGDATABASE' — use a disposable database"; exit 2 ;;
esac

P=cccccccc-9979-0000-0000-000000000001
S=eeeeeeee-9979-0000-0000-000000000001
CLIENT=22222222-9979-2222-2222-222222222222
GONE=22222222-9979-2222-2222-333333333333
GONE2=22222222-9979-2222-2222-444444444444
OWNER=11111111-9979-1111-1111-111111111111
TOWN=bbbbbbbb-9979-0000-0000-000000000002
DAY="((now() at time zone 'Africa/Luanda')::date + 9)"

psql -v ON_ERROR_STOP=1 -q >/dev/null <<SQL
truncate booking_events, bookings restart identity cascade;
delete from services   where id = '$S';
delete from providers  where id = '$P';
delete from profiles   where id in ('$OWNER', '$CLIENT', '$GONE', '$GONE2');
delete from auth.users where id in ('$OWNER', '$CLIENT', '$GONE', '$GONE2');
delete from categories where id = 'aaaaaaaa-9979-0000-0000-000000000001';
delete from locations  where id in ('$TOWN', 'bbbbbbbb-9979-0000-0000-000000000001');

select tests_user('$OWNER',  'race79.dono@x.ao', 'provider');
select tests_user('$CLIENT', 'race79.ana@x.ao',  'client');
select tests_user('$GONE',   'race79.rui@x.ao',  'client');
select tests_user('$GONE2',  'race79.eva@x.ao',  'client');
insert into categories (id, slug, name, default_supplier_type)
  values ('aaaaaaaa-9979-0000-0000-000000000001', 'race79-service', 'Limpezas', 'service');
insert into locations (id, level, slug, name)
  values ('bbbbbbbb-9979-0000-0000-000000000001', 'province', 'race79-luanda', 'Luanda');
insert into locations (id, parent_id, level, slug, name)
  values ('$TOWN', 'bbbbbbbb-9979-0000-0000-000000000001', 'municipality', 'race79-talatona', 'Talatona');
insert into providers (id, owner_id, supplier_type, concurrency_limit, slug, name, category_id, location_id,
                       verification_status, is_published) values
  ('$P', '$OWNER', 'service', 1, 'race79-limpezas', 'Limpezas', 'aaaaaaaa-9979-0000-0000-000000000001',
   '$TOWN', 'verified', true);
insert into services (id, provider_id, category_id, name, price_mode, price_minor, price_unit,
                      fulfilment_model, concurrency_limit, duration_minutes, notice_minutes, service_place) values
  ('$S', '$P', 'aaaaaaaa-9979-0000-0000-000000000001', 'Limpeza em casa (1 equipa)', 'exact', 1, 'event',
   'capacity_slot', 1, 60, 0, 'at_client');
insert into provider_working_hours (provider_id, weekday, opens, closes)
select '$P', d, '00:00', '24:00' from generate_series(1, 7) d;
update platform_switches set is_on = true where key = 'home_visits_open';
SQL
if [ $? -ne 0 ]; then echo "FAIL: fixture setup did not apply"; exit 1; fi

# A client's home request, as requestBooking sends it: both rows in one
# transaction ($2 = 1 with an address), at a Luanda time on DAY.
ask() {  # $1 HH:MM, $2 1|0
  psql -q -v ON_ERROR_STOP=1 >/dev/null 2>&1 <<SQL
begin;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '$CLIENT')::text, true);
insert into bookings (provider_id, client_id, service_id, status, starts_at, ends_at)
values ('$P', '$CLIENT', '$S', 'requested', ($DAY::timestamp + time '$1') at time zone 'Africa/Luanda',
        ($DAY::timestamp + time '$1') at time zone 'Africa/Luanda')
returning id as booking \\gset
insert into booking_addresses (booking_id, client_id, location_id, address_line)
select :'booking', '$CLIENT', '$TOWN', 'Rua das Corridas, ' || (random() * 1000)::int where $2 = 1;
commit;
SQL
}
# Empty bookings again. TRUNCATE ... CASCADE also empties legal_acceptances,
# so the client's sign-up acceptance is put back (tests_user is idempotent).
fresh() {
  psql -q -c "truncate booking_events, bookings restart identity cascade;" \
          -c "select tests_user('$CLIENT', 'race79.ana@x.ao', 'client');" >/dev/null 2>&1
}
RC=0
check() { if [ "$2" -eq "$3" ]; then echo "$1: $2 (expected $3)"; else echo "FAIL $1: $2, expected $3"; RC=1; fi; }

# ---- H1 -----------------------------------------------------------------
echo "H1: 40 home requests at once, 20 with an address and 20 without..."
for i in $(seq 1 20); do ask 10:00 1 & ask 10:00 0 & done
wait
check "H1 requests kept" "$(psql -tAc "select count(*) from bookings where service_id = '$S'")" 20
check "H1 each with its own address" \
  "$(psql -tAc "select count(*) from bookings b join booking_addresses a on a.booking_id = b.id and a.client_id = b.client_id where b.service_id = '$S'")" 20

# ---- H2 -----------------------------------------------------------------
fresh
for i in $(seq 1 30); do ask 14:00 1 & done
wait
psql -q -c "update bookings set status = 'accepted' where service_id = '$S';" >/dev/null
echo "H2: 30 accepted home requests for one slot of a 1-at-once offering asked for payment at once..."
for id in $(psql -tAc "select id from bookings where service_id = '$S' and status = 'accepted'"); do
  psql -q -c "update bookings set status = 'awaiting_payment', total_minor = 100 where id = '$id';" >/dev/null 2>&1 &
done
wait
check "H2 holding" "$(psql -tAc "select count(*) from bookings where service_id = '$S' and status = 'awaiting_payment'")" 1
check "H2 addresses unchanged" "$(psql -tAc "select count(*) from booking_addresses")" 30

# ---- H3 -----------------------------------------------------------------
fresh
psql -v ON_ERROR_STOP=1 -q >/dev/null <<SQL
insert into bookings (provider_id, client_id, service_id, status, starts_at, ends_at, total_minor)
select '$P', '$CLIENT', '$S', 'completed', now() - interval '40 days' - n * interval '2 hours',
       now() - interval '40 days' - n * interval '2 hours', 100
  from generate_series(1, 25) n;
insert into booking_addresses (booking_id, client_id, location_id, address_line)
select id, client_id, '$TOWN', 'Rua Antiga, 1' from bookings where status = 'completed';
SQL
OUT=$(mktemp -d)
echo "H3: the purge 10 times at once while 10 home requests arrive..."
for i in $(seq 1 10); do
  psql -tAc "set role service_role; select purge_booking_addresses();" > "$OUT/$i" 2>/dev/null &
  ask "1$((i % 10)):30" 1 &
done
wait
check "H3 deleted in all" "$(cat "$OUT"/* | awk '/^[0-9]+$/ { s += $1 } END { print s + 0 }')" 25
check "H3 old addresses left" "$(psql -tAc "select count(*) from booking_addresses where address_line = 'Rua Antiga, 1'")" 0
check "H3 new addresses kept" "$(psql -tAc "select count(*) from booking_addresses where address_line like 'Rua das Corridas%'")" 10
rm -rf "$OUT"

# ---- H4 -----------------------------------------------------------------
# A home request by $1 at $2 that waits $3 seconds before it commits; its
# exit status says whether it committed.
slow_ask() {  # $1 client, $2 HH:MM, $3 seconds
  psql -q -v ON_ERROR_STOP=1 >/dev/null 2>&1 <<SQL
begin;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '$1')::text, true);
insert into bookings (provider_id, client_id, service_id, status, starts_at, ends_at)
values ('$P', '$1', '$S', 'requested', ($DAY::timestamp + time '$2') at time zone 'Africa/Luanda',
        ($DAY::timestamp + time '$2') at time zone 'Africa/Luanda')
returning id as booking \\gset
insert into booking_addresses (booking_id, client_id, location_id, address_line)
values (:'booking', '$1', '$TOWN', 'Rua da Corrida 12');
select pg_sleep($3);
commit;
SQL
}
# Erase $1's account, waiting $2 seconds before committing.
slow_erase() {  # $1 client, $2 seconds
  psql -q -v ON_ERROR_STOP=1 >/dev/null 2>&1 <<SQL
begin;
update profiles set status = 'deleted' where id = '$1';
select pg_sleep($2);
commit;
SQL
}
fresh
# fresh() empties legal_acceptances: put back these two clients' sign-up
# acceptances, or the request trigger refuses them for another reason.
psql -q -c "select tests_user('$GONE', 'race79.rui@x.ao', 'client');" \
        -c "select tests_user('$GONE2', 'race79.eva@x.ao', 'client');" >/dev/null 2>&1
echo "H4: account erasure racing a home request in flight, both ways round..."
# The request first: it holds its address uncommitted for 3 s; the erasure
# starts 1 s in.
slow_ask "$GONE" 08:00 3 & A=$!
sleep 1
slow_erase "$GONE" 0
wait "$A"; FIRST=$?
check "H4 request-first: request committed (exit status 0)" "$FIRST" 0
check "H4 request-first: addresses left on the deleted account" \
  "$(psql -tAc "select count(*) from booking_addresses a join profiles p on p.id = a.client_id where a.client_id = '$GONE' and p.status = 'deleted'")" 0
# The erasure first: it holds the deleted status uncommitted for 3 s; the
# request starts 1 s in.
slow_erase "$GONE2" 3 & E=$!
sleep 1
slow_ask "$GONE2" 09:00 0; ASKED=$?
wait "$E"
check "H4 erasure-first: request refused (exit status)" "$([ "$ASKED" -ne 0 ] && echo 1 || echo 0)" 1
check "H4 erasure-first: addresses on the deleted account" \
  "$(psql -tAc "select count(*) from booking_addresses where client_id = '$GONE2'")" 0

psql -q -c "update platform_switches set is_on = false where key = 'home_visits_open';" >/dev/null
[ "$RC" -eq 0 ] && echo "PASS: home-service addresses exact under concurrency"
exit $RC
