#!/usr/bin/env bash
# =====================================================================
# Rehearsal of 0076 (slice 79) on a database with photographs, the way
# live will meet it: applied BEFORE the slice-79 build deploys, while the
# previous build keeps serving.
#
# Builds a disposable database from every migration in this checkout
# except 0076, which is the state live is in when 0076 reaches it: 0076
# is numbered before 0081 and 0082 but is applied after them, since both
# are already live. Then adds a
# public listing with two photographs and an unpublished one with one,
# written exactly as the previous build writes them (lib/photos.ts, as
# the owner). Then:
#   * a session holding a lock on media makes 0076 give up after its
#     lock_timeout instead of queueing (and stalling every read behind it);
#     nothing is left half-applied;
#   * 0076 applies as live applies it (--single-transaction) and rewrites
#     nothing: media keeps its relfilenode;
#   * every existing photograph has no colour, and is otherwise unchanged;
#   * the previous build's insert, its owner's photo list, the visitor's
#     search cover, the profile's gallery and the home tiles' cover read
#     all work unchanged with the column present;
#   * the new build's insert stores a colour and a visitor reads it where
#     the photograph is public, not where it is not;
#   * a malformed colour is refused, by name;
#   * the status script's check for 0076 reads EM FALTA before and
#     aplicada after.
# =====================================================================
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export PGDATABASE="${MIGRATION_TEST_DATABASE:-ngz_migtest}"

case "$PGDATABASE" in
  *test*) ;;
  *) echo "refusing to run against '$PGDATABASE' — use a disposable database"; exit 2 ;;
esac

MIG="$ROOT/supabase/migrations/0076_media_dominant_colour.sql"

psql -q -d postgres -c "drop database if exists \"$PGDATABASE\";" -c "create database \"$PGDATABASE\";" || exit 1
psql -q -v ON_ERROR_STOP=1 -f "$ROOT/tests/bootstrap/00_auth_shim.sql" >/dev/null || exit 1
for f in "$ROOT"/supabase/migrations/*.sql; do
  n=$(basename "$f" | cut -c1-4)
  [ "$n" = "0076" ] && continue
  psql -q -v ON_ERROR_STOP=1 -f "$f" >/dev/null 2>&1 || { echo "FAIL: could not build the live state ($f)"; exit 1; }
done
psql -q -v ON_ERROR_STOP=1 -f "$ROOT/tests/bootstrap/00_auth_shim.sql" >/dev/null || exit 1
check_live_state() {
  # The rehearsal is only worth something if the later live migrations
  # are in place underneath it.
  [ "$(psql -tAc "select count(*) from pg_policies where schemaname = 'public' and tablename = 'media'
                   and policyname like 'media_active_account_%'")" = "3" ] \
    || { echo "FAIL: the database does not hold 0081's media policies"; exit 1; }
}
check_live_state

OWNER=91760000-0000-0000-0000-0000000000a1

# The previous build: the owner records photographs with lib/photos.ts's
# own statement, under RLS.
psql -q -v ON_ERROR_STOP=1 >/dev/null <<SQL || { echo "FAIL: fixtures"; exit 1; }
select tests_user('$OWNER', 'dona@m76.ao', 'provider');
select tests_provider('$OWNER', 'venue', 'm76')::text as pub \gset
select tests_provider('$OWNER', 'service', 'm76u', false)::text as unp \gset
begin;
set local role authenticated;
select tests_login_as('$OWNER');
insert into media (provider_id, kind, external_id, alt_text) values (:'pub', 'image', :'pub' || '/um', 'Salão montado');
insert into media (provider_id, kind, external_id, alt_text) values (:'pub', 'image', :'pub' || '/dois', null);
insert into media (provider_id, kind, external_id, alt_text) values (:'unp', 'image', :'unp' || '/tres', null);
commit;
create table m76_before as select id, provider_id, external_id, alt_text, sort_order, is_cover, created_at from media;
SQL
PUB=$(psql -tAc "select id from providers where slug = 't-m76-venue'")
UNP=$(psql -tAc "select id from providers where slug = 't-m76u-service'")

RC=0
check() { if [ "$2" = "$3" ]; then echo "PASS: $1"; else echo "FAIL: $1"; echo "   got:      $2"; echo "   expected: $3"; RC=1; fi; }

status_0076() {
  MIGRATION_DATABASE_URL="postgresql:///$PGDATABASE" "$ROOT/scripts/live-migration-status.sh" 2>/dev/null | grep '^0076'
}
check "the status script reads 0076 as missing before" "$(status_0076)" "0076  EM FALTA"
# Live already holds 0081 and 0082, numbered after 0076. The status
# script must not read that as a database changed by hand (exit 3, "apply
# nothing"); it names 0076 alone, with the command that applies only it.
STATUS_OUT=$(MIGRATION_DATABASE_URL="postgresql:///$PGDATABASE" "$ROOT/scripts/live-migration-status.sh" 2>&1); STATUS_RC=$?
check "the status script accepts 0076 arriving after 0081/0082 (exit 0, not 3)" "$STATUS_RC" "0"
check "and hints the command that applies 0076 alone" \
  "$(echo "$STATUS_OUT" | grep -c 'apply-migrations-from.sh 0076 0076')" "1"

# ---- a long reader holds media: 0076 gives up instead of queueing --------------
psql -q -c "begin; lock table media in access share mode; select pg_sleep(12); commit;" >/dev/null 2>&1 &
HOLDER=$!
for _ in $(seq 1 50); do
  [ "$(psql -tAc "select count(*) from pg_locks l join pg_class c on c.oid = l.relation
                   where c.relname = 'media' and l.mode = 'AccessShareLock' and l.granted and l.pid <> pg_backend_pid()")" -gt 0 ] && break
  sleep 0.1
done
START=$(date +%s)
OUT=$(psql -v ON_ERROR_STOP=1 --single-transaction -q -f "$MIG" 2>&1); APPLIED=$?
ELAPSED=$(( $(date +%s) - START ))
check "behind a held lock 0076 refuses (lock_timeout), not waits" \
  "$APPLIED $(echo "$OUT" | grep -c 'lock timeout')" "3 1"
check "it gave up within its 5 s lock_timeout (took ${ELAPSED}s)" "$([ "$ELAPSED" -le 8 ] && echo yes)" "yes"
check "nothing was left half-applied" \
  "$(psql -tAc "select count(*) from information_schema.columns where table_name = 'media' and column_name = 'dominant_colour'")" "0"
kill "$HOLDER" 2>/dev/null; wait "$HOLDER" 2>/dev/null
psql -q -c "select pg_terminate_backend(pid) from pg_stat_activity
             where datname = current_database() and pid <> pg_backend_pid() and query like '%pg_sleep(12)%'" >/dev/null

# ---- 0076, as live applies it ---------------------------------------------------
NODE_BEFORE=$(psql -tAc "select relfilenode from pg_class where oid = 'public.media'::regclass")
psql -v ON_ERROR_STOP=1 --single-transaction -q -f "$MIG" >/dev/null 2>&1 || { echo "FAIL: 0076 did not apply"; exit 1; }

check "the status script reads 0076 as applied after" "$(status_0076)" "0076  aplicada"
check "media was not rewritten (same relfilenode)" \
  "$(psql -tAc "select relfilenode from pg_class where oid = 'public.media'::regclass")" "$NODE_BEFORE"
check "every existing photograph has no colour" \
  "$(psql -tAc "select count(*) from media where dominant_colour is not null")" "0"
check "and is otherwise unchanged" \
  "$(psql -tAc "select count(*) from m76_before b join media m using (id)
                 where (m.provider_id, m.external_id, m.alt_text, m.sort_order, m.is_cover, m.created_at)
                       is not distinct from (b.provider_id, b.external_id, b.alt_text, b.sort_order, b.is_cover, b.created_at)")" "3"

# ---- the previous build, with the column present ----------------------------------
check "the previous build's insert still works (no colour)" \
  "$(psql -qtA -v ON_ERROR_STOP=1 <<SQL 2>&1 | tail -1
begin;
set local role authenticated;
select tests_login_as('$OWNER');
insert into media (provider_id, kind, external_id, alt_text) values ('$PUB', 'image', '$PUB/quatro', null);
commit;
select coalesce(dominant_colour, 'none') from media where external_id = '$PUB/quatro';
SQL
)" "none"

check "the previous build's photo manager list (lib/photos.ts ownedPhotos) still reads" \
  "$(psql -qtA -v ON_ERROR_STOP=1 <<SQL 2>&1 | tail -1
begin;
set local role authenticated;
select tests_login_as('$OWNER');
select count(*) from (
  select id, external_id, alt_text, is_cover,
         (select h.reason from content_hides h
           where h.target_type = 'media' and h.target_id = media.id and h.restored_at is null) as hidden_reason
    from media where provider_id = '$PUB' and kind = 'image'
   order by is_cover desc, sort_order, created_at, id) x;
commit;
SQL
)" "3"

check "the previous build's visitor reads (search cover, profile gallery, home tile) still work" \
  "$(psql -qtA -v ON_ERROR_STOP=1 <<SQL 2>&1 | tail -1
begin;
set local role anon;
select tests_logout();
select (select m.external_id from media m where m.provider_id = '$PUB' and m.is_cover limit 1) = '$PUB/um'
   and (select count(*) from (select external_id, alt_text from media where provider_id = '$PUB' and kind = 'image'
                               order by is_cover desc, sort_order, created_at) g) = 3
   and (select count(*) from (select distinct on (p.category_id) p.category_id, m.external_id
                                from providers p join media m on m.provider_id = p.id and m.is_cover
                               where p.is_published and p.verification_status = 'verified') t) = 1;
commit;
SQL
)" "t"

# ---- the new build ---------------------------------------------------------------
check "the new build stores a colour as the owner" \
  "$(psql -qtA -v ON_ERROR_STOP=1 <<SQL 2>&1 | tail -1
begin;
set local role authenticated;
select tests_login_as('$OWNER');
insert into media (provider_id, kind, external_id, alt_text, dominant_colour) values ('$PUB', 'image', '$PUB/cinco', null, '#0b4f8f');
insert into media (provider_id, kind, external_id, alt_text, dominant_colour) values ('$UNP', 'image', '$UNP/seis', null, '#7fb5e8');
commit;
select string_agg(dominant_colour, ',' order by dominant_colour) from media where dominant_colour is not null;
SQL
)" "#0b4f8f,#7fb5e8"

check "a visitor reads it where the photograph is public, not where it is not" \
  "$(psql -qtA -v ON_ERROR_STOP=1 <<SQL 2>&1 | tail -1
begin;
set local role anon;
select tests_logout();
select string_agg(dominant_colour, ',') from media where dominant_colour is not null;
commit;
SQL
)" "#0b4f8f"

check "a malformed colour is refused by name" \
  "$(psql -tA <<SQL 2>&1 | grep -o 'media_dominant_colour_hex' | head -1
begin;
set local role authenticated;
select tests_login_as('$OWNER');
insert into media (provider_id, kind, external_id, dominant_colour) values ('$PUB', 'image', '$PUB/sete', '#FFF');
rollback;
SQL
)" "media_dominant_colour_hex"

[ "$RC" -eq 0 ] && echo "PASS: 0076 adds the colour without a rewrite; the previous build keeps working beside it"
exit $RC
