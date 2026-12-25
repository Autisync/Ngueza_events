#!/usr/bin/env bash
# =====================================================================
# Races for appointments (0078, slice 59b).
#
# A request does not hold; a hold is counted, under the per-parceiro
# advisory lock, over each booking's occupied time [starts_at, ends_at +
# buffer). These are the moments that count goes wrong if it is read
# outside the lock or forgets the buffer:
#
#   A1  50 accepted requests for one slot of a 2-at-once appointment
#       offering asked for payment at once: exactly 2 hold;
#   A2  50 accepted requests at a 1-at-once offering whose starts differ
#       (10:00 and 10:35, 30 minutes each) and meet only through the
#       30-minute buffer: exactly 1 holds;
#   A3  one unit left of a 2-at-once offering: 25 occupied-time blocks by
#       the parceiro and 25 holds race for it: exactly 1 wins.
# =====================================================================
set -uo pipefail
: "${PGDATABASE:=ngueza}"
N=${ATTEMPTS:-50}

case "$PGDATABASE" in
  *test*|ngueza) ;;
  *) echo "refusing to run against '$PGDATABASE' — use a disposable database"; exit 2 ;;
esac

P=cccccccc-9978-0000-0000-000000000001
S=eeeeeeee-9978-0000-0000
CLIENT=22222222-9978-2222-2222-222222222222
OWNER=11111111-9978-1111-1111-111111111111
DAY="(current_date + 9)"

psql -v ON_ERROR_STOP=1 -q <<SQL
truncate booking_events, bookings restart identity cascade;
delete from services   where id::text like 'eeeeeeee-9978%';
delete from providers  where id = '$P';
delete from profiles   where id in ('$OWNER', '$CLIENT');
delete from auth.users where id in ('$OWNER', '$CLIENT');
delete from categories where id = 'aaaaaaaa-9978-0000-0000-000000000001';
delete from locations  where id = 'bbbbbbbb-9978-0000-0000-000000000001';

select tests_user('$OWNER',  'race78.dono@x.ao', 'provider');
select tests_user('$CLIENT', 'race78.ana@x.ao',  'client');
insert into categories (id, slug, name, default_supplier_type)
  values ('aaaaaaaa-9978-0000-0000-000000000001', 'race78-service', 'Beleza', 'service');
insert into locations (id, level, slug, name)
  values ('bbbbbbbb-9978-0000-0000-000000000001', 'province', 'race78-luanda', 'Luanda');
insert into providers (id, owner_id, supplier_type, concurrency_limit, slug, name, category_id, location_id,
                       verification_status, is_published) values
  ('$P', '$OWNER', 'service', 1, 'race78-barbearia', 'Barbearia', 'aaaaaaaa-9978-0000-0000-000000000001',
   'bbbbbbbb-9978-0000-0000-000000000001', 'verified', true);
insert into services (id, provider_id, category_id, name, price_mode, price_minor, price_unit,
                      fulfilment_model, concurrency_limit, duration_minutes, buffer_minutes) values
  ('$S-000000000001', '$P', 'aaaaaaaa-9978-0000-0000-000000000001', 'Corte (2 cadeiras)', 'exact', 1, 'event', 'capacity_slot', 2, 30, 0),
  ('$S-000000000002', '$P', 'aaaaaaaa-9978-0000-0000-000000000001', 'Ao domicílio (1 equipa)', 'exact', 1, 'event', 'capacity_slot', 1, 30, 30);
SQL
if [ $? -ne 0 ]; then echo "FAIL: fixture setup did not apply"; exit 1; fi

# The start of a Luanda day at a local time.
at() { echo "((($DAY)::timestamp + time '$1') at time zone 'Africa/Luanda')"; }
holding() { psql -tAc "select count(*) from bookings where status in ('awaiting_payment','confirmed','blocked') and $1;"; }
pay_all() {  # move every accepted booking of an offering to awaiting_payment at once
  for id in $(psql -tAc "select id from bookings where service_id = '$1' and status = 'accepted'"); do
    psql -q -c "update bookings set status = 'awaiting_payment' where id = '$id';" >/dev/null 2>&1 &
  done
}
RC=0
check() { if [ "$2" -eq "$3" ]; then echo "$1: $2 (expected $3)"; else echo "FAIL $1: $2, expected $3"; RC=1; fi; }

# ---- A1 -----------------------------------------------------------------
psql -v ON_ERROR_STOP=1 -q -c "insert into bookings (provider_id, client_id, service_id, status, starts_at, ends_at, total_minor)
  select '$P', '$CLIENT', '$S-000000000001', 'accepted', $(at 10:00), $(at 10:00), 100000 from generate_series(1, $N);"
echo "A1: $N accepted requests for one 30-minute slot of a 2-at-once offering asked for payment at once..."
pay_all "$S-000000000001"
wait
check "A1 holding" "$(holding "service_id = '$S-000000000001'")" 2
check "A1 ends derived" "$(psql -tAc "select count(*) from bookings where service_id = '$S-000000000001' and ends_at = starts_at + interval '30 minutes' and appointment")" "$N"

# ---- A2 -----------------------------------------------------------------
psql -q -c "truncate booking_events, bookings restart identity cascade;"
psql -v ON_ERROR_STOP=1 -q -c "insert into bookings (provider_id, client_id, service_id, status, starts_at, ends_at, total_minor)
  select '$P', '$CLIENT', '$S-000000000002', 'accepted',
         case when n % 2 = 0 then $(at 10:00) else $(at 10:35) end, $(at 10:00), 100000
    from generate_series(1, $N) n;"
echo "A2: $N accepted requests at 10:00 and 10:35 (30 min + 30 min after) of a 1-at-once offering, at once..."
pay_all "$S-000000000002"
wait
check "A2 holding" "$(holding "service_id = '$S-000000000002'")" 1

# ---- A3 -----------------------------------------------------------------
psql -q -c "truncate booking_events, bookings restart identity cascade;"
psql -v ON_ERROR_STOP=1 -q -c "insert into bookings (provider_id, client_id, service_id, status, starts_at, ends_at, total_minor)
  values ('$P', '$CLIENT', '$S-000000000001', 'confirmed', $(at 15:00), $(at 15:00), 100000);
  insert into bookings (provider_id, client_id, service_id, status, starts_at, ends_at, total_minor)
  select '$P', '$CLIENT', '$S-000000000001', 'accepted', $(at 15:00), $(at 15:00), 100000 from generate_series(1, $N / 2);"
echo "A3: the last unit at 15:00: $((N / 2)) occupied-time blocks and $((N / 2)) holds at once..."
for i in $(seq 1 $((N / 2))); do
  psql -q -c "insert into bookings (provider_id, service_id, status, starts_at, ends_at)
              values ('$P', '$S-000000000001', 'blocked', $(at 15:10), $(at 15:40));" >/dev/null 2>&1 &
done
pay_all "$S-000000000001"
wait
check "A3 holding" "$(holding "service_id = '$S-000000000001'")" 2

[ "$RC" -eq 0 ] && echo "PASS: appointment capacity held under $N-way concurrency"
exit $RC
