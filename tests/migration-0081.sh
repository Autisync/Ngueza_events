#!/usr/bin/env bash
# =====================================================================
# Rehearsal of 0081 (slice e11, the security pass) on a database with
# data from before it, the way live will meet it.
#
# Builds a disposable database to the last migration before 0081, adds
# what live may already hold that 0081's new rules forbid (a block naming
# a client, a payment proof and a verification paper outside their
# prefix, a pending newsletter address whose token is stored in plain
# text), and checks, BEFORE applying 0081, that the e11 build's own writes
# work (it is deployed first). Then applies 0081 and checks:
#   * it applies over those rows (the new CHECKs are NOT VALID) and they
#     are still there, still updatable;
#   * a pending address's plain token became its sha256, once, and the
#     e11 build's lookup finds it from the token in the old mail;
#   * the e11 build's writes still work (help request and events as the
#     server, newsletter sign-up as the visitor then the token as the
#     server, a booking request with its event);
#   * the PREVIOUS build's visitor writes are refused (why 0081 waits for
#     the e11 deploy);
#   * an administrator on aal1 is still one (the flag is off);
#   * every definer function searches pg_temp last.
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
  [[ "$n" < "0081" ]] || continue
  psql -q -v ON_ERROR_STOP=1 -f "$f" >/dev/null 2>&1 || { echo "FAIL: could not build to 0081 ($f)"; exit 1; }
done
psql -q -v ON_ERROR_STOP=1 -f "$ROOT/tests/bootstrap/00_auth_shim.sql" >/dev/null || exit 1

OWNER=91808000-0000-0000-0000-000000000001
ANA=91808000-0000-0000-0000-000000000010
ADMIN=91808000-0000-0000-0000-000000000099
LEGACY_TOKEN=$(printf 'ab%.0s' {1..24})

psql -q -v ON_ERROR_STOP=1 >/dev/null <<SQL || { echo "FAIL: fixtures"; exit 1; }
begin;
select tests_user('$OWNER', 'dona@m81.ao', 'provider');
select tests_user('$ANA',   'ana@m81.ao',  'client');
select tests_user('$ADMIN', 'admin@m81.ao', 'admin');
select set_config('m81.p', tests_provider('$OWNER', 'venue', 'm81')::text, false);
create table m81_ids as
select current_setting('m81.p')::uuid as p, (select id from resources where provider_id = current_setting('m81.p')::uuid) as r;
-- A block naming a client: allowed before 0081.
insert into bookings (provider_id, resource_id, client_id, status, starts_at, ends_at)
select p, r, '$ANA', 'blocked', now() + interval '30 days', now() + interval '30 days 6 hours' from m81_ids;
-- A booking awaiting payment, with a proof outside its prefix.
insert into bookings (provider_id, resource_id, client_id, status, starts_at, ends_at)
select p, r, '$ANA', 'awaiting_payment', now() + interval '40 days', now() + interval '40 days 6 hours' from m81_ids;
insert into payment_documents (booking_id, uploaded_by, external_id)
select id, '$ANA', 'legado/comprovativo.pdf' from bookings where status = 'awaiting_payment';
insert into provider_documents (provider_id, kind, external_id)
select p, 'identity', 'legado/bi.pdf' from m81_ids;
-- A pending address with its token in plain text, as the previous build wrote it.
insert into newsletter_subscribers (email, status, source, confirm_token, last_sent_at)
values ('pendente@m81.ao', 'pending', 'footer', '$LEGACY_TOKEN', now());
commit;
SQL

RC=0
check() { if [ "$2" = "$3" ]; then echo "PASS: $1"; else echo "FAIL: $1"; echo "   got:      $2"; echo "   expected: $3"; RC=1; fi; }

# The e11 build's writes, as lib/ makes them. Each prints ok or the error.
e11_writes() {
  psql -qtA -v ON_ERROR_STOP=1 2>&1 <<SQL | tr -d '\n'
begin;
set local role service_role;
insert into support_requests (email, topic, message) values ('pessoa@m81.ao', 'outro', 'Preciso de ajuda com a conta.');
insert into events (name, provider_id) select 'phone_revealed', p from m81_ids;
reset role;
set local role anon;
select tests_logout();
insert into newsletter_subscribers (email, audience, status, interests, source) values ('$1@m81.ao', 'client', 'pending', '{}', 'footer');
reset role;
set local role service_role;
update newsletter_subscribers set confirm_token = encode(sha256(convert_to('t-$1', 'UTF8')), 'hex') where email = '$1@m81.ao';
reset role;
set local role authenticated;
select tests_login_as('$ANA');
insert into bookings (provider_id, resource_id, client_id, status, starts_at, ends_at)
select p, r, '$ANA', 'requested', now() + interval '$2 days', now() + interval '$2 days 6 hours' from m81_ids;
-- A separate statement, as lib/booking.ts does: a row a CTE inserts is not
-- yet visible to the policy that checks the event names it.
insert into events (name, profile_id, provider_id, props)
select 'booking_requested', '$ANA', b.provider_id, jsonb_build_object('booking_id', b.id)
  from bookings b join m81_ids m on m.p = b.provider_id
 where b.client_id = '$ANA' and b.status = 'requested';
reset role;
rollback;
select 'ok';
SQL
}

check "before 0081, the e11 build's writes work" "$(e11_writes antes 50)" "ok"
check "before 0081, the e11 lookup finds a plain token from the old mail" \
  "$(psql -tA -c "select count(*) from newsletter_subscribers
                   where confirm_token = encode(sha256(convert_to('$LEGACY_TOKEN', 'UTF8')), 'hex')
                      or (char_length('$LEGACY_TOKEN') = 48 and confirm_token = '$LEGACY_TOKEN')")" "1"

psql -q -v ON_ERROR_STOP=1 -f "$ROOT/supabase/migrations/0081_security_pass.sql" >/dev/null 2>&1 \
  || { echo "FAIL: 0081 did not apply"; psql -q -v ON_ERROR_STOP=1 -f "$ROOT/supabase/migrations/0081_security_pass.sql" 2>&1 | grep ERROR; exit 1; }
echo "PASS: 0081 applies over rows its new rules forbid"

check "the rows from before are all still there" \
  "$(psql -tA -c "select (select count(*) from bookings where status = 'blocked' and client_id is not null)
                      || ',' || (select count(*) from payment_documents where external_id like 'legado/%')
                      || ',' || (select count(*) from provider_documents where external_id like 'legado/%')")" "1,1,1"
check "a block from before is still cancelled by the server" \
  "$(psql -tA -c "update bookings set status = 'cancelled_provider', cancellation_reason = 'Engano antigo'
                   where status = 'blocked' and client_id is not null returning 'ok'" | head -1)" "ok"

check "a pending address's plain token is now its sha256" \
  "$(psql -tA -c "select confirm_token = encode(sha256(convert_to('$LEGACY_TOKEN', 'UTF8')), 'hex')
                    from newsletter_subscribers where email = 'pendente@m81.ao'")" "t"
psql -q -c "update newsletter_subscribers
               set confirm_token = encode(sha256(convert_to(confirm_token, 'UTF8')), 'hex')
             where confirm_token is not null and char_length(confirm_token) <> 64" >/dev/null
check "hashing again changes nothing (a digest is never hashed twice)" \
  "$(psql -tA -c "select confirm_token = encode(sha256(convert_to('$LEGACY_TOKEN', 'UTF8')), 'hex')
                    from newsletter_subscribers where email = 'pendente@m81.ao'")" "t"
check "the e11 lookup finds it from the token in the old mail" \
  "$(psql -tA -c "select count(*) from newsletter_subscribers
                   where confirm_token = encode(sha256(convert_to('$LEGACY_TOKEN', 'UTF8')), 'hex')
                      or (char_length('$LEGACY_TOKEN') = 48 and confirm_token = '$LEGACY_TOKEN')")" "1"

check "after 0081, the e11 build's writes still work" "$(e11_writes depois 60)" "ok"

check "after 0081, the previous build's visitor writes are refused (deploy e11 first)" \
  "$(psql -tA 2>&1 <<SQL | grep -c 'permission denied\|row-level security'
set role anon;
select tests_logout();
insert into support_requests (email, topic, message) values ('x@m81.ao', 'outro', 'mensagem de teste aqui');
insert into newsletter_subscribers (email, status, source, confirm_token) values ('y@m81.ao', 'pending', 'footer', '$(printf 'cd%.0s' {1..24})');
insert into events (name) values ('search_performed');
SQL
)" "3"

check "after 0081, the previous build's booking-request event is refused (deploy e11 first, or its booking requests fail)" \
  "$(psql -tA 2>&1 <<SQL | grep -c 'row-level security'
begin;
set local role authenticated;
select tests_login_as('$ANA');
insert into events (name, profile_id, provider_id) select 'booking_requested', '$ANA', p from m81_ids;
rollback;
SQL
)" "1"

check "an administrator on aal1 is still one (admin_requires_aal2 is off)" \
  "$(psql -tA -c "begin; set local role authenticated; select tests_login_as_aal('$ADMIN', 'aal1'); select is_admin(); rollback;" | grep -E '^(t|f)$')" "t"

check "every SECURITY DEFINER function searches pg_temp last" \
  "$(psql -tA -c "select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                   where n.nspname = 'public' and p.prosecdef
                     and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c ~ '^search_path=.*pg_temp')")" "0"

[ "$RC" -eq 0 ] && echo "PASS: 0081 applies over data from before, and the e11 build works on both sides of it"
exit $RC
