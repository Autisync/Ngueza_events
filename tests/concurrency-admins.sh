#!/usr/bin/env bash
# =====================================================================
# The last administrator, under concurrency (0060, slice 40c).
#
# admin_set_role() refuses an administrator's own role, so one at a time
# an administrator can never demote the last one: the caller is always
# left. Two at once can: A demotes B while B demotes A, each sees two
# administrators, both succeed, and nobody is left. The function takes a
# lock and checks again under it.
#
# N administrators each try to demote every other one, all at the same
# moment (N*(N-1) sessions). Whatever order the database serialises them
# in, exactly one administrator may be left: a pair still standing at the
# end would mean the later of their two attempts on each other was
# refused while both were administrators, which no guard allows.
# Without the lock this leaves zero.
# =====================================================================
set -uo pipefail
: "${PGDATABASE:=ngueza}"
N=${ADMINS:-6}

case "$PGDATABASE" in
  *test*|ngueza) ;;
  *) echo "refusing to run against '$PGDATABASE' — use a disposable database"; exit 2 ;;
esac

id() { printf '91845000-0000-0000-0000-%012d' "$1"; }

# Fixtures. Every other active administrator in this database is
# suspended for the run (and restored after), so these N are the only
# active ones.
START=$(psql -tAc "select clock_timestamp()")
PARKED=$(psql -tAc "select coalesce(string_agg(quote_literal(id::text), ','), '') from profiles
                     where role = 'admin' and status = 'active' and id::text not like '91845000-%'")
psql -v ON_ERROR_STOP=1 -q >/dev/null <<SQL || { echo "FAIL: fixture setup did not apply"; exit 1; }
delete from profiles   where id::text like '91845000-%';
delete from auth.users where id::text like '91845000-%';
$( [ -n "$PARKED" ] && echo "update profiles set status = 'suspended' where id in ($PARKED);" )
$(for i in $(seq 0 $((N - 1))); do echo "select tests_user('$(id "$i")', 'race-admin-$i@g40c.ao', 'admin');"; done)
SQL

restore() {
  [ -n "$PARKED" ] && psql -q -c "update profiles set status = 'active' where id in ($PARKED)" >/dev/null 2>&1
}
trap restore EXIT

echo "firing $((N * (N - 1))) simultaneous demotions among $N administrators..."
for a in $(seq 0 $((N - 1))); do
  for b in $(seq 0 $((N - 1))); do
    [ "$a" -eq "$b" ] && continue
    psql -q >/dev/null 2>&1 <<SQL &
begin;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '$(id "$a")', 'aal', 'aal2')::text, true);
select admin_set_role('$(id "$b")', 'client');
commit;
SQL
  done
done
wait

LEFT=$(psql -tAc "select count(*) from profiles where id::text like '91845000-%' and role = 'admin'")
AUDITED=$(psql -tAc "select count(*) from audit_log where target_id::text like '91845000-%'
                       and after ->> 'role' = 'client' and created_at >= '$START'")
echo "administrators left: $LEFT of $N (expected 1); demotions recorded: $AUDITED (expected $((N - 1)))"
RC=0
[ "$LEFT" -eq 1 ] || { echo "FAIL: $LEFT administrators left"; RC=1; }
[ "$AUDITED" -eq $((N - 1)) ] || { echo "FAIL: $AUDITED demotions recorded for $((N - 1)) made"; RC=1; }

# The two-session case on its own, ten times over: exactly one wins.
for round in $(seq 1 10); do
  # Back to two administrators, as the one left (profiles_guard_role
  # wants an administrator's claims; the superuser passes the 0060 guard).
  psql -q -v ON_ERROR_STOP=1 >/dev/null 2>&1 <<SQL
begin;
select set_config('request.jwt.claims', json_build_object('sub',
  (select id from profiles where id::text like '91845000-%' and role = 'admin' and status = 'active' limit 1))::text, true);
update profiles set role = 'admin' where id in ('$(id 0)', '$(id 1)') and role <> 'admin';
commit;
SQL
  if [ "$(psql -tAc "select count(*) from profiles where id in ('$(id 0)', '$(id 1)') and role = 'admin'")" != "2" ]; then
    echo "FAIL: could not reset the pair for round $round"; RC=1; break
  fi
  for pair in "0 1" "1 0"; do
    set -- $pair
    psql -q >/dev/null 2>&1 <<SQL &
begin;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '$(id "$1")', 'aal', 'aal2')::text, true);
select admin_set_role('$(id "$2")', 'client');
commit;
SQL
  done
  wait
  PAIR=$(psql -tAc "select count(*) from profiles where id in ('$(id 0)', '$(id 1)') and role = 'admin'")
  if [ "$PAIR" -ne 1 ]; then echo "FAIL: round $round left $PAIR of two administrators demoting each other"; RC=1; fi
done
[ $RC -eq 0 ] && echo "two administrators demoting each other at once: exactly one left, in each of 10 rounds"

exit $RC
