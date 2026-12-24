#!/usr/bin/env bash
# =====================================================================
# Rehearsal of 0069 (slice 47b) on a database built as live is: Supabase's
# platform grants, every migration before 0069, and cancellations already
# in the booking trail:
#
#   * a parceiro with two cancellations of confirmed bookings inside the
#     last 90 days (and a client's cancellation, which does not count):
#     0069 raises exactly one flag for it, naming the two, at the later;
#   * a parceiro with one such cancellation 100 days ago and one 5 days
#     ago: no flag (the window);
#   * a parceiro whose confirmed bookings were cancelled by an
#     administrator and by the server, plus one of its own: no flag;
#   * after 0069, what the deployed build does still works and now feeds
#     the flag: the flagged parceiro's next cancellation raises no second
#     flag on its own; the second parceiro's next one, inside the window,
#     raises its first; the public rate stays hidden below the minimum.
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
  [[ "$n" < "0069" ]] || continue
  psql -q -v ON_ERROR_STOP=1 -f "$f" >/dev/null 2>&1 || { echo "FAIL: could not build to 0068 ($f)"; exit 1; }
done
psql -q -v ON_ERROR_STOP=1 -f "$ROOT/tests/bootstrap/00_auth_shim.sql" >/dev/null || exit 1

O1=91690000-0000-0000-0000-0000000000b1
O2=91690000-0000-0000-0000-0000000000b2
O3=91690000-0000-0000-0000-0000000000b3
CLIENT=91690000-0000-0000-0000-0000000000b5
ADMIN=91690000-0000-0000-0000-0000000000b9

# One confirmed booking for provider $1 on day +$2, returning its id.
booking() {
  psql -tA -v ON_ERROR_STOP=1 -c "insert into bookings (provider_id, client_id, resource_id, status, starts_at, ends_at)
    select p.id, '$CLIENT', r.id, 'confirmed', now() + make_interval(days => $2), now() + make_interval(days => $2, hours => 6)
      from providers p join resources r on r.provider_id = p.id where p.slug = 't-$1-venue' returning id" | head -1
}
# A cancellation from before 0069, made by $2 (a uuid, or '' for the
# server) on booking $1, $3 days ago: the status change as the deployed
# build makes it, then its event dated back (booking_events takes inserts).
cancelled_before() {
  local to=cancelled_provider; [ "$2" = "$CLIENT" ] && to=cancelled_client
  psql -q -v ON_ERROR_STOP=1 >/dev/null <<SQL
begin;
select set_config('request.jwt.claims', case when '$2' = '' then '' else json_build_object('sub', '$2')::text end, true);
update bookings set status = '$to', cancellation_reason = 'Motivo antigo.' where id = '$1';
commit;
-- The trail as an older cancellation left it: the same event, dated back.
alter table booking_events disable trigger booking_events_append_only;
update booking_events set created_at = now() - make_interval(days => $3)
 where booking_id = '$1' and to_status = '$to';
alter table booking_events enable trigger booking_events_append_only;
SQL
}

psql -q -v ON_ERROR_STOP=1 >/dev/null <<SQL || { echo "FAIL: fixtures"; exit 1; }
select tests_user('$O1', 'um@g69m.ao', 'provider');
select tests_user('$O2', 'dois@g69m.ao', 'provider');
select tests_user('$O3', 'tres@g69m.ao', 'provider');
select tests_user('$CLIENT', 'cliente@g69m.ao', 'client');
select tests_user('$ADMIN', 'admin@g69m.ao', 'admin');
select tests_provider('$O1', 'venue', 'g69m1');
select tests_provider('$O2', 'venue', 'g69m2');
select tests_provider('$O3', 'venue', 'g69m3');
SQL

cancelled_before "$(booking g69m1 30)" "$O1" 20
cancelled_before "$(booking g69m1 31)" "$O1" 10
cancelled_before "$(booking g69m1 32)" "$CLIENT" 5
cancelled_before "$(booking g69m2 30)" "$O2" 100
cancelled_before "$(booking g69m2 31)" "$O2" 5
cancelled_before "$(booking g69m3 30)" "$ADMIN" 5
cancelled_before "$(booking g69m3 31)" "" 4
cancelled_before "$(booking g69m3 32)" "$O3" 3
NEXT1=$(booking g69m1 40)
NEXT2=$(booking g69m2 40)

RC=0
check() { if [ "$2" = "$3" ]; then echo "PASS: $1"; else echo "FAIL: $1"; echo "   got:      $2"; echo "   expected: $3"; RC=1; fi; }

as_owner_cancels() {
  psql -tA -v ON_ERROR_STOP=1 2>&1 <<SQL | grep -vE '^(BEGIN|COMMIT|SET|UPDATE [0-9]+)?$' | tr '\n' ' ' | sed 's/ $//'
begin;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '$1')::text, true) \g /dev/null
update bookings set status = 'cancelled_provider', cancellation_reason = 'Obras no salão.' where id = '$2';
commit;
SQL
}

OUT="$(psql -q -v ON_ERROR_STOP=1 --single-transaction -f "$ROOT/supabase/migrations/0069_cancellation_record.sql" 2>&1)" \
  || { echo "FAIL: 0069 did not apply"; echo "   got: $OUT"; exit 1; }

check "0069: one flag, for the parceiro with two of its own cancellations in 90 days" \
  "$(psql -tA -c "select count(*) || '/' || min(p.slug) from provider_cancellation_flags f join providers p on p.id = f.provider_id")" \
  "1/t-g69m1-venue"
check "0069: the flag names those two (not the client's), under 2 in 90 days, raised at the later" \
  "$(psql -tA -c "select cardinality(f.cancellation_event_ids) || '/' || f.threshold || '/' || f.window_days || '/' || f.status || '/'
                         || (f.booking_event_id = (select max(e.id) from booking_events e join bookings b on b.id = e.booking_id
                                                    where b.provider_id = f.provider_id and e.to_status = 'cancelled_provider'))::text
                    from provider_cancellation_flags f")" "2/2/90/open/true"
check "0069: the settings start at 2 in 90 days, public from 10" \
  "$(psql -tA -c "select cancellation_flag_threshold || '/' || cancellation_flag_window_days || '/' || cancellation_public_min_bookings from platform_settings")" \
  "2/90/10"
check "0069: the record counts everything, the window only the flag (1 old + 1 recent; admin and server not counted)" \
  "$(psql -tA -c "select string_agg(p.slug || '=' || t.cancellations || '/' || t.bookings, ' ' order by p.slug)
                    from providers p cross join lateral provider_cancellation_tally(p.id) t")" \
  "t-g69m1-venue=2/4 t-g69m2-venue=2/3 t-g69m3-venue=1/3"

# ---- what the deployed build does, after 0069 -------------------------------
check "after 0069: the deployed build's cancellation still works for the flagged parceiro, and raises no second flag on its own" \
  "$(as_owner_cancels "$O1" "$NEXT1")$(psql -tA -c "select count(*) from provider_cancellation_flags")" "1"
check "after 0069: the second parceiro's next cancellation in the window raises its first flag" \
  "$(as_owner_cancels "$O2" "$NEXT2")$(psql -tA -c "select count(*) from provider_cancellation_flags f join providers p on p.id = f.provider_id where p.slug = 't-g69m2-venue'")" "1"
check "after 0069: a visitor sees no rate below the minimum of 10 bookings" \
  "$(psql -tA -c "begin; set local role anon; select count(*) from providers p cross join lateral provider_cancellation_rate(p.id); rollback;" | grep -E '^[0-9]+$')" "0"

[ "$RC" -eq 0 ] && echo "PASS: 0069 flags only parceiros already over the threshold, from the trail, and the deployed build feeds it afterwards"
exit $RC
