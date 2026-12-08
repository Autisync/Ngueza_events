#!/usr/bin/env bash
# =====================================================================
# The last administrator, under concurrency (0060, slice 40c).
#
# admin_set_role() refuses an administrator's own role, so one at a time
# an administrator can never demote the last one: the caller is always
# left. Two at once could: A demotes B while B demotes A, each sees two
# administrators, both succeed, and nobody is left. The same goes for a
# suspension, which takes an administrator's powers too (0059).
#
# 1. N administrators each try to demote every other one, all at the
#    same moment (N*(N-1) sessions). Whatever order the database
#    serialises them in, exactly one administrator may be left.
# 2. Deterministic pairs. A's change is held open for two seconds; B's
#    starts while it is, and must be refused for the reason the 0060
#    safety argument gives: once A commits, B is no longer an
#    administrator (constraint admin_set_role_admin / admin_status_admin).
#    These fail when a step of that argument is removed: the row locks
#    in admin_set_role (case e), its re-check of the caller (a, b), the
#    advisory lock in profiles_guard_admin_role (d). Case 1 alone
#    catches only the row locks (in its ten rounds), not the re-checks
#    or the trigger's advisory lock.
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

# ---- 2. deterministic pairs ----------------------------------------------------
A=$(id 0); B=$(id 1)

# A and B the only active administrators among the fixtures; the rest
# clients. Triggers off for the reset (superuser), so it is not a change
# under test.
reset_pair() {
  psql -q -v ON_ERROR_STOP=1 >/dev/null <<SQL
begin;
set local session_replication_role = replica;
update profiles set role = case when id in ('$A', '$B') then 'admin' else 'client' end, status = 'active'
 where id::text like '91845000-%';
commit;
SQL
}

# Runs one statement as user $1 on an aal2 session ($1 = service_role
# runs it as the service role instead) and holds the transaction open
# for two seconds after it.
hold() {
  local who=$1 stmt=$2 setup
  if [ "$who" = service_role ]; then setup="set local role service_role;"
  else setup="set local role authenticated; select set_config('request.jwt.claims', json_build_object('sub', '$who', 'aal', 'aal2')::text, true);"
  fi
  psql -q -v ON_ERROR_STOP=1 >/dev/null 2>&1 <<SQL
begin;
$setup
$stmt;
select pg_sleep(2);
commit;
SQL
}

# Runs one statement as user $1 on an aal2 session and prints "ok", or
# the SQLSTATE and constraint it was refused with.
attempt() {
  psql -q 2>&1 <<SQL | sed -n 's/.*RESULT: //p'
begin;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '$1', 'aal', 'aal2')::text, true);
do \$\$
declare v_state text; v_constraint text;
begin
  $2;
  raise notice 'RESULT: ok';
exception when others then
  get stacked diagnostics v_state = returned_sqlstate, v_constraint = constraint_name;
  raise notice 'RESULT: % %', v_state, coalesce(nullif(v_constraint, ''), '-');
end \$\$;
commit;
SQL
}

state() {
  psql -tAc "select string_agg(role || '/' || status, ' ' order by id) from profiles where id in ('$A', '$B')"
}

# $1 name, $2 holder, $3 held statement, $4 statement B (as $B) attempts
# 0.7 s later, $5 expected result of it, $6 expected state "A B".
pair_case() {
  reset_pair
  hold "$2" "$3" &
  local holder=$!
  sleep 0.7
  local got; got=$(attempt "$B" "$4")
  wait "$holder"
  local now; now=$(state)
  if [ "$got" = "$5" ] && [ "$now" = "$6" ]; then
    echo "$1: refused as $5, left $now"
  else
    echo "FAIL: $1: B got '$got' (expected '$5'), state '$now' (expected '$6')"; RC=1
  fi
}

pair_case "(a) A demotes B, B demotes A" \
  "$A" "select admin_set_role('$B', 'client')" \
  "perform admin_set_role('$A', 'client')" "42501 admin_set_role_admin" "admin/active client/active"
pair_case "(b) A suspends B, B demotes A" \
  "$A" "update profiles set status = 'suspended' where id = '$B'" \
  "perform admin_set_role('$A', 'client')" "42501 admin_set_role_admin" "admin/active admin/suspended"
pair_case "(c) A demotes B, B suspends A" \
  "$A" "select admin_set_role('$B', 'client')" \
  "update profiles set status = 'suspended' where id = '$A'" "42501 -" "admin/active client/active"
pair_case "(d) A suspends B, B suspends A" \
  "$A" "update profiles set status = 'suspended' where id = '$B'" \
  "update profiles set status = 'suspended' where id = '$A'" "42501 admin_status_admin" "admin/active admin/suspended"
# (e) A server path suspends B while B demotes A: B waits on its own row,
# then finds it is no longer an administrator.
pair_case "(e) the service role suspends B, B demotes A" \
  service_role "update profiles set status = 'suspended' where id = '$B'" \
  "perform admin_set_role('$A', 'client')" "42501 admin_set_role_admin" "admin/active admin/suspended"

exit $RC
