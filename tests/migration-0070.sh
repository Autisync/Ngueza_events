#!/usr/bin/env bash
# =====================================================================
# Rehearsal of 0070 (slice 72) on a database built as live is: Supabase's
# platform grants, every migration before 0070, and the data 0070 meets:
#
#   * businesses registered before 0070, published and not: after 0070
#     each reads 'free_period' with no last day (launch day is unset), and
#     a visitor sees exactly the listings it saw before;
#   * the settings row 0067 made: 0070 adds launch day unset, keeps the
#     dispute deadline, and main's (slice 35b) change of that deadline
#     still works and is still audited, with launch day untouched;
#   * a value a neighbouring migration added to the audit trail's targets
#     survives 0070's widening of the same CHECK;
#   * 0070 creates no plan, no subscription and no email;
#   * from 0070 a parceiro cannot move its business's registration
#     (providers.created_at, where its free months count from), and the
#     deployed build's other edits of a business still work;
#   * an account that already owns two businesses, registered months
#     apart, gets one free period for both once launch day is set (owner
#     decision of 24 December 2026: per account, from the first business).
#   * the read-only status script names 0070 EM FALTA before it and
#     aplicada after it, and EM FALTA again on a database holding the
#     earlier, per-business draft of 0070 (no parceiro_joined_at()).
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
  [[ "$n" < "0070" ]] || continue
  psql -q -v ON_ERROR_STOP=1 -f "$f" >/dev/null 2>&1 || { echo "FAIL: could not build to 0069 ($f)"; exit 1; }
done
psql -q -v ON_ERROR_STOP=1 -f "$ROOT/tests/bootstrap/00_auth_shim.sql" >/dev/null || exit 1

OWNER=91700000-0000-0000-0000-0000000000a1
OTHER=91700000-0000-0000-0000-0000000000a2
ADMIN=91700000-0000-0000-0000-0000000000a9

psql -q -v ON_ERROR_STOP=1 >/dev/null <<SQL || { echo "FAIL: fixtures"; exit 1; }
begin;
select tests_user('$OWNER', 'dona@g70m.ao', 'provider');
select tests_user('$OTHER', 'outra@g70m.ao', 'provider');
select tests_user('$ADMIN', 'admin@g70m.ao', 'admin');
select tests_provider('$OWNER', 'venue', 'g70m');
select tests_provider('$OTHER', 'service', 'g70n');
update providers set is_published = false where owner_id = '$OTHER';
-- The owner's second business, opened after launch day will be (the
-- first is dated before it): one free period for both.
select tests_provider('$OWNER', 'service', 'g70o');
update providers set created_at = timestamptz '2026-10-01 10:00+01' where slug = 't-g70m-venue';
update providers set created_at = timestamptz '2027-03-01 10:00+01' where slug = 't-g70o-service';
-- A neighbouring migration (0068, 0069) widening the same CHECK first.
alter table audit_log drop constraint audit_log_target_type_check;
alter table audit_log add constraint audit_log_target_type_check
  check (target_type in ($(psql -tA -c "select string_agg(quote_literal(m[1]), ', ')
                                         from pg_constraint c, regexp_matches(pg_get_constraintdef(c.oid), '''([a-z_]+)''', 'g') m
                                        where c.conname = 'audit_log_target_type_check'"), 'zz_neighbour'));
commit;
SQL

as_role() {
  psql -tA -v ON_ERROR_STOP=1 2>&1 <<SQL | grep -vE '^(BEGIN|COMMIT|ROLLBACK|SET|INSERT 0 [0-9]+|UPDATE [0-9]+)?$' | sed 's/^psql:<stdin>:[0-9]*: //' | tr '\n' ' ' | sed 's/ $//'
begin;
set local role $1;
select set_config('request.jwt.claims', case when '$2' = '' then '' else json_build_object('sub', '$2')::text end, true) \g /dev/null
$3;
$4;
SQL
}

RC=0
check() { if [ "$2" = "$3" ]; then echo "PASS: $1"; else echo "FAIL: $1"; echo "   got:      $2"; echo "   expected: $3"; RC=1; fi; }

SEEN_BEFORE="$(as_role anon "" "select string_agg(slug, ',' order by slug) from providers where slug like 't-g70%'" "rollback")"
MINE=$(psql -tA -c "select id from providers where slug = 't-g70m-venue'")
SECOND=$(psql -tA -c "select id from providers where slug = 't-g70o-service'")
OUTBOX_BEFORE=$(psql -tA -c "select count(*) from notification_outbox")
HOURS_BEFORE=$(psql -tA -c "select dispute_response_hours from platform_settings")

# The status line for 0070, as whoever applies it reads it (read-only).
status_0070() {
  MIGRATION_DATABASE_URL="dbname=$PGDATABASE" "$ROOT/scripts/live-migration-status.sh" 2>/dev/null | grep '^0070 '
}
check "before 0070: the status script names it EM FALTA" "$(status_0070)" "0070  EM FALTA"

OUT="$(psql -q -v ON_ERROR_STOP=1 --single-transaction -f "$ROOT/supabase/migrations/0070_subscription_free_period.sql" 2>&1)" \
  || { echo "FAIL: 0070 did not apply"; echo "   got: $OUT"; exit 1; }

check "0070: the status script names it aplicada" "$(status_0070)" "0070  aplicada"
psql -q -c "alter function parceiro_joined_at(uuid) rename to parceiro_joined_at_draft" || exit 1
check "0070: a database holding the per-business draft (no parceiro_joined_at) reads EM FALTA" "$(status_0070)" "0070  EM FALTA"
psql -q -c "alter function parceiro_joined_at_draft(uuid) rename to parceiro_joined_at" || exit 1

check "0070: launch day is unset, the dispute deadline kept" \
  "$(psql -tA -c "select coalesce(launch_on::text, 'null') || '/' || dispute_response_hours from platform_settings")" "null/$HOURS_BEFORE"
check "0070: every business from before reads free_period, with no last day" \
  "$(psql -tA -c "select string_agg(subscription_status(f.free_until, null, now()) || ':' || coalesce(f.free_last_day::text, 'null'), ',')
                    from providers p cross join platform_settings ps
                    cross join lateral subscription_free_period(parceiro_joined_at(p.owner_id), ps.launch_on) f
                   where p.slug like 't-g70%'")" "free_period:null,free_period:null,free_period:null"
check "0070: the parceiro reads the same through subscription_state()" \
  "$(as_role authenticated "$OWNER" "select status || '/' || coalesce(launch_on::text, 'null') from subscription_state('$MINE')" "rollback")" \
  "free_period/null"
check "0070: a visitor sees exactly the listings it saw before" \
  "$(as_role anon "" "select string_agg(slug, ',' order by slug) from providers where slug like 't-g70%'" "rollback")" "$SEEN_BEFORE"
check "0070: creates no plan, no subscription and no email" \
  "$(psql -tA -c "select (select count(*) from subscription_plans) || '/' || (select count(*) from provider_subscriptions)
                         || '/' || ((select count(*) from notification_outbox) - $OUTBOX_BEFORE)")" "0/0/0"
check "0070: a neighbouring migration's audit target survives, beside 0070's" \
  "$(psql -tA -c "select (pg_get_constraintdef(oid) like '%zz_neighbour%' and pg_get_constraintdef(oid) like '%subscription_plan%')::text
                    from pg_constraint where conname = 'audit_log_target_type_check'")" "true"

# ---- what the deployed build (slice 35b) does, after 0070 ----------------------
check "after 0070: slice 35b's change of the dispute deadline still works, audited, launch day untouched" \
  "$(as_role authenticated "$ADMIN" "update platform_settings set dispute_response_hours = 72" "commit")
$(psql -tA -c "select dispute_response_hours || '/' || coalesce(launch_on::text, 'null')
                      || '/' || (select count(*) from audit_log where target_type = 'setting' and after ? 'dispute_response_hours')
                 from platform_settings")" "
72/null/1"
check "after 0070: an administrator sets launch day once, without a reason" \
  "$(as_role authenticated "$ADMIN" "update platform_settings set launch_on = date '2027-01-15'" "commit")
$(psql -tA -c "select launch_on from platform_settings")" "
2027-01-15"
check "after 0070: both businesses of one account share the free period of its first (per account)" \
  "$(as_role authenticated "$OWNER" "select string_agg(s.free_last_day::text || '/' || s.parceiro_since, ',')
                                       from unnest(array['$MINE', '$SECOND']::uuid[]) b, subscription_state(b) s" "rollback")" \
  "2027-04-15/2026-10-01,2027-04-15/2026-10-01"
check "after 0070: and the deadline changes again without touching it" \
  "$(as_role authenticated "$ADMIN" "update platform_settings set dispute_response_hours = 48" "commit")
$(psql -tA -c "select dispute_response_hours || '/' || launch_on from platform_settings")" "
48/2027-01-15"

check "after 0070: a parceiro cannot move its registration (where its free months count from)" \
  "$(as_role authenticated "$OWNER" "update providers set created_at = '2099-01-01' where id = '$MINE'" "rollback" | sed 's/ CONTEXT: .*//')" \
  "ERROR:  a business's registration date is not changed through the API"
check "after 0070: the deployed build's other edits of a business still work" \
  "$(as_role authenticated "$OWNER" "update providers set description = 'Mesmo registo.' where id = '$MINE' returning (created_at < now())::text" "rollback")" \
  "true"

[ "$RC" -eq 0 ] && echo "PASS: 0070 records and computes, hides nothing, sends nothing, and the deployed build's settings path still works"
exit $RC
