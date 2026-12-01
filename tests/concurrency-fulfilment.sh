#!/usr/bin/env bash
# =====================================================================
# Races for per-offering booking behaviour (0053, slice 56).
#
# tests/concurrency.sh stays as it is (bookings with no service, the
# supplier decides). These are the races the per-offering rules add:
#
#   R1  two capacity offerings of one supplier, limits 3 and 2, fired
#       together: exactly 3 and exactly 2, no cross-counting, under the
#       one per-supplier lock;
#   R2  bookings with no service and bookings of a 3-at-once offering on
#       a supplier whose own limit is 1: two separate pools, exactly 1 and
#       exactly 3;
#   R5  two offerings with no limit of their own on a one-person supplier
#       (limit 1): one booking at a time across both;
#   R3  one venue, a room (whole date) and a photographer (2 at once):
#       exactly 1 room, exactly 2 photographers;
#   R4  the realistic moment: 50 accepted requests of a 2-at-once
#       offering asked for payment at the same time: exactly 2 hold.
# =====================================================================
set -uo pipefail
: "${PGDATABASE:=ngueza}"
N=${ATTEMPTS:-50}

case "$PGDATABASE" in
  *test*|ngueza) ;;
  *) echo "refusing to run against '$PGDATABASE' — use a disposable database"; exit 2 ;;
esac

P=cccccccc-9956-0000-0000      # providers
S=eeeeeeee-9956-0000-0000      # services
CLIENT=22222222-9956-2222-2222-222222222222
OWNER=11111111-9956-1111-1111-111111111111
WHEN="'2027-02-14 09:00+01','2027-02-14 13:00+01'"

psql -v ON_ERROR_STOP=1 -q <<SQL
truncate booking_events, bookings restart identity cascade;
delete from services   where id::text like 'eeeeeeee-9956%';
delete from resources  where provider_id::text like 'cccccccc-9956%';
delete from providers  where id::text like 'cccccccc-9956%';
delete from profiles   where id in ('$OWNER', '$CLIENT');
delete from auth.users where id in ('$OWNER', '$CLIENT');
delete from categories where id = 'aaaaaaaa-9956-0000-0000-000000000001';
delete from locations  where id = 'bbbbbbbb-9956-0000-0000-000000000001';

select tests_user('$OWNER',  'race56.dono@x.ao', 'provider');
select tests_user('$CLIENT', 'race56.ana@x.ao',  'client');
insert into categories (id, slug, name, default_supplier_type)
  values ('aaaaaaaa-9956-0000-0000-000000000001', 'race56-either', 'Ambos', 'either');
insert into locations (id, level, slug, name)
  values ('bbbbbbbb-9956-0000-0000-000000000001', 'province', 'race56-luanda', 'Luanda');
insert into providers (id, owner_id, supplier_type, concurrency_limit, slug, name, category_id, location_id,
                       verification_status, is_published) values
  ('$P-000000000001', '$OWNER', 'service', 1, 'race56-limpezas', 'Limpezas', 'aaaaaaaa-9956-0000-0000-000000000001',
   'bbbbbbbb-9956-0000-0000-000000000001', 'verified', true),
  ('$P-000000000002', '$OWNER', 'venue',   1, 'race56-salao',    'Salão',    'aaaaaaaa-9956-0000-0000-000000000001',
   'bbbbbbbb-9956-0000-0000-000000000001', 'verified', true);
insert into resources (id, provider_id, name)
  values ('dddddddd-9956-0000-0000-000000000001', '$P-000000000002', 'Salão');
insert into services (id, provider_id, category_id, name, price_mode, price_minor, price_unit,
                      fulfilment_model, concurrency_limit) values
  ('$S-000000000001', '$P-000000000001', 'aaaaaaaa-9956-0000-0000-000000000001', 'Equipa A', 'exact', 1, 'event', 'capacity_slot', 3),
  ('$S-000000000002', '$P-000000000001', 'aaaaaaaa-9956-0000-0000-000000000001', 'Equipa B', 'exact', 1, 'event', 'capacity_slot', 2),
  ('$S-000000000003', '$P-000000000001', 'aaaaaaaa-9956-0000-0000-000000000001', 'Montagem', 'exact', 1, 'event', 'capacity_slot', null),
  ('$S-000000000004', '$P-000000000001', 'aaaaaaaa-9956-0000-0000-000000000001', 'Desmontagem', 'exact', 1, 'event', 'capacity_slot', null),
  ('$S-000000000011', '$P-000000000002', 'aaaaaaaa-9956-0000-0000-000000000001', 'Salão',    'exact', 1, 'event', 'exclusive_slot', null),
  ('$S-000000000012', '$P-000000000002', 'aaaaaaaa-9956-0000-0000-000000000001', 'Fotos',    'exact', 1, 'event', 'capacity_slot', 2);
SQL
if [ $? -ne 0 ]; then echo "FAIL: fixture setup did not apply"; exit 1; fi

book() {  # provider, service ('null' for none), resource ('null' for none)
  local svc="$2" res="$3"
  [ "$svc" != null ] && svc="'$svc'"
  [ "$res" != null ] && res="'$res'"
  psql -q -c "insert into bookings (provider_id, client_id, service_id, resource_id, status, starts_at, ends_at)
              values ('$1', '$CLIENT', $svc, $res, 'confirmed', $WHEN);" >/dev/null 2>&1 &
}
count() { psql -tAc "select count(*) from bookings where status in ('confirmed','awaiting_payment') and $1;"; }
RC=0
check() { if [ "$2" -eq "$3" ]; then echo "$1: $2 (expected $3)"; else echo "FAIL $1: $2, expected $3"; RC=1; fi; }

# ---- R1 ---------------------------------------------------------------
echo "R1: $N + $N simultaneous bookings at two offerings of one supplier (limits 3 and 2)..."
for i in $(seq 1 "$N"); do book "$P-000000000001" "$S-000000000001" null; book "$P-000000000001" "$S-000000000002" null; done
wait
check "R1 offering A" "$(count "service_id = '$S-000000000001'")" 3
check "R1 offering B" "$(count "service_id = '$S-000000000002'")" 2

# ---- R2 ---------------------------------------------------------------
psql -q -c "truncate booking_events, bookings restart identity cascade;"
echo "R2: $N no-service bookings and $N bookings of a 3-at-once offering, supplier limit 1..."
for i in $(seq 1 "$N"); do book "$P-000000000001" null null; book "$P-000000000001" "$S-000000000001" null; done
wait
check "R2 without a service" "$(count "provider_id = '$P-000000000001' and service_id is null")" 1
check "R2 offering A" "$(count "service_id = '$S-000000000001'")" 3

# ---- R3 ---------------------------------------------------------------
psql -q -c "truncate booking_events, bookings restart identity cascade;"
echo "R3: $N room bookings and $N photographer bookings at one venue, same window..."
for i in $(seq 1 "$N"); do
  book "$P-000000000002" "$S-000000000011" dddddddd-9956-0000-0000-000000000001
  book "$P-000000000002" "$S-000000000012" null
done
wait
check "R3 room" "$(count "service_id = '$S-000000000011'")" 1
check "R3 photographer" "$(count "service_id = '$S-000000000012'")" 2

# ---- R4 ---------------------------------------------------------------
psql -q -c "truncate booking_events, bookings restart identity cascade;"
psql -v ON_ERROR_STOP=1 -q -c "insert into bookings (provider_id, client_id, service_id, status, starts_at, ends_at, total_minor)
  select '$P-000000000001', '$CLIENT', '$S-000000000002', 'accepted', $WHEN, 100000 from generate_series(1, $N);"
echo "R4: $N accepted requests of a 2-at-once offering asked for payment at once..."
for id in $(psql -tAc "select id from bookings where service_id = '$S-000000000002'"); do
  psql -q -c "update bookings set status = 'awaiting_payment' where id = '$id';" >/dev/null 2>&1 &
done
wait
check "R4 holding" "$(count "service_id = '$S-000000000002'")" 2

# ---- R5 ---------------------------------------------------------------
psql -q -c "truncate booking_events, bookings restart identity cascade;"
echo "R5: $N + $N bookings at two offerings without a limit of their own, supplier limit 1..."
for i in $(seq 1 "$N"); do book "$P-000000000001" "$S-000000000003" null; book "$P-000000000001" "$S-000000000004" null; done
wait
check "R5 both together" "$(count "service_id in ('$S-000000000003', '$S-000000000004')")" 1

[ "$RC" -eq 0 ] && echo "PASS: per-offering capacity held under $N-way concurrency"
exit $RC
