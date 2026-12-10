#!/usr/bin/env bash
# =====================================================================
# Rehearsal of 0062 (slice 55c) on a database that carries the grants
# live has, in the order live will meet it.
#
# This builds a disposable database with Supabase's platform default
# privileges (tests/bootstrap/00_platform_grants.sql) and every migration
# before 0062, writes a supplier, a client and an administrator, and:
#   * before 0062: shows the bad grants are there, as on live: a signed-in
#     user can TRUNCATE a table (which skips RLS), a visitor holds UPDATE
#     and DELETE, can setval a sequence and can forge a consent record, and
#     a signed-in user holds writes on views that run as their owner;
#   * applies 0062, then shows each of those is refused, that a table
#     created afterwards is born without them, and that service_role still
#     has everything;
#   * runs what visitors and users do, before and after, and expects the
#     same answers: visitor reads and the three visitor inserts, a client's
#     profile edit and quote request, a supplier's edit and document
#     delete and cancellation-policy upsert (ON CONFLICT DO UPDATE), an
#     administrator's taxonomy lock (LOCK ... IN SHARE MODE), and what
#     0059-0061 added: a session's check and its activity row, a person's
#     own sessions, the administrators' account list and role change, a
#     legal draft saved twice (ON CONFLICT DO UPDATE) and published, and a
#     visitor reading the legal texts in force.
#
# The whole application suite is the other half: CI runs it against a
# database built the same way (scripts/db-reset.sh), 0062 included.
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
  [[ "$n" < "0062" ]] || continue
  psql -q -v ON_ERROR_STOP=1 -f "$f" >/dev/null 2>&1 || { echo "FAIL: could not build to 0061 ($f)"; exit 1; }
done
psql -q -v ON_ERROR_STOP=1 -f "$ROOT/tests/bootstrap/00_auth_shim.sql" >/dev/null || exit 1

OWNER=91620000-0000-0000-0000-000000000001
CLIENT=91620000-0000-0000-0000-000000000002
ADMIN=91620000-0000-0000-0000-000000000009
SESSION=91620000-0000-0000-0000-0000000000a1

# ---- what live has: a supplier with a space and a submitted document, a
#      client, an administrator ---------------------------------------------
psql -q -v ON_ERROR_STOP=1 >/dev/null <<SQL || { echo "FAIL: fixtures"; exit 1; }
begin;
select tests_user('$OWNER', 'dona@g62m.ao', 'provider');
select tests_user('$CLIENT', 'cliente@g62m.ao', 'client');
select tests_user('$ADMIN', 'admin@g62m.ao', 'admin');
select tests_provider('$OWNER', 'venue', 'g62m');
select tests_session('$SESSION', '$CLIENT');
insert into events (name, session_id) values ('search_performed', 'g62m-seed');
insert into newsletter_subscribers (email, audience, status, source) values ('sub@g62m.ao', 'client', 'pending', 'waitlist');
commit;
SQL

VENUE=$(psql -tA -c "select id from providers where slug = 't-g62m-venue'")
CATEGORY=$(psql -tA -c "select category_id from providers where slug = 't-g62m-venue'")
LOCATION=$(psql -tA -c "select location_id from providers where slug = 't-g62m-venue'")
RESOURCE=$(psql -tA -c "select id from resources where provider_id = '$VENUE'")
SUBSCRIBER=$(psql -tA -c "select id from newsletter_subscribers where email = 'sub@g62m.ao'")

# One transaction as a role, rolled back; prints the rows, or the error.
# $1 = anon | authenticated | service_role, $2 = user id, '', or the whole
# claims object (starting with '{') when the path needs a session id or an
# assurance level, $3 = SQL.
as_role() {
  psql -tA -v ON_ERROR_STOP=1 2>&1 <<SQL | grep -vE '^(BEGIN|ROLLBACK|SET|INSERT 0 [0-9]+|UPDATE [0-9]+|DELETE [0-9]+|LOCK TABLE|TRUNCATE TABLE)?$' | sed 's/^psql:<stdin>:[0-9]*: //' | tr '\n' ' ' | sed 's/ $//'
begin;
set local role $1;
select set_config('request.jwt.claims', case when '$2' = '' then '' when left('$2', 1) = '{' then '$2'
                                              else json_build_object('sub', '$2')::text end, true) \g /dev/null
$3;
rollback;
SQL
}

RC=0
check() { if [ "$2" = "$3" ]; then echo "PASS: $1"; else echo "FAIL: $1"; echo "   got:      $2"; echo "   expected: $3"; RC=1; fi; }
refused() { case "$2" in *"permission denied for"*) echo "PASS: $1";; *) echo "FAIL: $1"; echo "   got: $2"; RC=1;; esac; }
allowed() { case "$2" in *ERROR*) echo "FAIL: $1"; echo "   got: $2"; RC=1;; *) echo "PASS: $1";; esac; }

# What visitors and users do, with the answer each should give.
declare -a NAMES ROLES USERS SQLS EXPECT
add() { NAMES+=("$1"); ROLES+=("$2"); USERS+=("$3"); SQLS+=("$4"); EXPECT+=("$5"); }
add "a visitor reads the published supplier" anon "" \
  "select slug from providers where id = '$VENUE'" "t-g62m-venue"
add "a visitor reads the active category" anon "" \
  "select count(*) from categories where id = '$CATEGORY' and is_active" "1"
add "a visitor asks whether a date is free" anon "" \
  "select resource_is_free('$RESOURCE', now() + interval '30 days', now() + interval '31 days')" "t"
add "a visitor records an analytics event (identity column)" anon "" \
  "insert into events (name, session_id, provider_id) values ('provider_viewed', 'g62m', '$VENUE')" ""
add "a visitor joins the waitlist (no RETURNING, no ON CONFLICT)" anon "" \
  "insert into newsletter_subscribers (email, audience, status, source) values ('v@g62m.ao', 'client', 'pending', 'waitlist')" ""
add "a visitor files a support request" anon "" \
  "insert into support_requests (email, topic, message) values ('v@g62m.ao', 'outro', 'Preciso de ajuda com o site.')" ""
add "a client edits their own profile" authenticated "$CLIENT" \
  "update profiles set full_name = 'Cliente G62' where id = '$CLIENT' returning full_name" "Cliente G62"
add "a client opens a quote request" authenticated "$CLIENT" \
  "insert into quote_requests (client_id, category_id, location_id, description) values ('$CLIENT', '$CATEGORY', '$LOCATION', 'Preciso de um salão (g62m)') returning description" "Preciso de um salão (g62m)"
add "a client records an analytics event" authenticated "$CLIENT" \
  "insert into events (name, session_id, profile_id) values ('search_performed', 'g62m', '$CLIENT')" ""
add "a supplier edits their own listing" authenticated "$OWNER" \
  "update providers set description = 'Salão renovado' where id = '$VENUE' returning description" "Salão renovado"
add "a supplier withdraws a submitted document" authenticated "$OWNER" \
  "insert into provider_documents (provider_id, kind, external_id) values ('$VENUE', 'nif', 'g62m-doc'); delete from provider_documents where provider_id = '$VENUE' and external_id = 'g62m-doc' returning kind" "nif"
add "an administrator takes the taxonomy lock (LOCK ... IN SHARE MODE)" authenticated "$ADMIN" \
  "lock table providers, services, quote_requests in share mode; select count(*) from providers where category_id = '$CATEGORY'" "1"
add "an administrator renames a category" authenticated "$ADMIN" \
  "update categories set name = 'Salões (g62m)' where id = '$CATEGORY' returning name" "Salões (g62m)"
UPSERT_POLICY="insert into cancellation_policies (provider_id, name, tiers, is_active)
  values ('$VENUE', 'NAME', '[{\"days_before\": 30, \"refund_pct\": 100}]', true)
  on conflict (provider_id) where is_active and provider_id is not null do update set name = excluded.name"
add "a supplier sets their cancellation policy twice (ON CONFLICT DO UPDATE)" authenticated "$OWNER" \
  "${UPSERT_POLICY/NAME/Flexível}; ${UPSERT_POLICY/NAME/Moderada};
   select name from cancellation_policies where provider_id = '$VENUE' and is_active" "Moderada"

# 0059-0061. The writes in session_check(), admin_set_role() and
# publish_legal_document() run as their owner (SECURITY DEFINER); the
# draft upsert runs as the administrator, under legal_drafts' RLS.
ON_SESSION="{\"sub\": \"$CLIENT\", \"session_id\": \"$SESSION\", \"aal\": \"aal1\"}"
ADMIN_AAL2="{\"sub\": \"$ADMIN\", \"aal\": \"aal2\"}"
UPSERT_DRAFT="insert into legal_drafts (kind, title, body) values ('cookies', 'TITLE', 'Texto de teste (g62m).')
  on conflict (kind) do update set title = excluded.title, body = excluded.body"
add "a visitor reads the legal texts in force (an owner-run view)" anon "" \
  "select count(*) > 0 from legal_current" "t"
add "a signed-in user's session is checked and its activity recorded (session_check)" authenticated "$ON_SESSION" \
  "select session_check('$SESSION'); select count(*) from session_activity where session_id = '$SESSION'" "ok 1"
add "a signed-in user lists their own sessions (my_sessions)" authenticated "$ON_SESSION" \
  "select count(*) from my_sessions()" "1"
add "an administrator lists the accounts (admin_users)" authenticated "$ADMIN" \
  "select count(*) from admin_users(null, null, null, null, null, 50) where email like '%@g62m.ao'" "3"
add "an administrator on a second factor makes a client an administrator (admin_set_role)" authenticated "$ADMIN_AAL2" \
  "select admin_set_role('$CLIENT', 'admin'); select role from profiles where id = '$CLIENT'" "admin"
add "an administrator on a second factor saves a legal draft twice (ON CONFLICT DO UPDATE)" authenticated "$ADMIN_AAL2" \
  "${UPSERT_DRAFT/TITLE/Cookies}; ${UPSERT_DRAFT/TITLE/Cookies (revisto)};
   select title from legal_drafts where kind = 'cookies'" "Cookies (revisto)"
add "an administrator on a second factor publishes the reviewed draft" authenticated "$ADMIN_AAL2" \
  "${UPSERT_DRAFT/TITLE/Cookies};
   select publish_legal_document('cookies', 'g62m', legal_draft_fingerprint('Cookies', 'Texto de teste (g62m).')) is not null;
   select title from legal_current where kind = 'cookies'" "t Cookies"

run_paths() {
  for i in "${!NAMES[@]}"; do
    check "$1: ${NAMES[$i]}" "$(as_role "${ROLES[$i]}" "${USERS[$i]}" "${SQLS[$i]}")" "${EXPECT[$i]}"
  done
}

# Every (privilege, relation) a role holds in public, table-level or on any
# column, as one sorted line.
grants() {
  local role="$1"; shift
  psql -tA -c "select string_agg(p || ':' || c.relname, ' ' order by p, c.relname)
                 from pg_class c join pg_namespace s on s.oid = c.relnamespace and s.nspname = 'public'
                cross join unnest(string_to_array('$*', ' ')) p
                where c.relkind in ('r', 'v', 'm', 'p', 'f')
                  and (has_table_privilege('$role', c.oid, p)
                       or (p in ('SELECT', 'INSERT', 'UPDATE', 'REFERENCES') and has_any_column_privilege('$role', c.oid, p)))"
}

# Views that run as their owner (no security_invoker). 0062 takes their
# INSERT, UPDATE and DELETE from both session roles.
DEFINER_VIEWS="$(psql -tA -c "select string_agg(c.relname, ' ' order by c.relname) from pg_class c
                               where c.relnamespace = 'public'::regnamespace and c.relkind = 'v'
                                 and not exists (select 1 from unnest(coalesce(c.reloptions, '{}')) o
                                                  where lower(o) in ('security_invoker=true', 'security_invoker=on',
                                                                     'security_invoker=1', 'security_invoker=yes'))")"

# A grants() line without what 0062 deliberately takes beyond TRUNCATE and
# anon's UPDATE/DELETE: writes on owner-run views, and INSERT on the
# consent ledger.
without_targeted() {
  local tok out=() v skip
  for tok in $1; do
    skip=0
    [ "$tok" = "INSERT:newsletter_consent_events" ] && skip=1
    for v in $DEFINER_VIEWS; do
      case "$tok" in INSERT:"$v"|UPDATE:"$v"|DELETE:"$v") skip=1 ;; esac
    done
    [ "$skip" -eq 0 ] && out+=("$tok")
  done
  echo "${out[*]}"
}

# ---- before 0062: the grants live has -------------------------------------------
check "before 0062: a signed-in user can empty a table, skipping RLS (as on live)" \
  "$(as_role authenticated "$CLIENT" "truncate events; select count(*) from events")" "0"
check "before 0062: a visitor holds UPDATE and DELETE on bookings and providers" \
  "$(psql -tA -c "select has_table_privilege('anon', 'bookings', 'UPDATE') and has_table_privilege('anon', 'providers', 'DELETE')")" "t"
check "before 0062: a visitor can setval a sequence" \
  "$(as_role anon "" "select setval('events_id_seq', 1) > 0")" "t"
check "before 0062: new tables are born truncatable by visitors" \
  "$(psql -tA -c "select exists (select 1 from pg_default_acl d, aclexplode(d.defaclacl) a
                                 where d.defaclrole = current_user::regrole and d.defaclnamespace = 'public'::regnamespace
                                   and d.defaclobjtype = 'r' and a.grantee = 'anon'::regrole and a.privilege_type = 'TRUNCATE')")" "t"
check "before 0062: a visitor can forge a consent record (policy 'with check (true)')" \
  "$(as_role anon "" "insert into newsletter_consent_events (subscriber_id, action, consent_text)
                      values ('$SUBSCRIBER', 'confirmed', 'forged'); select 'ok'")" "ok"
check "before 0062: a signed-in user holds UPDATE on the owner-run views ($DEFINER_VIEWS)" \
  "$(psql -tA -c "select bool_and(has_table_privilege('authenticated', ('public.' || v)::regclass, 'UPDATE'))
                    from unnest(string_to_array('$DEFINER_VIEWS', ' ')) v")" "t"
run_paths "before 0062"
ANON_KEPT_BEFORE="$(without_targeted "$(grants anon SELECT INSERT)")"
AUTH_DML_BEFORE="$(without_targeted "$(grants authenticated SELECT INSERT UPDATE DELETE)")"

# ---- 0062 ---------------------------------------------------------------------------
psql -q -v ON_ERROR_STOP=1 --single-transaction -f "$ROOT/supabase/migrations/0062_table_grants.sql" >/dev/null 2>&1 \
  || { echo "FAIL: 0062 did not apply"; exit 1; }

refused "0062: a signed-in user cannot truncate" "$(as_role authenticated "$CLIENT" "truncate events")"
refused "0062: a visitor cannot truncate" "$(as_role anon "" "truncate newsletter_subscribers")"
refused "0062: an administrator, signed in, cannot truncate either" "$(as_role authenticated "$ADMIN" "truncate categories")"
refused "0062: a visitor's UPDATE is refused by grant, not only by RLS" \
  "$(as_role anon "" "update providers set name = 'x' where id = '$VENUE'")"
refused "0062: a visitor's DELETE is refused by grant" "$(as_role anon "" "delete from bookings")"
refused "0062: a visitor cannot setval a sequence" "$(as_role anon "" "select setval('events_id_seq', 1)")"
refused "0062: a signed-in user cannot setval a sequence" "$(as_role authenticated "$CLIENT" "select setval('events_id_seq', 1)")"
refused "0062: a signed-in user cannot add a trigger" \
  "$(as_role authenticated "$CLIENT" "create trigger g62m after insert on events for each row execute function set_updated_at()")"
refused "0062: a visitor cannot forge a consent record" \
  "$(as_role anon "" "insert into newsletter_consent_events (subscriber_id, action, consent_text)
                      values ('$SUBSCRIBER', 'confirmed', 'forged')")"
refused "0062: a signed-in user cannot write the consent ledger either" \
  "$(as_role authenticated "$CLIENT" "insert into newsletter_consent_events (subscriber_id, action, consent_text)
                                      values ('$SUBSCRIBER', 'confirmed', 'forged')")"
allowed "0062: service_role still records consent, as lib/newsletter.ts does" \
  "$(as_role service_role "" "insert into newsletter_consent_events (subscriber_id, action, consent_text)
                              values ('$SUBSCRIBER', 'subscribed', 'g62m')")"
check "0062: no session role can write an owner-run view ($DEFINER_VIEWS)" \
  "$(psql -tA -c "select count(*) from unnest(string_to_array('$DEFINER_VIEWS', ' ')) v
                   cross join unnest(array['anon', 'authenticated']) r
                   cross join unnest(array['INSERT', 'UPDATE', 'DELETE']) p
                   where has_table_privilege(r, ('public.' || v)::regclass, p)
                      or (p <> 'DELETE' and has_any_column_privilege(r, ('public.' || v)::regclass, p))")" "0"
allowed "0062: service_role still truncates" "$(as_role service_role "" "truncate events")"
check "0062: what anon may still do is what it could read and insert before, less owner-run views and the consent ledger" \
  "$(grants anon SELECT INSERT UPDATE DELETE TRUNCATE REFERENCES TRIGGER MAINTAIN)" "$ANON_KEPT_BEFORE"
check "0062: authenticated's SELECT, INSERT, UPDATE and DELETE are unchanged (table and column), less owner-run views and the consent ledger" \
  "$(grants authenticated SELECT INSERT UPDATE DELETE)" "$AUTH_DML_BEFORE"
check "0062: authenticated holds nothing else" "$(grants authenticated TRUNCATE REFERENCES TRIGGER MAINTAIN)" ""
check "0062: the default for new tables gives anon SELECT, INSERT and authenticated SELECT, INSERT, UPDATE, DELETE" \
  "$(psql -tA -c "select string_agg(a.grantee::regrole::text || ':' || a.privilege_type, ' ' order by a.grantee::regrole::text, a.privilege_type)
                   from pg_default_acl d, aclexplode(d.defaclacl) a
                  where d.defaclrole = current_user::regrole and d.defaclnamespace = 'public'::regnamespace
                    and d.defaclobjtype = 'r' and a.grantee in ('anon'::regrole, 'authenticated'::regrole)")" \
  "anon:INSERT anon:SELECT authenticated:DELETE authenticated:INSERT authenticated:SELECT authenticated:UPDATE"
check "0062: a table created afterwards is born without TRUNCATE or anon UPDATE" \
  "$(psql -tA <<'SQL' | grep -E '^[tf]'
begin;
create table g62m_born (id bigserial primary key);
select has_table_privilege('anon', 'g62m_born', 'TRUNCATE') or has_table_privilege('authenticated', 'g62m_born', 'TRUNCATE')
    or has_table_privilege('anon', 'g62m_born', 'UPDATE') or has_sequence_privilege('anon', 'g62m_born_id_seq', 'UPDATE');
rollback;
SQL
)" "f"

run_paths "after 0062"

# 0062 again, as a second run by hand would be: nothing to revoke, no error.
psql -q -v ON_ERROR_STOP=1 --single-transaction -f "$ROOT/supabase/migrations/0062_table_grants.sql" >/dev/null 2>&1 \
  && echo "PASS: 0062 applies a second time without error" || { echo "FAIL: 0062 is not re-runnable"; RC=1; }

[ "$RC" -eq 0 ] && echo "PASS: 0062 removes the platform's extra grants and every visitor and user path still works"
exit $RC
