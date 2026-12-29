#!/usr/bin/env bash
# =====================================================================
# Run every database assertion against a disposable, SEEDLESS database.
#
# Seedless on purpose: assertions like "an anonymous visitor sees exactly
# one provider" must describe the policy, not the demo content. Tests
# that depend on seed data drift the moment someone adds a supplier.
# =====================================================================
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"

export PGDATABASE="${TEST_DATABASE:-ngueza_test}"

case "$PGDATABASE" in
  *prod*|*production*) echo "refusing to test against '$PGDATABASE'"; exit 2 ;;
esac

echo "→ building $PGDATABASE (migrations only, no seed)"
WITH_REFERENCE=0 WITH_DEMO=0 "$ROOT/scripts/db-reset.sh" >/dev/null

fail=0
for f in "$ROOT"/tests/sql/*.sql; do
  echo "── $(basename "$f")"
  if out=$(psql -v ON_ERROR_STOP=1 -f "$f" 2>&1); then
    echo "$out" | grep 'NOTICE' | sed 's/.*NOTICE:  /   /'
  else
    fail=1
    echo "$out" | grep -E 'ERROR|FAIL' | sed 's/^/   /'
  fi
done

echo "── concurrency"
if "$ROOT/tests/concurrency.sh" 2>/dev/null | sed 's/^/   /'; then :; else fail=1; fi

echo "── the planner rename, on a database with data (0054, 0055)"
"$ROOT/tests/migration-0054.sh" 2>/dev/null | grep -v NOTICE | sed 's/^/   /'
[ "${PIPESTATUS[0]}" -eq 0 ] || fail=1

echo "── project templates, on a database with projects (0056)"
"$ROOT/tests/migration-0056.sh" 2>/dev/null | grep -v NOTICE | sed 's/^/   /'
[ "${PIPESTATUS[0]}" -eq 0 ] || fail=1

echo "── a supplier's private fields, expand then contract (0057, 0058)"
"$ROOT/tests/migration-0058.sh" 2>/dev/null | grep -v NOTICE | sed 's/^/   /'
[ "${PIPESTATUS[0]}" -eq 0 ] || fail=1

echo "── sessions, on a database where people are signed in (0059)"
"$ROOT/tests/migration-0059.sh" 2>/dev/null | grep -v NOTICE | sed 's/^/   /'
[ "${PIPESTATUS[0]}" -eq 0 ] || fail=1

echo "── the last administrator, under concurrency (0060)"
"$ROOT/tests/concurrency-admins.sh" 2>/dev/null | sed 's/^/   /'
[ "${PIPESTATUS[0]}" -eq 0 ] || fail=1

echo "── table grants, on a database with the platform's defaults (0062)"
"$ROOT/tests/migration-0062.sh" 2>/dev/null | grep -v NOTICE | sed 's/^/   /'
[ "${PIPESTATUS[0]}" -eq 0 ] || fail=1

echo "── reports, on a database with reports from before (0063)"
"$ROOT/tests/migration-0063.sh" 2>/dev/null | grep -v NOTICE | sed 's/^/   /'
[ "${PIPESTATUS[0]}" -eq 0 ] || fail=1

echo "── report mail per IP, on a database with a pending report (0064)"
"$ROOT/tests/migration-0064.sh" 2>/dev/null | grep -v NOTICE | sed 's/^/   /'
[ "${PIPESTATUS[0]}" -eq 0 ] || fail=1

echo "── reports at once: two spellings of one mailbox (0063), one IP's mail (0064)"
"$ROOT/tests/concurrency-reports.sh" 2>/dev/null | sed 's/^/   /'
[ "${PIPESTATUS[0]}" -eq 0 ] || fail=1

echo "── sign-up acceptance, on a database with accounts from before (0065)"
"$ROOT/tests/migration-0065.sh" 2>/dev/null | grep -v NOTICE | sed 's/^/   /'
[ "${PIPESTATUS[0]}" -eq 0 ] || fail=1

echo "── hiding reported content, on a database with reports from before (0066)"
"$ROOT/tests/migration-0066.sh" 2>/dev/null | grep -v NOTICE | sed 's/^/   /'
[ "${PIPESTATUS[0]}" -eq 0 ] || fail=1

echo "── hiding reported content, two administrators at once (0066)"
"$ROOT/tests/concurrency-moderation.sh" 2>/dev/null | sed 's/^/   /'
[ "${PIPESTATUS[0]}" -eq 0 ] || fail=1

echo "── operational notices and jobs, on a database with disputes and suspensions (0067)"
"$ROOT/tests/migration-0067.sh" 2>/dev/null | grep -v NOTICE | sed 's/^/   /'
[ "${PIPESTATUS[0]}" -eq 0 ] || fail=1

echo "── disputes and suspensions at once (0067)"
"$ROOT/tests/concurrency-ops.sh" 2>/dev/null | sed 's/^/   /'
[ "${PIPESTATUS[0]}" -eq 0 ] || fail=1

echo "── document requirements, on a database with verified parceiros (0068)"
"$ROOT/tests/migration-0068.sh" 2>/dev/null | grep -v NOTICE | sed 's/^/   /'
[ "${PIPESTATUS[0]}" -eq 0 ] || fail=1

echo "── document requirements under concurrency (0068)"
"$ROOT/tests/concurrency-documents.sh" 2>/dev/null | sed 's/^/   /'
[ "${PIPESTATUS[0]}" -eq 0 ] || fail=1

echo "── a parceiro's cancellations, on a database with cancellations from before (0069)"
"$ROOT/tests/migration-0069.sh" 2>/dev/null | grep -v NOTICE | sed 's/^/   /'
[ "${PIPESTATUS[0]}" -eq 0 ] || fail=1

echo "── two cancellations by one parceiro at once (0069)"
"$ROOT/tests/concurrency-cancellations.sh" 2>/dev/null | sed 's/^/   /'
[ "${PIPESTATUS[0]}" -eq 0 ] || fail=1

echo "── subscriptions and the launch free period, on a database with businesses (0070)"
"$ROOT/tests/migration-0070.sh" 2>/dev/null | grep -v NOTICE | sed 's/^/   /'
[ "${PIPESTATUS[0]}" -eq 0 ] || fail=1

echo "── projecto due dates, on a database with projectos (0071)"
"$ROOT/tests/migration-0071.sh" 2>/dev/null | grep -v NOTICE | sed 's/^/   /'
[ "${PIPESTATUS[0]}" -eq 0 ] || fail=1

echo "── a photograph's colour, on a database with photographs (0076)"
"$ROOT/tests/migration-0076.sh" 2>/dev/null | grep -v NOTICE | sed 's/^/   /'
[ "${PIPESTATUS[0]}" -eq 0 ] || fail=1

echo "── opening hours, time off and appointment terms, on a database with services and bookings (0077)"
"$ROOT/tests/migration-0077.sh" 2>/dev/null | grep -v NOTICE | sed 's/^/   /'
[ "${PIPESTATUS[0]}" -eq 0 ] || fail=1

echo "── opening hours and time off saved at once (0077)"
"$ROOT/tests/concurrency-schedules.sh" 2>/dev/null | sed 's/^/   /'
[ "${PIPESTATUS[0]}" -eq 0 ] || fail=1

echo "── clients book a time, on a database with the 59a build's bookings (0078)"
"$ROOT/tests/migration-0078.sh" 2>/dev/null | grep -v NOTICE | sed 's/^/   /'
[ "${PIPESTATUS[0]}" -eq 0 ] || fail=1

echo "── appointments held at once: one slot, buffers, the last unit (0078)"
"$ROOT/tests/concurrency-appointments.sh" 2>/dev/null | grep -v NOTICE | sed 's/^/   /'
[ "${PIPESTATUS[0]}" -eq 0 ] || fail=1

echo "── home services, on a database with the 59b build's bookings (0079)"
"$ROOT/tests/migration-0079.sh" 2>/dev/null | grep -v NOTICE | sed 's/^/   /'
[ "${PIPESTATUS[0]}" -eq 0 ] || fail=1

echo "── home services at once: the address at commit, a hold, the purge (0079)"
"$ROOT/tests/concurrency-addresses.sh" 2>/dev/null | grep -v NOTICE | sed 's/^/   /'
[ "${PIPESTATUS[0]}" -eq 0 ] || fail=1

echo "── offering defaults per category, on a database with the reference catalogue; the seed opens nothing (0080)"
"$ROOT/tests/migration-0080.sh" 2>/dev/null | grep -v NOTICE | sed 's/^/   /'
[ "${PIPESTATUS[0]}" -eq 0 ] || fail=1

echo "── the security pass, on a database with rows its rules now forbid (0081)"
"$ROOT/tests/migration-0081.sh" 2>/dev/null | grep -v NOTICE | sed 's/^/   /'
[ "${PIPESTATUS[0]}" -eq 0 ] || fail=1

echo "── reports decided only through resolve_report(), on a database with reports (0082)"
"$ROOT/tests/migration-0082.sh" 2>/dev/null | grep -v NOTICE | sed 's/^/   /'
[ "${PIPESTATUS[0]}" -eq 0 ] || fail=1

echo "── live order and file order end in the same schema (LATE in live-migration-status.sh)"
"$ROOT/tests/migration-live-order.sh" 2>/dev/null | sed 's/^/   /'
[ "${PIPESTATUS[0]}" -eq 0 ] || fail=1

echo "── concurrency, per offering (slice 56)"
"$ROOT/tests/concurrency-fulfilment.sh" 2>/dev/null | sed 's/^/   /'
[ "${PIPESTATUS[0]}" -eq 0 ] || fail=1

echo
if [ $fail -eq 0 ]; then echo "✓ all database assertions passed"; else echo "✗ database assertions failed"; fi
exit $fail
