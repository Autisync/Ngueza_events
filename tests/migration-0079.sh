#!/usr/bin/env bash
# =====================================================================
# Rehearsal of 0079 (slice 59c) on a database built as live is: Supabase's
# platform grants, every migration before 0079, and a parceiro with
# appointment offerings (one at its premises, one «em casa do cliente», as
# an administrator may have set), a legacy service, opening hours and
# bookings in several states; and a venue.
#
#   * the deployed (59b) build's reads return the same rows before and
#     after: the parceiro's and the client's bookings, the free times of an
#     appointment offering, the venue calendar;
#   * applying rewrites no booking (updated_at unchanged), and the new
#     table starts empty;
#   * what the 59b build writes still works, with the same shapes: 20
#     appointment requests for a non-home offering (end derived, 30 min),
#     a free-window request naming a legacy service, the parceiro's hold
#     and its capacity refusal, a venue request and its hold;
#   * a home-service request as the 59b build sends it (no address) is
#     refused by name as before, bookings_address_required: at once while
#     home_visits_open is off, and at commit once it is on.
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
  [[ "$n" < "0079" ]] || continue
  psql -q -v ON_ERROR_STOP=1 -f "$f" >/dev/null 2>&1 || { echo "FAIL: could not build to the migration before 0079 ($f)"; exit 1; }
done
psql -q -v ON_ERROR_STOP=1 -f "$ROOT/tests/bootstrap/00_auth_shim.sql" >/dev/null || exit 1

OWNER=91790000-0000-0000-0000-0000000000e1
VENUE_OWNER=91790000-0000-0000-0000-0000000000e2
CLIENT=91790000-0000-0000-0000-0000000000e3
APPT=94790000-0000-0000-0000-0000000000e1     # «Manicure», 30 min, at the parceiro's
HOME=94790000-0000-0000-0000-0000000000e2     # «Limpeza em casa», 120 min, at the client's home
LEGACY=94790000-0000-0000-0000-0000000000e3   # «Pacote», no duration
DAY="((now() at time zone 'Africa/Luanda')::date + 12)"

psql -q -v ON_ERROR_STOP=1 >/dev/null <<SQL || { echo "FAIL: fixtures"; exit 1; }
begin;
select tests_user('$OWNER', 'beleza@m79.ao', 'provider');
select tests_user('$VENUE_OWNER', 'salao@m79.ao', 'provider');
select tests_user('$CLIENT', 'cliente@m79.ao', 'client');
select tests_provider('$OWNER', 'service', 'm79');
select tests_provider('$VENUE_OWNER', 'venue', 'm79v');
update providers set concurrency_limit = 2 where slug = 't-m79-service';
insert into services (id, provider_id, category_id, name, price_mode, price_minor, price_unit, fulfilment_model,
                      duration_minutes, service_place, created_at, updated_at)
select v.id::uuid, p.id, p.category_id, v.nm, 'exact', 900000, 'event', 'capacity_slot', v.dur, v.place,
       now() - interval '30 days', now() - interval '30 days'
  from providers p, (values ('$APPT', 'Manicure', 30, 'at_provider'),
                            ('$HOME', 'Limpeza em casa', 120, 'at_client'),
                            ('$LEGACY', 'Pacote', null, null)) v(id, nm, dur, place)
 where p.slug = 't-m79-service';
insert into provider_working_hours (provider_id, weekday, opens, closes)
select p.id, d, '08:00', '18:00' from providers p, generate_series(1, 7) d where p.slug = 't-m79-service';
insert into bookings (provider_id, client_id, service_id, status, starts_at, ends_at, total_minor, created_at, updated_at)
select p.id, '$CLIENT', '$APPT', s, (($DAY + d)::timestamp + time '10:00') at time zone 'Africa/Luanda',
       (($DAY + d)::timestamp + time '10:00') at time zone 'Africa/Luanda', 900000,
       now() - interval '2 days', now() - interval '2 days'
  from providers p, (values ('requested', 1), ('confirmed', 2)) v(s, d) where p.slug = 't-m79-service';
insert into bookings (provider_id, resource_id, status, starts_at, ends_at, created_at, updated_at)
select p.id, r.id, 'blocked', now() + interval '40 days', now() + interval '40 days 12 hours',
       now() - interval '2 days', now() - interval '2 days'
  from providers p join resources r on r.provider_id = p.id where p.slug = 't-m79v-venue';
update platform_switches set is_on = false where key = 'home_visits_open';
commit;
SQL

SVC=$(psql -tAc "select id from providers where slug = 't-m79-service'")
VEN=$(psql -tAc "select id from providers where slug = 't-m79v-venue'")
ROOM=$(psql -tAc "select id from resources where provider_id = '$VEN'")

RC=0
check() { if [ "$2" = "$3" ]; then echo "PASS: $1"; else echo "FAIL: $1"; echo "   got:      $2"; echo "   expected: $3"; RC=1; fi; }

as() {   # $1 role, $2 user or '', then SQL on stdin
  { echo "\\set VERBOSITY verbose"
    echo "begin; set local role $1;"
    if [ -n "$2" ]; then echo "select set_config('request.jwt.claims', json_build_object('sub', '$2')::text, true) \\g /dev/null"; fi
    cat
    echo "commit;"; } | psql -tA -q -v ON_ERROR_STOP=1 2>&1
}

# The 59b build's reads, by the columns it maps.
reads() {
  echo "-- the parceiro's bookings (lib/booking.ts providerBookings)"
  as authenticated "$OWNER" <<SQL
select b.id, b.status, b.starts_at, b.ends_at, b.appointment, b.buffer_minutes, b.expires_at, cc.full_name, s.name
  from bookings b left join lateral booking_client_contact(b.id) cc on true left join services s on s.id = b.service_id
 where b.provider_id = '$SVC' order by case b.status when 'requested' then 0 else 1 end, b.starts_at;
SQL
  echo "-- the client's bookings (lib/booking.ts clientBookings)"
  as authenticated "$CLIENT" <<SQL
select b.id, b.status, b.starts_at, b.ends_at, p.name, s.name from bookings b join providers p on p.id = b.provider_id
  left join services s on s.id = b.service_id where b.client_id = '$CLIENT' order by b.created_at desc, b.id;
SQL
  echo "-- one booking (lib/booking.ts bookingDetail, as the 59b build reads it)"
  as authenticated "$CLIENT" <<SQL
select b.id, s.service_place, (select a.address_line from provider_address(p.id) a), coalesce(pr.phone, cc.phone)
  from bookings b join providers p on p.id = b.provider_id left join profiles pr on pr.id = b.client_id
  left join lateral booking_client_contact(b.id) cc on true left join services s on s.id = b.service_id
 where b.client_id = '$CLIENT' order by b.id;
SQL
  echo "-- the free times of an appointment offering (lib/appointments.ts freeSlots)"
  as anon "" <<SQL
select s from service_free_slots('$APPT', $DAY + 2) s;
SQL
  echo "-- the venue calendar (lib/provider.ts availability)"
  as anon "" <<SQL
select to_char(g.d, 'YYYY-MM-DD'), resource_is_free('$ROOM', g.d::timestamp at time zone 'Africa/Luanda',
       (g.d + 1)::timestamp at time zone 'Africa/Luanda' - interval '1 second')
  from (select d::date as d from generate_series(current_date + 38, current_date + 42, interval '1 day') d) g;
SQL
}

BEFORE_READS="$(reads)"
BEFORE_BOOKINGS="$(psql -tAc "select string_agg(id || '@' || updated_at || '@' || ends_at, ',' order by id) from bookings")"
echo "$BEFORE_READS" | grep -qi 'error' && { echo "FAIL: a read errored before 0079"; echo "$BEFORE_READS"; exit 1; }

psql -q -v ON_ERROR_STOP=1 -f "$ROOT/supabase/migrations/0079_booking_addresses.sql" >/dev/null 2>&1 \
  || { echo "FAIL: 0079 did not apply"; exit 1; }

AFTER_READS="$(reads)"
check "the deployed build's booking, free-time and calendar reads return the same rows" \
  "$(echo "$AFTER_READS" | md5)" "$(echo "$BEFORE_READS" | md5)"
[ "$(echo "$AFTER_READS" | md5)" = "$(echo "$BEFORE_READS" | md5)" ] || diff <(echo "$BEFORE_READS") <(echo "$AFTER_READS")
check "applying rewrites no booking (updated_at and ends_at unchanged)" \
  "$(psql -tAc "select string_agg(id || '@' || updated_at || '@' || ends_at, ',' order by id) from bookings")" "$BEFORE_BOOKINGS"
check "booking_addresses starts empty" "$(psql -tAc "select count(*) from booking_addresses")" "0"

# ---- what the 59b build writes ---------------------------------------------
# lib/booking.ts requestBooking as the 59b build sends it: a service and a
# start (the end is a placeholder the database replaces), no address.
APPT_REQ() {  # $1 service, $2 Luanda time on DAY
  as authenticated "$CLIENT" <<SQL
insert into bookings (provider_id, client_id, resource_id, service_id, status, starts_at, ends_at, party_size, notes, policy_snapshot)
values ('$SVC', '$CLIENT', null, '$1', 'requested', ($DAY::timestamp + time '$2') at time zone 'Africa/Luanda',
        ($DAY::timestamp + time '$2') at time zone 'Africa/Luanda', null, null,
        (select to_jsonb(cp) from cancellation_policies cp where cp.is_active
            and (cp.provider_id = '$SVC' or cp.provider_id is null) order by cp.provider_id nulls last limit 1))
returning id;
SQL
}
for i in $(seq 1 20); do APPT_REQ "$APPT" "11:00" >/dev/null; done
check "20 appointment requests with the 59b build's INSERT are all taken, each 30 minutes, derived" \
  "$(psql -tAc "select count(*) from bookings where service_id = '$APPT' and status = 'requested' and appointment
                  and starts_at = ($DAY::timestamp + time '11:00') at time zone 'Africa/Luanda'
                  and ends_at = starts_at + interval '30 minutes' and buffer_minutes = 0")" "20"

check "a free-window request naming a legacy service keeps the end it sent" "$(as authenticated "$CLIENT" <<SQL
insert into bookings (provider_id, client_id, service_id, status, starts_at, ends_at)
values ('$SVC', '$CLIENT', '$LEGACY', 'requested', now() + interval '15 days', now() + interval '15 days 3 hours')
returning ends_at - starts_at;
SQL
)" "03:00:00"

hold() {  # $1 booking
  as authenticated "$OWNER" <<SQL
update bookings set status = 'accepted' where id = '$1';
update bookings set status = 'awaiting_payment', total_minor = 900000 where id = '$1';
SQL
}
IDS=($(psql -tAc "select id from bookings where service_id = '$APPT' and status = 'requested'
                    and starts_at = ($DAY::timestamp + time '11:00') at time zone 'Africa/Luanda' order by id limit 3"))
check "the parceiro holds two of them (a capacity of two)" "$(hold "${IDS[0]}")$(hold "${IDS[1]}")" ""
check "a third hold over the same time is refused with the same 23P01" \
  "$(hold "${IDS[2]}" | grep -o 'capacity' | head -1)" "capacity"

V1=$(as authenticated "$CLIENT" <<SQL
insert into bookings (provider_id, client_id, resource_id, status, starts_at, ends_at)
values ('$VEN', '$CLIENT', '$ROOM', 'requested', now() + interval '60 days', now() + interval '60 days 6 hours') returning id;
SQL
)
check "a venue request keeps its shape and is held as before" \
  "$(psql -tAc "select blocks_calendar || '/' || appointment from bookings where id = '$V1'")$(as authenticated "$VENUE_OWNER" <<SQL
update bookings set status = 'accepted' where id = '$V1';
update bookings set status = 'confirmed' where id = '$V1';
SQL
)" "true/false"

# ---- a home service, as the 59b build would send it (no address) ------------
check "while home_visits_open is off, a home request is refused at once, by name" \
  "$(APPT_REQ "$HOME" "09:00" | grep -o 'CONSTRAINT NAME:  bookings_address_required\|ainda não disponível' | sort -u | tr '\n' '/')" \
  "CONSTRAINT NAME:  bookings_address_required/ainda não disponível/"
psql -q -c "update platform_switches set is_on = true where key = 'home_visits_open'" >/dev/null
check "with it on, a home request without an address is refused at commit, by name" \
  "$(APPT_REQ "$HOME" "09:00" | grep -o "CONSTRAINT NAME:  bookings_address_required\|needs the client's address" | sort -u | tr '\n' '/')" \
  "CONSTRAINT NAME:  bookings_address_required/needs the client's address/"
check "and nothing of it is kept" \
  "$(psql -tAc "select count(*) from bookings where service_id = '$HOME'")" "0"

[ "$RC" -eq 0 ] && echo "PASS: 0079 applies under the deployed build without changing a read or a write it makes"
exit $RC
