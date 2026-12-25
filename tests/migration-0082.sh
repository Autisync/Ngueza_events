#!/usr/bin/env bash
# =====================================================================
# Rehearsal of 0082 (drop reports_admin_write) on a database built as live
# is: Supabase's platform grants, every migration before 0082, a public
# supplier with photographs, open account reports, a visitor report
# resolved past retention and a visitor's pending report.
#
#   * every report path of the build deployed today (main since slice
#     58c) gives the same answer before and after 0082: the admin counts
#     and queue, decideReport (resolve_report: dismiss, keep, hide),
#     restoreContent, the hidden list, fileAccountReport, a reporter
#     reading their own reports, confirmVisitorReport and the daily
#     purgeReportData (both as service_role);
#   * the old direct UPDATE of a report as an administrator (the build
#     from before 58c, no longer deployed) works before 0082 and is
#     refused with 42501 after it; so is a direct DELETE;
#   * 0082 applies twice without error.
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
  [[ "$n" < "0082" ]] || continue
  psql -q -v ON_ERROR_STOP=1 -f "$f" >/dev/null 2>&1 || { echo "FAIL: could not build to 0081 ($f)"; exit 1; }
done
psql -q -v ON_ERROR_STOP=1 -f "$ROOT/tests/bootstrap/00_auth_shim.sql" >/dev/null || exit 1

OWNER=91820000-0000-0000-0000-0000000000a1
CLIENT=91820000-0000-0000-0000-0000000000a2
OTHER=91820000-0000-0000-0000-0000000000a3
ADMIN=91820000-0000-0000-0000-0000000000a9
TOKEN_HASH=$(printf 'a%.0s' $(seq 1 64))

psql -q -v ON_ERROR_STOP=1 >/dev/null <<SQL || { echo "FAIL: fixtures"; exit 1; }
begin;
select tests_user('$OWNER', 'dona@m82.ao', 'provider');
select tests_user('$CLIENT', 'cliente@m82.ao', 'client');
select tests_user('$OTHER', 'outro@m82.ao', 'client');
select tests_user('$ADMIN', 'admin@m82.ao', 'admin');
do \$\$
declare
  v_pub uuid := tests_provider('$OWNER', 'venue', 'm82');
  v_m1 uuid;
begin
  insert into media (provider_id, kind, external_id) values (v_pub, 'image', v_pub::text || '/a') returning id into v_m1;
  insert into media (provider_id, kind, external_id) values (v_pub, 'image', v_pub::text || '/b');
  insert into reports (reporter_id, reporter_verified, target_type, target_id, reason, created_at) values
    ('$CLIENT', true, 'provider', v_pub, 'wrong_info', now() - interval '2 days'),
    ('$CLIENT', true, 'media', v_m1, 'offensive', now() - interval '1 day');
  insert into reports (reporter_email, reporter_verified, target_type, target_id, reason, status, resolved_at, created_at)
  values ('antiga@m82.ao', true, 'provider', v_pub, 'other', 'dismissed', now() - interval '91 days', now() - interval '100 days');
  insert into report_confirmations (token_hash, email, target_type, target_id, reason, expires_at)
  values ('$TOKEN_HASH', 'visitante@m82.ao', 'provider', v_pub, 'offensive', now() + interval '24 hours');
end \$\$;
commit;
SQL

VENUE=$(psql -tA -c "select id from providers where slug = 't-m82-venue'")
R_PROVIDER=$(psql -tA -c "select id from reports where target_type = 'provider' and reporter_id = '$CLIENT'")
R_MEDIA=$(psql -tA -c "select id from reports where target_type = 'media'")
MEDIA=$(psql -tA -c "select target_id from reports where id = '$R_MEDIA'")

as_role() {
  psql -tA -v ON_ERROR_STOP=1 2>&1 <<SQL | grep -vE '^(BEGIN|ROLLBACK|SET|INSERT 0 [0-9]+|UPDATE [0-9]+|DELETE [0-9]+)?$' | sed 's/^psql:<stdin>:[0-9]*: //' | tr '\n' ' ' | sed 's/ $//'
begin;
set local role $1;
select set_config('request.jwt.claims', case when '$2' = '' then '' else json_build_object('sub', '$2')::text end, true) \g /dev/null
$3;
rollback;
SQL
}

RC=0
check() { if [ "$2" = "$3" ]; then echo "PASS: $1"; else echo "FAIL: $1"; echo "   got:      $2"; echo "   expected: $3"; RC=1; fi; }

# main's lib/admin.ts reportQueue(), verbatim, first page.
MAIN_QUEUE="select r.id, r.target_type, r.target_id, r.reason, r.detail, r.status, r.created_at,
              to_char(r.created_at at time zone 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') as cursor_at,
              pr.email as account_email, r.reporter_email, r.reporter_verified,
              coalesce(p.id, rp.id, mp.id, bp.id)         as provider_id,
              coalesce(p.name, rp.name, mp.name, bp.name) as provider_name,
              coalesce(p.slug, rp.slug, mp.slug, bp.slug) as provider_slug,
              rv.comment as review_comment,
              exists (select 1 from content_hides h
                       where h.target_type = r.target_type and h.target_id = r.target_id
                         and h.restored_at is null) as already_hidden
         from reports r
         left join profiles pr  on pr.id = r.reporter_id
         left join providers p  on r.target_type = 'provider' and p.id = r.target_id
         left join reviews rv   on r.target_type = 'review' and rv.id = r.target_id
         left join providers rp on rp.id = rv.provider_id
         left join media m      on r.target_type = 'media' and m.id = r.target_id
         left join providers mp on mp.id = m.provider_id
         left join bookings b   on r.target_type = 'booking' and b.id = r.target_id
         left join providers bp on bp.id = b.provider_id
        where r.status in ('open','reviewing')
          and (null::timestamptz is null or (r.created_at, r.id) > (null::timestamptz, null::uuid))
        order by r.created_at, r.id
        limit 51"
# main's lib/moderation.ts hiddenContentPage(), the count of its first page.
MAIN_HIDDEN="select count(*) from content_hides h where h.restored_at is null"
# main's lib/admin.ts queueCounts(), the reports column.
MAIN_COUNT="select count(*) from reports where status in ('open','reviewing')"

declare -a NAMES ROLES USERS SQLS EXPECT
add() { NAMES+=("$1"); ROLES+=("$2"); USERS+=("$3"); SQLS+=("$4"); EXPECT+=("$5"); }
add "an administrator counts the open reports (main's queueCounts)" authenticated "$ADMIN" "$MAIN_COUNT" "2"
add "an administrator reads the open queue (main's reportQueue)" authenticated "$ADMIN" \
  "select string_agg(target_type || '/' || provider_slug || '/' || account_email || '/' || already_hidden, ' ' order by created_at) from ($MAIN_QUEUE) q" \
  "provider/t-m82-venue/cliente@m82.ao/false media/t-m82-venue/cliente@m82.ao/false"
add "an administrator dismisses (main's decideReport)" authenticated "$ADMIN" \
  "select resolve_report('$R_PROVIDER', 'dismissed', null, 'g82m'); select status || '/' || resolution_note from reports where id = '$R_PROVIDER'" \
  "dismissed dismissed/g82m"
add "an administrator upholds and keeps (main's decideReport)" authenticated "$ADMIN" \
  "select resolve_report('$R_PROVIDER', 'upheld', false, null)" "kept"
add "an administrator upholds and hides a photograph, then restores it (decideReport, restoreContent)" authenticated "$ADMIN" \
  "select resolve_report('$R_MEDIA', 'upheld', true, null); $MAIN_HIDDEN;
   select restore_content((select id from content_hides where target_id = '$MEDIA'), null); $MAIN_HIDDEN" \
  "hidden 1 restored 0"
add "a decided report answers already_decided (main's decideReport)" authenticated "$ADMIN" \
  "select resolve_report('$R_PROVIDER', 'dismissed', null, null); select resolve_report('$R_PROVIDER', 'upheld', false, null)" \
  "dismissed already_decided"
add "a client files a report (main's fileAccountReport)" authenticated "$OTHER" \
  "select file_report('provider', '$VENUE', 'offensive', null)" "filed"
add "a client reads their own reports, no one else's" authenticated "$CLIENT" \
  "select count(*) || '/' || count(*) filter (where reporter_id = '$CLIENT') from reports" "2/2"
add "the supplier reported reads none" authenticated "$OWNER" "select count(*) from reports" "0"
add "a visitor reads none" anon "" "select count(*) from reports" "0"
add "a visitor confirms by email (main's confirmVisitorReport, service_role)" service_role "" \
  "select confirm_report('$TOKEN_HASH')" "confirmed"
add "the daily purge clears an old visitor email (main's purgeReportData, service_role)" service_role "" \
  "select pending_deleted || '/' || emails_cleared from purge_report_data(90)" "0/1"

run_paths() {
  for i in "${!NAMES[@]}"; do
    check "$1: ${NAMES[$i]}" "$(as_role "${ROLES[$i]}" "${USERS[$i]}" "${SQLS[$i]}")" "${EXPECT[$i]}"
  done
}

# The build from before slice 58c decided a report with a direct UPDATE.
OLD_UPDATE="update reports set status = 'upheld', resolution_note = 'g82m', resolved_by = '$ADMIN', resolved_at = now()
             where id = '$R_PROVIDER' and status in ('open', 'reviewing') returning status"
OLD_DELETE="delete from reports where id = '$R_PROVIDER' returning id"

# ---- before 0082 ------------------------------------------------------------------
run_paths "before 0082"
check "before 0082: the old direct UPDATE still decides a report (the wider door)" \
  "$(as_role authenticated "$ADMIN" "$OLD_UPDATE")" "upheld"

# ---- 0082 -------------------------------------------------------------------------
OUT="$(psql -q -v ON_ERROR_STOP=1 --single-transaction -f "$ROOT/supabase/migrations/0082_drop_reports_admin_write.sql" 2>&1)" \
  || { echo "FAIL: 0082 did not apply"; echo "   got: $OUT"; exit 1; }
echo "PASS: 0082 applies over open, resolved and pending reports"
# What 0082 decides, as a snapshot: the policies on reports and every grant on it.
SNAPSHOT="select coalesce((select string_agg(policyname || ':' || cmd || ':' || array_to_string(roles, '+'), ',' order by policyname)
                             from pg_policies where schemaname = 'public' and tablename = 'reports'), '-')
              || ' | ' || coalesce((select string_agg(a, ',' order by a) from unnest(relacl::text[]) a), '-')
         from pg_class where oid = 'public.reports'::regclass"
AFTER_FIRST="$(psql -tA -c "$SNAPSHOT")"
OUT="$(psql -q -v ON_ERROR_STOP=1 --single-transaction -f "$ROOT/supabase/migrations/0082_drop_reports_admin_write.sql" 2>&1)"
if [ $? -ne 0 ]; then
  echo "FAIL: 0082 did not apply a second time"; echo "   got: $OUT"; RC=1
else
  check "0082 applies a second time and changes nothing (policies and grants on reports)" \
    "$(psql -tA -c "$SNAPSHOT")" "$AFTER_FIRST"
fi

# Permissive only: the restrictive reports_active_account_* guards from 0081
# grant nothing and stay.
check "0082: reports keeps only its read policy" \
  "$(psql -tA -c "select string_agg(policyname || ':' || cmd, ',' order by policyname) from pg_policies where tablename = 'reports' and permissive = 'PERMISSIVE'")" \
  "reports_admin_read:SELECT"
check "0082: authenticated has no UPDATE or DELETE on reports; service_role keeps both" \
  "$(psql -tA -c "select has_table_privilege('authenticated', 'reports', 'update') || '/' || has_table_privilege('authenticated', 'reports', 'delete')
                         || '/' || has_table_privilege('service_role', 'reports', 'update') || '/' || has_table_privilege('service_role', 'reports', 'delete')")" \
  "false/false/true/true"

run_paths "after 0082"
check "after 0082: the old direct UPDATE is refused" \
  "$(as_role authenticated "$ADMIN" "$OLD_UPDATE")" "ERROR:  permission denied for table reports"
check "after 0082: a direct DELETE is refused" \
  "$(as_role authenticated "$ADMIN" "$OLD_DELETE")" "ERROR:  permission denied for table reports"
check "after 0082: the reports are as they were" \
  "$(psql -tA -c "select string_agg(target_type || '/' || status, ',' order by created_at) from reports")" \
  "provider/dismissed,provider/open,media/open"

[ "$RC" -eq 0 ] && echo "PASS: 0082 applies on live's shape, and every report path of the deployed build still works"
exit $RC
