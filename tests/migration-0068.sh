#!/usr/bin/env bash
# =====================================================================
# Rehearsal of 0068 (slice 54a) on a database built as live is: Supabase's
# platform grants, every migration before 0068, and parceiros in every
# state with and without their papers.
#
#   * before 0068: shows the rule it replaces. An administrator verifies a
#     parceiro with one accepted paper of the two a service owes.
#   * the read-only count in scripts/live-migration-status.sh names, before
#     0068, exactly the parceiros it will put under grace.
#   * 0068 applies; nobody loses «Verificado»: every parceiro verified or
#     suspended without all its papers is under grace, one with all of
#     them is complete, a pending one neither. updated_at is untouched and
#     applying writes no audit row.
#   * what the build deployed today does still works: the search and the
#     public page (explicit columns), the painel checklist (required_for),
#     an administrator accepting a paper. Its verify on a parceiro missing
#     a paper is refused with the same SQLSTATE (23514) it already turns
#     into a message, not a 500.
#   * the badge is shown to visitors for complete and grace parceiros, and
#     an administrator ending every grace (the owner's moment) takes it
#     from exactly those still missing a paper, leaving them listed.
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
  [[ "$n" < "0068" ]] || continue
  psql -q -v ON_ERROR_STOP=1 -f "$f" >/dev/null 2>&1 || { echo "FAIL: could not build to 0067 ($f)"; exit 1; }
done
psql -q -v ON_ERROR_STOP=1 -f "$ROOT/tests/bootstrap/00_auth_shim.sql" >/dev/null || exit 1

OWNER=91680000-0000-0000-0000-000000000001
ADMIN=91680000-0000-0000-0000-000000000009

# complete: a venue with all four papers. one_paper: a service with the
# identity card only. suspended: a venue with the identity card only.
# rejected_nif: a service whose NIF was rejected. waiting: a pending service
# with one accepted paper, which the deployed build would verify.
psql -q -v ON_ERROR_STOP=1 >/dev/null <<SQL || { echo "FAIL: fixtures"; exit 1; }
begin;
select tests_user('$OWNER', 'dona@g68m.ao', 'provider');
select tests_user('$ADMIN', 'admin@g68m.ao', 'admin');
select tests_provider('$OWNER', 'venue',   'g68a');
select tests_provider('$OWNER', 'service', 'g68b');
select tests_provider('$OWNER', 'venue',   'g68c');
select tests_provider('$OWNER', 'service', 'g68d');
select tests_provider('$OWNER', 'service', 'g68e', false);
select tests_provider('$OWNER', 'service', 'g68f', false);
-- Suspending is an administrator's decision (the guard), so one makes it.
select set_config('request.jwt.claims', json_build_object('sub', '$ADMIN')::text, true);
update providers set verification_status = 'suspended', is_published = false where slug = 't-g68c-venue';
select set_config('request.jwt.claims', '', true);
insert into provider_documents (provider_id, kind, external_id, status)
select p.id, k, p.id || '/' || k || '.pdf', 'accepted'
  from providers p cross join unnest(array['identity', 'nif', 'commercial_registration', 'space_rights']) k
 where p.slug = 't-g68a-venue';
insert into provider_documents (provider_id, kind, external_id, status)
select id, 'identity', id || '/bi.pdf', 'accepted' from providers
 where slug in ('t-g68b-service', 't-g68c-venue', 't-g68d-service', 't-g68e-service', 't-g68f-service');
insert into provider_documents (provider_id, kind, external_id, status)
select id, 'nif', id || '/nif.pdf', 'rejected' from providers where slug = 't-g68d-service';
commit;
SQL

id_of() { psql -tA -c "select id from providers where slug = '$1'"; }
COMPLETE=$(id_of t-g68a-venue); ONE=$(id_of t-g68b-service); SUSP=$(id_of t-g68c-venue)
REJ=$(id_of t-g68d-service); WAITING=$(id_of t-g68e-service); WAITING2=$(id_of t-g68f-service)

as_role() {
  psql -tA -v ON_ERROR_STOP=1 2>&1 <<SQL | grep -vE '^(BEGIN|ROLLBACK|COMMIT|SET|INSERT 0 [0-9]+|UPDATE [0-9]+)?$' | sed 's/^psql:<stdin>:[0-9]*: //' | tr '\n' ' ' | sed 's/ $//'
begin;
set local role $1;
select set_config('request.jwt.claims', case when '$2' = '' then '' else json_build_object('sub', '$2')::text end, true) \g /dev/null
$3;
${4:-rollback};
SQL
}

RC=0
check() { if [ "$2" = "$3" ]; then echo "PASS: $1"; else echo "FAIL: $1"; echo "   got:      $2"; echo "   expected: $3"; RC=1; fi; }

# main's verifyProvider() (lib/admin.ts), verbatim in shape.
VERIFY="update providers set verification_status = 'verified', verified_at = now(), verified_by = '$ADMIN',
               rejection_reason = null, is_published = true where id = '%s' returning verification_status"
# main's search candidate filter and public page columns, as a visitor.
MAIN_SEARCH="select string_agg(slug, ' ' order by slug) from providers p
              where p.verification_status = 'verified' and p.is_published and slug like 't-g68%'"
MAIN_PAGE="select p.slug, p.verified_at is not null from providers p where p.id = '$COMPLETE'"
# main's painel checklist inputs (lib/documents.ts): the kinds, with required_for.
MAIN_KINDS="select string_agg(slug || ':' || required_for, ' ' order by sort_order) from document_kinds where is_active"

# ---- before 0068 ---------------------------------------------------------------
check "before 0068: an administrator verifies a service with one of its two papers (the rule replaced)" \
  "$(as_role authenticated "$ADMIN" "$(printf "$VERIFY" "$WAITING")")" "verified"
SEARCH_BEFORE="$(as_role anon "" "$MAIN_SEARCH")"
PAGE_BEFORE="$(as_role anon "" "$MAIN_PAGE")"
KINDS_BEFORE="$(as_role anon "" "$MAIN_KINDS")"

# The status script's count, read-only, on this database.
STATUS_OUT="$(MIGRATION_DATABASE_URL="postgresql:///$PGDATABASE" "$ROOT/scripts/live-migration-status.sh" 2>&1)"
case "$STATUS_OUT" in
  *"0068: 3 de 4 parceiro(s) verificado(s) ou suspenso(s)"*) echo "PASS: before 0068: the status script counts the 3 of 4 parceiros 0068 will put under grace" ;;
  *) echo "FAIL: before 0068: the status script count"; echo "$STATUS_OUT" | grep -A2 '^0068' | sed 's/^/   /'; RC=1 ;;
esac
AUDIT_BEFORE=$(psql -tA -c "select count(*) from audit_log")
UPDATED_BEFORE=$(psql -tA -c "select string_agg(slug || '@' || updated_at, ' ' order by slug) from providers where slug like 't-g68%'")

# ---- 0068 ------------------------------------------------------------------------
OUT="$(psql -q -v ON_ERROR_STOP=1 --single-transaction -f "$ROOT/supabase/migrations/0068_document_requirements.sql" 2>&1)" \
  || { echo "FAIL: 0068 did not apply"; echo "   got: $OUT"; exit 1; }
echo "PASS: 0068 applies over parceiros in every state"

check "0068: who is complete, who is under grace (slug:complete:grace)" \
  "$(psql -tA -c "select string_agg(slug || ':' || documents_complete || ':' || documents_grace, ' ' order by slug)
                    from providers where slug like 't-g68%'")" \
  "t-g68a-venue:true:false t-g68b-service:false:true t-g68c-venue:false:true t-g68d-service:false:true t-g68e-service:false:false t-g68f-service:false:false"
check "0068: nobody verified loses «Verificado»" \
  "$(psql -tA -c "select count(*) from providers where verification_status = 'verified' and not verified_badge")" "0"
check "0068: updated_at is untouched" \
  "$(psql -tA -c "select string_agg(slug || '@' || updated_at, ' ' order by slug) from providers where slug like 't-g68%'")" "$UPDATED_BEFORE"
check "0068: applying writes no audit row" "$(psql -tA -c "select count(*) from audit_log")" "$AUDIT_BEFORE"
check "0068: the requirements are the checklist it replaces" \
  "$(psql -tA -c "select string_agg(kind || ':' || coalesce(supplier_type, '*'), ' ' order by kind) from document_requirements")" \
  "commercial_registration:venue identity:* nif:* space_rights:venue"

# ---- the build deployed today, after 0068 ----------------------------------------
check "after 0068: main's search finds the same parceiros" "$(as_role anon "" "$MAIN_SEARCH")" "$SEARCH_BEFORE"
check "after 0068: main's public page reads the same" "$(as_role anon "" "$MAIN_PAGE")" "$PAGE_BEFORE"
check "after 0068: main's painel checklist reads the same kinds" "$(as_role anon "" "$MAIN_KINDS")" "$KINDS_BEFORE"
check "after 0068: main's document decision still works" \
  "$(as_role authenticated "$ADMIN" "update provider_documents set status = 'accepted', review_note = null, reviewed_by = '$ADMIN',
                                           reviewed_at = now() where provider_id = '$REJ' and kind = 'nif' returning status")" "accepted"
case "$(as_role authenticated "$ADMIN" "$(printf "$VERIFY" "$WAITING2")")" in
  *"required documents are not accepted: nif"*) ;;
  *) echo "FAIL: after 0068: verifying with one of two papers is not refused"; RC=1 ;;
esac
# VERBOSITY verbose puts the SQLSTATE in the message: "ERROR:  23514: ...".
VERIFY_STATE="$(printf '\\set VERBOSITY verbose\nbegin;\nset local role authenticated;\nselect set_config(%s, %s, true);\n%s;\nrollback;\n' \
  "'request.jwt.claims'" "'{\"sub\": \"$ADMIN\"}'" "$(printf "$VERIFY" "$WAITING2")" | psql -tA 2>&1 | grep -oE 'ERROR: +[0-9A-Z]{5}' | grep -oE '[0-9A-Z]{5}$')"
check "after 0068: main's verify on a parceiro missing a paper fails with 23514, which main turns into a message" \
  "$VERIFY_STATE" "23514"

# ---- the badge, and the owner's moment ---------------------------------------------
check "after 0068: visitors see the badge on the complete and the grace parceiros" \
  "$(as_role anon "" "select string_agg(slug || ':' || verified_badge, ' ' order by slug) from providers where slug like 't-g68%'")" \
  "t-g68a-venue:true t-g68b-service:true t-g68d-service:true"
# Accepting the rejected service's NIF (kept this time) completes it and ends its grace.
as_role authenticated "$ADMIN" "update provider_documents set status = 'accepted' where provider_id = '$REJ' and kind = 'nif'" commit >/dev/null
check "after 0068: accepting the missing paper completes a parceiro and ends its grace" \
  "$(psql -tA -c "select documents_complete || ':' || documents_grace from providers where id = '$REJ'")" "true:false"
check "the owner's moment: an administrator applies the rule to every parceiro under grace" \
  "$(as_role authenticated "$ADMIN" "with u as (update providers p set documents_grace = false where (select f.documents_grace from provider_document_flags(p.id) f) returning 1) select count(*) from u" commit)" "2"
check "after the rule: only the parceiro still missing a paper loses the badge, and stays listed" \
  "$(as_role anon "" "select string_agg(slug || ':' || verified_badge, ' ' order by slug) from providers where slug like 't-g68%'")" \
  "t-g68a-venue:true t-g68b-service:false t-g68d-service:true"

[ "$RC" -eq 0 ] && echo "PASS: 0068 takes no badge on apply, keeps the deployed build working, and leaves the moment to an administrator"
exit $RC
