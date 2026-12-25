#!/usr/bin/env bash
# =====================================================================
# Rehearsal of 0078 (slice 59b) on a database built as live is: Supabase's
# platform grants, every migration before 0078, and parceiros with
# services, opening hours, time off and bookings in several states. One
# service already has a duration, as a parceiro on the 59a build may set.
#
#   * the deployed (59a) build's reads return the same rows before and
#     after: the parceiro's bookings, the client's bookings, the venue
#     calendar's free days and a painel time-off overlap list;
#   * applying rewrites no booking (updated_at unchanged) and every
#     existing booking reads appointment false, buffer 0;
#   * what the 59a build writes still works, with the same shapes and
#     counts: 50 time-window requests with no service (its only kind),
#     each with the end it sent, no appointment, no buffer and 48 h to
#     answer; the parceiro holds two of them at a capacity of two and the
#     third is refused with the same 23P01; a venue request, its hold, a
#     blocked date and a client's cancellation; a second hold of the held
#     venue date refused as before.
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
  [[ "$n" < "0078" ]] || continue
  psql -q -v ON_ERROR_STOP=1 -f "$f" >/dev/null 2>&1 || { echo "FAIL: could not build to the migration before 0078 ($f)"; exit 1; }
done
psql -q -v ON_ERROR_STOP=1 -f "$ROOT/tests/bootstrap/00_auth_shim.sql" >/dev/null || exit 1

OWNER=91780000-0000-0000-0000-0000000000e1
VENUE_OWNER=91780000-0000-0000-0000-0000000000e2
CLIENT=91780000-0000-0000-0000-0000000000e3

psql -q -v ON_ERROR_STOP=1 >/dev/null <<SQL || { echo "FAIL: fixtures"; exit 1; }
begin;
select tests_user('$OWNER', 'limpezas@m78.ao', 'provider');
select tests_user('$VENUE_OWNER', 'salao@m78.ao', 'provider');
select tests_user('$CLIENT', 'cliente@m78.ao', 'client');
select tests_provider('$OWNER', 'service', 'm78');
select tests_provider('$VENUE_OWNER', 'venue', 'm78v');
update providers set concurrency_limit = 2 where slug = 't-m78-service';
insert into services (id, provider_id, category_id, name, price_mode, price_minor, price_unit, duration_minutes,
                      buffer_minutes, created_at, updated_at)
select ('94780000-0000-0000-0000-0000000000e' || n)::uuid, p.id, p.category_id, nm, 'exact', pr, 'event', dur, buf,
       now() - interval '30 days', now() - interval '30 days'
  from providers p, (values (1, 'Limpeza de casa', 1500000, null::int, 0),
                            (2, 'Limpeza rápida', 900000, 60, 15)) v(n, nm, pr, dur, buf)
 where p.slug = 't-m78-service';
insert into provider_working_hours (provider_id, weekday, opens, closes)
select p.id, d, '08:00', '18:00' from providers p, generate_series(1, 6) d where p.slug = 't-m78-service';
insert into provider_time_off (provider_id, starts_at, ends_at, note)
select p.id, now() + interval '19 days', now() + interval '22 days', 'Férias'
  from providers p where p.slug = 't-m78-service';
insert into bookings (provider_id, client_id, service_id, status, starts_at, ends_at, created_at, updated_at)
select p.id, '$CLIENT', null, s, now() + interval '20 days' + d * interval '1 day',
       now() + interval '20 days' + d * interval '1 day' + interval '3 hours',
       now() - interval '2 days', now() - interval '2 days'
  from providers p, (values ('requested', 0), ('confirmed', 1)) v(s, d) where p.slug = 't-m78-service';
insert into bookings (provider_id, resource_id, status, starts_at, ends_at, created_at, updated_at)
select p.id, r.id, 'blocked', now() + interval '40 days', now() + interval '40 days 12 hours',
       now() - interval '2 days', now() - interval '2 days'
  from providers p join resources r on r.provider_id = p.id where p.slug = 't-m78v-venue';
commit;
SQL

SVC=$(psql -tAc "select id from providers where slug = 't-m78-service'")
VEN=$(psql -tAc "select id from providers where slug = 't-m78v-venue'")
ROOM=$(psql -tAc "select id from resources where provider_id = '$VEN'")

RC=0
check() { if [ "$2" = "$3" ]; then echo "PASS: $1"; else echo "FAIL: $1"; echo "   got:      $2"; echo "   expected: $3"; RC=1; fi; }

as() {   # $1 role, $2 user or '', then SQL on stdin
  { echo "begin; set local role $1;"
    if [ -n "$2" ]; then echo "select set_config('request.jwt.claims', json_build_object('sub', '$2')::text, true) \\g /dev/null"; fi
    cat
    echo "commit;"; } | psql -tA -q -v ON_ERROR_STOP=1 2>&1
}

# The 59a build's reads, by the columns it maps.
reads() {
  echo "-- the parceiro's bookings (lib/booking.ts providerBookings)"
  as authenticated "$OWNER" <<SQL
select b.id, b.status, b.starts_at, b.ends_at, b.party_size, b.total_minor, b.expires_at, cc.full_name
  from bookings b left join lateral booking_client_contact(b.id) cc on true
 where b.provider_id = '$SVC' order by case b.status when 'requested' then 0 else 1 end, b.starts_at;
SQL
  echo "-- the client's bookings (lib/booking.ts clientBookings)"
  as authenticated "$CLIENT" <<SQL
select b.id, b.status, b.starts_at, b.ends_at, p.name from bookings b join providers p on p.id = b.provider_id
 where b.client_id = '$CLIENT' order by b.created_at desc, b.id;
SQL
  echo "-- the venue calendar (lib/provider.ts availability)"
  as anon "" <<SQL
select to_char(g.d, 'YYYY-MM-DD'), resource_is_free('$ROOM', g.d::timestamp at time zone 'Africa/Luanda',
       (g.d + 1)::timestamp at time zone 'Africa/Luanda' - interval '1 second')
  from (select d::date as d from generate_series(current_date + 38, current_date + 42, interval '1 day') d) g;
SQL
  echo "-- time off with its overlaps (lib/schedule.ts timeOffPage)"
  as authenticated "$OWNER" <<SQL
select t.id, (select count(*) from bookings b where b.provider_id = t.provider_id
               and b.status in ('requested', 'accepted', 'awaiting_payment', 'confirmed')
               and tstzrange(b.starts_at, b.ends_at) && tstzrange(t.starts_at, t.ends_at))
  from provider_time_off t where t.provider_id = '$SVC' and t.ends_at > now() order by t.starts_at, t.id;
SQL
}

BEFORE_READS="$(reads)"
BEFORE_BOOKINGS="$(psql -tAc "select string_agg(id || '@' || updated_at || '@' || ends_at, ',' order by id) from bookings")"
echo "$BEFORE_READS" | grep -qi 'error' && { echo "FAIL: a read errored before 0078"; echo "$BEFORE_READS"; exit 1; }

psql -q -v ON_ERROR_STOP=1 -f "$ROOT/supabase/migrations/0078_appointment_bookings.sql" >/dev/null 2>&1 \
  || { echo "FAIL: 0078 did not apply"; exit 1; }

AFTER_READS="$(reads)"
check "the deployed build's booking, calendar and time-off reads return the same rows" \
  "$(echo "$AFTER_READS" | md5)" "$(echo "$BEFORE_READS" | md5)"
[ "$(echo "$AFTER_READS" | md5)" = "$(echo "$BEFORE_READS" | md5)" ] || diff <(echo "$BEFORE_READS") <(echo "$AFTER_READS")
check "applying rewrites no booking (updated_at and ends_at unchanged)" \
  "$(psql -tAc "select string_agg(id || '@' || updated_at || '@' || ends_at, ',' order by id) from bookings")" "$BEFORE_BOOKINGS"
check "every existing booking reads appointment false, buffer 0" \
  "$(psql -tAc "select count(*) from bookings where not appointment and buffer_minutes = 0")" \
  "$(psql -tAc "select count(*) from bookings")"

# ---- what the 59a build writes ---------------------------------------------
# lib/booking.ts requestBooking as the 59a build sends it: no service.
REQ() {  # $1 provider, $2 resource or null, $3 days ahead
  as authenticated "$CLIENT" <<SQL
insert into bookings (provider_id, client_id, resource_id, service_id, status, starts_at, ends_at, party_size, notes, policy_snapshot)
values ('$1', '$CLIENT', $2, null, 'requested', date_trunc('hour', now()) + interval '$3 days',
        date_trunc('hour', now()) + interval '$3 days 2 hours 7 minutes', null, null,
        (select to_jsonb(cp) from cancellation_policies cp where cp.is_active
            and (cp.provider_id = '$1' or cp.provider_id is null) order by cp.provider_id nulls last limit 1))
returning id;
SQL
}
for i in $(seq 1 50); do REQ "$SVC" null 50 >/dev/null; done
check "50 requests with the 59a build's INSERT are all taken" \
  "$(psql -tAc "select count(*) from bookings where provider_id = '$SVC' and status = 'requested'
                  and starts_at = date_trunc('hour', now()) + interval '50 days'")" "50"
check "each keeps the end it sent, no appointment, no buffer, no calendar, 48 h to answer" \
  "$(psql -tAc "select count(*) from bookings where provider_id = '$SVC' and starts_at = date_trunc('hour', now()) + interval '50 days'
                  and ends_at = starts_at + interval '2 hours 7 minutes' and not appointment and buffer_minutes = 0
                  and not blocks_calendar and expires_at - created_at between interval '47 hours 59 minutes' and interval '48 hours 1 minute'")" "50"

hold() {  # $1 booking
  as authenticated "$OWNER" <<SQL
update bookings set status = 'accepted' where id = '$1';
update bookings set status = 'awaiting_payment', total_minor = 1500000 where id = '$1';
SQL
}
IDS=($(psql -tAc "select id from bookings where provider_id = '$SVC' and starts_at = date_trunc('hour', now()) + interval '50 days' order by id limit 3"))
check "the parceiro holds two of them (a capacity of two)" "$(hold "${IDS[0]}")$(hold "${IDS[1]}")" ""
check "a third hold over the same time is refused with the same 23P01" \
  "$(hold "${IDS[2]}" | grep -o 'capacity' | head -1)" "capacity"
check "awaiting_payment keeps 24 h" \
  "$(psql -tAc "select count(*) from bookings where id in ('${IDS[0]}', '${IDS[1]}') and status = 'awaiting_payment'
                  and expires_at - updated_at between interval '23 hours 59 minutes' and interval '24 hours 1 minute'")" "2"

V1=$(REQ "$VEN" "'$ROOM'" 60)
V2=$(REQ "$VEN" "'$ROOM'" 60)
check "a venue request keeps its shape: the whole date, its space, no appointment" \
  "$(psql -tAc "select blocks_calendar || '/' || appointment || '/' || buffer_minutes from bookings where id = '$V1'")" "true/false/0"
check "the venue owner holds the date" "$(as authenticated "$VENUE_OWNER" <<SQL
update bookings set status = 'accepted' where id = '$V1';
update bookings set status = 'confirmed' where id = '$V1';
SQL
)" ""
check "the competing request was released, as before (0033)" \
  "$(psql -tAc "select status from bookings where id = '$V2'")" "unavailable"
check "the venue owner blocks another date (doBlockDate)" "$(as authenticated "$VENUE_OWNER" <<SQL
insert into bookings (provider_id, resource_id, status, starts_at, ends_at)
values ('$VEN', '$ROOM', 'blocked', now() + interval '70 days', now() + interval '70 days 10 hours');
SQL
)" ""
check "a second hold of a blocked date is refused by the exclusion constraint" \
  "$(as authenticated "$VENUE_OWNER" <<SQL | grep -o 'bookings_no_double_booking' | head -1
insert into bookings (provider_id, resource_id, status, starts_at, ends_at)
values ('$VEN', '$ROOM', 'blocked', now() + interval '70 days 1 hour', now() + interval '70 days 5 hours');
SQL
)" "bookings_no_double_booking"
check "the client cancels a request" "$(as authenticated "$CLIENT" <<SQL
update bookings set status = 'cancelled_client' where id = '${IDS[2]}';
SQL
)" ""

[ "$RC" -eq 0 ] && echo "PASS: 0078 applies under the deployed build without changing a read or a write it makes"
exit $RC
