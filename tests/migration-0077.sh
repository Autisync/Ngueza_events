#!/usr/bin/env bash
# =====================================================================
# Rehearsal of 0077 (slice 59a) on a database built as live is: Supabase's
# platform grants, every migration before 0077, and parceiros with
# services and bookings in several states.
#
#   * the queries the build deployed today makes return the same rows
#     before and after: the painel's services (as the owner), the public
#     page's services and a search's cheapest price (as a visitor), the
#     parceiro's bookings (as the owner), and the two kill switches;
#   * applying rewrites no service: updated_at is unchanged, and every
#     existing service reads null/0/60/30/null; it writes no audit row;
#   * what today's build writes still works after: a parceiro adds and
#     edits a service with the columns it knows (the edit is audited as
#     before), a client asks for a time-window booking of a service and a
#     venue date, the parceiro accepts and asks for payment, and a second
#     hold over the same capacity is refused with the same 23P01;
#   * the two new tables start empty, and home_visits_open is off.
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
  [[ "$n" < "0077" ]] || continue
  psql -q -v ON_ERROR_STOP=1 -f "$f" >/dev/null 2>&1 || { echo "FAIL: could not build to the migration before 0077 ($f)"; exit 1; }
done
psql -q -v ON_ERROR_STOP=1 -f "$ROOT/tests/bootstrap/00_auth_shim.sql" >/dev/null || exit 1

OWNER=91770000-0000-0000-0000-0000000000e1
VENUE_OWNER=91770000-0000-0000-0000-0000000000e2
CLIENT=91770000-0000-0000-0000-0000000000e3

# A cleaning business (a service, two teams) with three services, one
# retired, and a venue with its space; bookings requested, confirmed and
# blocked; one service edited, so the audit trail has a row from before.
psql -q -v ON_ERROR_STOP=1 >/dev/null <<SQL || { echo "FAIL: fixtures"; exit 1; }
begin;
select tests_user('$OWNER', 'limpezas@m77.ao', 'provider');
select tests_user('$VENUE_OWNER', 'salao@m77.ao', 'provider');
select tests_user('$CLIENT', 'cliente@m77.ao', 'client');
select tests_provider('$OWNER', 'service', 'm77');
select tests_provider('$VENUE_OWNER', 'venue', 'm77v');
update providers set concurrency_limit = 2 where slug = 't-m77-service';
insert into services (id, provider_id, category_id, name, price_mode, price_minor, price_unit, created_at, updated_at)
select ('94770000-0000-0000-0000-0000000000e' || n)::uuid, p.id, p.category_id, nm, 'exact', pr, 'event',
       now() - interval '30 days', now() - interval '30 days'
  from providers p, (values (1, 'Limpeza de casa', 1500000), (2, 'Limpeza profunda', 3000000),
                            (3, 'Limpeza de escritório', 2000000)) v(n, nm, pr)
 where p.slug = 't-m77-service';
update services set is_active = false where id = '94770000-0000-0000-0000-0000000000e3';
insert into services (id, provider_id, category_id, name, price_mode, price_minor, price_unit, created_at, updated_at)
select '94770000-0000-0000-0000-0000000000e9', p.id, p.category_id, 'Aluguer do salão', 'exact', 90000000, 'event',
       now() - interval '30 days', now() - interval '30 days'
  from providers p where p.slug = 't-m77v-venue';
insert into bookings (provider_id, client_id, service_id, status, starts_at, ends_at)
select p.id, '$CLIENT', '94770000-0000-0000-0000-0000000000e1', s, now() + interval '20 days' + d * interval '1 day',
       now() + interval '20 days' + d * interval '1 day' + interval '3 hours'
  from providers p, (values ('requested', 0), ('confirmed', 1)) v(s, d) where p.slug = 't-m77-service';
insert into bookings (provider_id, resource_id, status, starts_at, ends_at)
select p.id, r.id, 'blocked', now() + interval '40 days', now() + interval '40 days 12 hours'
  from providers p join resources r on r.provider_id = p.id where p.slug = 't-m77v-venue';
commit;
SQL

SVC=$(psql -tAc "select id from providers where slug = 't-m77-service'")
VEN=$(psql -tAc "select id from providers where slug = 't-m77v-venue'")
ROOM=$(psql -tAc "select id from resources where provider_id = '$VEN'")

RC=0
check() { if [ "$2" = "$3" ]; then echo "PASS: $1"; else echo "FAIL: $1"; echo "   got:      $2"; echo "   expected: $3"; RC=1; fi; }

# As a role, with claims: what lib/db.ts asRole() does.
as() {   # $1 role, $2 user or '', then SQL on stdin
  { echo "begin; set local role $1;"
    if [ -n "$2" ]; then echo "select set_config('request.jwt.claims', json_build_object('sub', '$2')::text, true) \\g /dev/null"; fi
    cat
    echo "commit;"; } | psql -tA -q -v ON_ERROR_STOP=1 2>&1
}

# The deployed build's reads, verbatim where they touch services.
reads() {
  echo "-- painel services (lib/painel.ts ownedServices)"
  as authenticated "$OWNER" <<SQL
select s.id, s.name, s.description, s.category_id, s.price_mode, s.price_minor, s.price_max_minor,
       s.price_unit, pu.label as price_unit_label, s.min_capacity, s.max_capacity,
       s.fulfilment_model, s.concurrency_limit
  from services s join price_units pu on pu.slug = s.price_unit
 where s.provider_id = '$SVC' and s.is_active
 order by (s.price_mode <> 'on_request') desc, s.price_minor asc nulls last;
SQL
  echo "-- public page services (lib/provider.ts)"
  as anon "" <<SQL
select sv.id, sv.name, sv.description, sv.price_mode, sv.price_minor, sv.price_max_minor,
       sv.price_unit, pu.label as price_unit_label,
       sv.min_capacity, sv.max_capacity, cat.name as category_name
  from services sv join categories cat on cat.id = sv.category_id
  join price_units pu on pu.slug = sv.price_unit
 where sv.provider_id in ('$SVC', '$VEN') and sv.is_active
 order by sv.provider_id, (sv.price_mode <> 'on_request') desc, sv.price_minor asc nulls last;
SQL
  echo "-- search: the cheapest price per parceiro (lib/search.ts)"
  as anon "" <<SQL
select p.id, s.price_mode, s.price_minor, s.price_max_minor, s.price_unit,
       (select array_agg(cat2.name) from services sv2 join categories cat2 on cat2.id = sv2.category_id
         where sv2.provider_id = p.id and sv2.is_active) as extra_category_names
  from providers p
  left join lateral (
    select price_mode, price_minor, price_max_minor, price_unit
      from services where provider_id = p.id and is_active
     order by (price_mode <> 'on_request') desc, price_minor asc nulls last limit 1
  ) s on true
 where p.is_published and p.verification_status = 'verified' and p.id in ('$SVC', '$VEN')
 order by p.id;
SQL
  echo "-- the parceiro's bookings"
  as authenticated "$OWNER" <<SQL
select id, status, service_id, starts_at, ends_at, blocks_calendar from bookings where provider_id = '$SVC' order by starts_at;
SQL
  echo "-- kill switches (lib/switches.ts pausedNotice)"
  as anon "" <<SQL
select key, is_on, message from platform_switches where key in ('bookings_paused', 'signups_paused') order by key;
SQL
}

BEFORE_READS="$(reads)"
BEFORE_SERVICES="$(psql -tAc "select string_agg(id || '@' || updated_at, ',' order by id) from services")"
BEFORE_AUDIT="$(psql -tAc "select count(*) from audit_log")"
echo "$BEFORE_READS" | grep -qi 'error' && { echo "FAIL: a read errored before 0077"; echo "$BEFORE_READS"; exit 1; }

psql -q -v ON_ERROR_STOP=1 -f "$ROOT/supabase/migrations/0077_appointment_schedules.sql" >/dev/null 2>&1 \
  || { echo "FAIL: 0077 did not apply"; exit 1; }

AFTER_READS="$(reads)"
check "the deployed build's painel, public page, search, bookings and switch reads return the same rows" \
  "$(echo "$AFTER_READS" | md5)" "$(echo "$BEFORE_READS" | md5)"
[ "$(echo "$AFTER_READS" | md5)" = "$(echo "$BEFORE_READS" | md5)" ] || diff <(echo "$BEFORE_READS") <(echo "$AFTER_READS")

check "applying rewrites no service (updated_at unchanged)" \
  "$(psql -tAc "select string_agg(id || '@' || updated_at, ',' order by id) from services")" "$BEFORE_SERVICES"
check "every existing service reads null/0/60/30/null" \
  "$(psql -tAc "select count(*) from services where duration_minutes is null and buffer_minutes = 0
                  and notice_minutes = 60 and slot_step_minutes = 30 and service_place is null")" \
  "$(psql -tAc "select count(*) from services")"
check "applying writes no audit row" "$(psql -tAc "select count(*) from audit_log")" "$BEFORE_AUDIT"
check "both new tables start empty, and home_visits_open is off" \
  "$(psql -tAc "select (select count(*) from provider_working_hours) || '/' || (select count(*) from provider_time_off)
                       || '/' || (select is_on from platform_switches where key = 'home_visits_open')")" "0/0/false"

# ---- what today's build writes ---------------------------------------------
check "the deployed build adds a service with the columns it knows" \
  "$(as authenticated "$OWNER" <<SQL
insert into services (provider_id, category_id, name, description, price_mode, price_minor,
                      price_max_minor, price_unit, min_capacity, max_capacity)
select '$SVC', category_id, 'Limpeza pós-obra', null, 'exact', 4000000, null, 'event', null, null
  from providers where id = '$SVC';
select count(*) from services where provider_id = '$SVC' and name = 'Limpeza pós-obra' and notice_minutes = 60;
SQL
)" "1"

AUDIT_BEFORE_EDIT="$(psql -tAc "select count(*) from audit_log where target_id = '94770000-0000-0000-0000-0000000000e2'")"
check "the deployed build edits a service, and the price change is audited as before" \
  "$(as authenticated "$OWNER" <<SQL
update services
   set category_id = category_id, name = 'Limpeza profunda (casa)', description = null, price_mode = 'exact',
       price_minor = 3200000, price_max_minor = null, price_unit = 'event', min_capacity = null, max_capacity = null
 where id = '94770000-0000-0000-0000-0000000000e2' and provider_id = '$SVC' and is_active;
SQL
)$(psql -tAc "select count(*) - $AUDIT_BEFORE_EDIT || ':' || (select after::text from audit_log
                where target_id = '94770000-0000-0000-0000-0000000000e2' order by id desc limit 1)
                from audit_log where target_id = '94770000-0000-0000-0000-0000000000e2'")" \
  '1:{"price_minor": 3200000}'

# lib/booking.ts requestBooking and transition, as today's build sends them.
REQ() {  # $1 provider, $2 resource or null, $3 service or null, $4 days ahead
  as authenticated "$CLIENT" <<SQL
insert into bookings (provider_id, client_id, resource_id, service_id, status, starts_at, ends_at, party_size, notes, policy_snapshot)
values ('$1', '$CLIENT', $2, $3, 'requested', now() + interval '$4 days', now() + interval '$4 days 3 hours', null, null,
        (select to_jsonb(cp) from cancellation_policies cp where cp.is_active
            and (cp.provider_id = '$1' or cp.provider_id is null) order by cp.provider_id nulls last limit 1))
returning id;
SQL
}
B1=$(REQ "$SVC" null "'94770000-0000-0000-0000-0000000000e1'" 50)
B2=$(REQ "$SVC" null "'94770000-0000-0000-0000-0000000000e1'" 50)
B3=$(REQ "$SVC" null "'94770000-0000-0000-0000-0000000000e1'" 50)
B4=$(REQ "$VEN" "'$ROOM'" null 60)
check "a client asks for three service windows and a venue date as today's build does" \
  "$(psql -tAc "select count(*) from bookings where id in ('$B1', '$B2', '$B3', '$B4') and status = 'requested'")" "4"
check "each keeps its shape: the service windows hold no calendar, the venue date does" \
  "$(psql -tAc "select string_agg(blocks_calendar::text, ',' order by starts_at, blocks_calendar) from bookings where id in ('$B1', '$B2', '$B4')")" \
  "false,false,true"

hold() {  # $1 booking
  as authenticated "$OWNER" <<SQL
update bookings set status = 'accepted' where id = '$1';
update bookings set status = 'awaiting_payment', total_minor = 1500000 where id = '$1';
SQL
}
check "the parceiro holds two of them (a capacity of two)" "$(hold "$B1")$(hold "$B2")" ""
check "a third hold over the same time is refused with today's 23P01" \
  "$(hold "$B3" | grep -o 'service_capacity\|23P01\|capacity' | head -1)" "capacity"

[ "$RC" -eq 0 ] && echo "PASS: 0077 applies under the deployed build without changing a read or a write it makes"
exit $RC
