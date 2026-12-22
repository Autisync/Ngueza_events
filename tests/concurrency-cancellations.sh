#!/usr/bin/env bash
# =====================================================================
# Two cancellations by one parceiro at the same moment (0069, slice 47b).
#
# raise_cancellation_flag() counts the parceiro's cancellations inside
# the window. Two transactions cancelling at once would each count only
# themselves (neither sees the other's uncommitted event) and both stay
# under a threshold of 2, so no flag would ever be raised for them,
# unless the count runs under the per-provider advisory lock.
#
# Deterministic: the first cancellation is held open for two seconds, and
# the second starts while it is. With the lock the second waits, then
# counts both and raises one flag. Without it, no flag.
# =====================================================================
set -uo pipefail
: "${PGDATABASE:=ngueza}"

case "$PGDATABASE" in
  *test*|ngueza) ;;
  *) echo "refusing to run against '$PGDATABASE' — use a disposable database"; exit 2 ;;
esac

OWNER=91690000-0000-0000-0000-0000000000c1
CLIENT=91690000-0000-0000-0000-0000000000c2

fixture() {
  psql -v ON_ERROR_STOP=1 -tA -q <<SQL
select tests_user('$OWNER', 'dona@g69c.ao', 'provider') \g /dev/null
select tests_user('$CLIENT', 'cliente@g69c.ao', 'client') \g /dev/null
do \$\$
begin
  if not exists (select 1 from providers where slug = 't-g69c-venue') then
    perform tests_provider('$OWNER', 'venue', 'g69c');
  end if;
end \$\$;
-- Two days no earlier run took (a day picked at random, years ahead).
with day as (select date_trunc('day', now()) + make_interval(days => 3000 + floor(random() * 5000)::int * 2) as at)
insert into bookings (provider_id, client_id, resource_id, status, starts_at, ends_at)
select p.id, '$CLIENT', r.id, 'confirmed', day.at + make_interval(days => d), day.at + make_interval(days => d, hours => 6)
  from providers p join resources r on r.provider_id = p.id, day, generate_series(0, 1) d
 where p.slug = 't-g69c-venue'
returning id;
SQL
}
IDS=$(fixture) || { echo "FAIL: fixture setup did not apply"; exit 1; }
B1=$(echo "$IDS" | sed -n 1p); B2=$(echo "$IDS" | sed -n 2p)
[ -n "$B1" ] && [ -n "$B2" ] || { echo "FAIL: fixture bookings not created"; exit 1; }
BEFORE=$(psql -tAc "select count(*) from provider_cancellation_flags f join providers p on p.id = f.provider_id where p.slug = 't-g69c-venue'")

OUT=$(mktemp -d)
trap 'rm -rf "$OUT"' EXIT

cancel() {
  psql -tA -q -v ON_ERROR_STOP=1 >"$OUT/$1" 2>&1 <<SQL
begin;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '$OWNER')::text, true) \g /dev/null
update bookings set status = 'cancelled_provider', cancellation_reason = 'Obras no salão.' where id = '$2';
select pg_sleep($3) \g /dev/null
commit;
SQL
}

cancel s1 "$B1" 2 &
S1=$!
sleep 0.5
cancel s2 "$B2" 0
wait "$S1"

AFTER=$(psql -tAc "select count(*) from provider_cancellation_flags f join providers p on p.id = f.provider_id where p.slug = 't-g69c-venue'")
NEW=$((AFTER - BEFORE))
echo "flags raised by two cancellations at once: $NEW (errors: $(cat "$OUT/s1" "$OUT/s2" | tr '\n' ' '))"

if [ "$NEW" = "1" ] && [ ! -s "$OUT/s1" ] && [ ! -s "$OUT/s2" ]; then
  echo "PASS: two cancellations by one parceiro at once raise exactly one flag"
else
  echo "FAIL: expected exactly one flag and no errors"
  exit 1
fi
