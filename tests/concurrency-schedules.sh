#!/usr/bin/env bash
# =====================================================================
# Opening hours and time off saved at the same moment (0077, slice 59a).
#
# Both caps are counts in a trigger: at most 3 intervals a day per scope,
# at most 200 periods of time off still to come per parceiro. Two
# transactions inserting at once would each count only the committed rows
# (neither sees the other's), and both pass, unless the count runs under
# the per-parceiro advisory lock.
#
#   * 10 transactions at once, each adding one Wednesday interval that
#     overlaps no other: exactly 3 commit, 7 are refused by name;
#   * with 198 periods still to come, 10 transactions at once each adding
#     one: exactly 2 commit, 8 are refused by name.
#
# Each transaction holds its row for a second before committing, so the
# others start while it is open.
# =====================================================================
set -uo pipefail
: "${PGDATABASE:=ngueza}"

case "$PGDATABASE" in
  *test*|ngueza) ;;
  *) echo "refusing to run against '$PGDATABASE' — use a disposable database"; exit 2 ;;
esac

OWNER=91770000-0000-0000-0000-0000000000c1

PROVIDER=$(psql -v ON_ERROR_STOP=1 -tA -q <<SQL
select tests_user('$OWNER', 'dona@g77c.ao', 'provider') \g /dev/null
do \$\$
begin
  if not exists (select 1 from providers where slug = 't-g77c-service') then
    perform tests_provider('$OWNER', 'service', 'g77c');
  end if;
end \$\$;
select id from providers where slug = 't-g77c-service';
SQL
) || { echo "FAIL: fixture setup did not apply"; exit 1; }
[ -n "$PROVIDER" ] || { echo "FAIL: fixture provider not created"; exit 1; }

psql -v ON_ERROR_STOP=1 -q <<SQL >/dev/null || { echo "FAIL: fixture rows did not apply"; exit 1; }
delete from provider_working_hours where provider_id = '$PROVIDER';
delete from provider_time_off where provider_id = '$PROVIDER';
insert into provider_time_off (provider_id, starts_at, ends_at)
select '$PROVIDER', now() + g * interval '1 day', now() + g * interval '1 day' + interval '1 hour'
  from generate_series(1, 198) g;
SQL

OUT=$(mktemp -d)
trap 'rm -rf "$OUT"' EXIT

as_owner() {   # $1 output file, $2 statement
  psql -tA -q -v ON_ERROR_STOP=1 >"$OUT/$1" 2>&1 <<SQL
begin;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '$OWNER')::text, true) \g /dev/null
$2;
select pg_sleep(1) \g /dev/null
commit;
SQL
}

RC=0

# ---- 1. hours: 10 intervals for one day at once ----------------------------
for i in $(seq 0 9); do
  h=$(printf '%02d' $((8 + i)))
  as_owner "h$i" "insert into provider_working_hours (provider_id, weekday, opens, closes)
                  values ('$PROVIDER', 3, '$h:00', '$h:30')" &
done
wait
SAVED=$(psql -tAc "select count(*) from provider_working_hours where provider_id = '$PROVIDER' and weekday = 3")
REFUSED=$(cat "$OUT"/h* | grep -c 'at most 3 intervals a day')
echo "intervals saved for one day by 10 at once: $SAVED (refused by name: $REFUSED)"
if [ "$SAVED" = "3" ] && [ "$REFUSED" = "7" ]; then
  echo "PASS: 10 intervals for one day at once: exactly 3 saved, the rest refused (provider_working_hours_per_day)"
else
  echo "FAIL: expected exactly 3 intervals and 7 named refusals"; cat "$OUT"/h* | sort | uniq -c; RC=1
fi

# ---- 2. time off: 10 periods at once, 2 places left ------------------------
for i in $(seq 0 9); do
  as_owner "t$i" "insert into provider_time_off (provider_id, starts_at, ends_at)
                  values ('$PROVIDER', now() + interval '$((300 + i)) days', now() + interval '$((301 + i)) days')" &
done
wait
SAVED=$(psql -tAc "select count(*) from provider_time_off where provider_id = '$PROVIDER' and ends_at > now()")
REFUSED=$(cat "$OUT"/t* | grep -c 'at most 200 periods')
echo "periods still to come after 10 at once with 2 places left: $SAVED (refused by name: $REFUSED)"
if [ "$SAVED" = "200" ] && [ "$REFUSED" = "8" ]; then
  echo "PASS: 10 periods of time off at once with 2 places left: exactly 2 saved, the rest refused (provider_time_off_limit)"
else
  echo "FAIL: expected 200 periods and 8 named refusals"; cat "$OUT"/t* | sort | uniq -c; RC=1
fi

psql -q -c "delete from provider_working_hours where provider_id = '$PROVIDER';
            delete from provider_time_off where provider_id = '$PROVIDER';" >/dev/null
exit $RC
