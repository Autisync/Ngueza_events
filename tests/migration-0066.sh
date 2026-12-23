#!/usr/bin/env bash
# =====================================================================
# Rehearsal of 0066 (slice 58c) on a database built as live is: Supabase's
# platform grants, every migration up to 0063, a public supplier with
# photographs, two reviews (one of them set to 'hidden' by hand, as
# nothing in the app ever did), a booking, open reports of each kind,
# and outbox and audit rows of the kinds other slices use.
#
#   * before 0066: upholding a report changes reports.status and nothing
#     else (the bug the slice fixes).
#   * 0066 applies; the two CHECK lists it extends keep every value they
#     had; the review hidden by hand gets a record, so it can be restored.
#   * what the build deployed today does gives the same answers before and
#     after: main's admin queue, main's resolveReport (a direct UPDATE: it
#     still works, and it keeps), the public page's reviews and score, the
#     cover search shows, the owner's photos, the client's bookings.
#   * after 0066 the new build's door works on a report filed before it:
#     resolve_report() hides, and restore_content() puts back.
#   * main's acceptOffer, for an offer from a suspended parceiro: before
#     0066 RLS dropped the offer (main answers «forbidden»); after it the
#     client reads the offer, and the accept is refused with
#     insufficient_privilege, which main also answers «forbidden». Nothing
#     is accepted, the request stays open, either way.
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
  [[ "$n" < "0066" ]] || continue
  psql -q -v ON_ERROR_STOP=1 -f "$f" >/dev/null 2>&1 || { echo "FAIL: could not build to 0065 ($f)"; exit 1; }
done
psql -q -v ON_ERROR_STOP=1 -f "$ROOT/tests/bootstrap/00_auth_shim.sql" >/dev/null || exit 1

OWNER=91680000-0000-0000-0000-000000000001
CLIENT=91680000-0000-0000-0000-000000000002
OTHER=91680000-0000-0000-0000-000000000003
SUSP=91680000-0000-0000-0000-000000000004
ADMIN=91680000-0000-0000-0000-000000000009

psql -q -v ON_ERROR_STOP=1 >/dev/null <<SQL || { echo "FAIL: fixtures"; exit 1; }
begin;
select tests_user('$OWNER', 'dona@g66m.ao', 'provider');
select tests_user('$CLIENT', 'cliente@g66m.ao', 'client');
select tests_user('$OTHER', 'outro@g66m.ao', 'client');
select tests_user('$ADMIN', 'admin@g66m.ao', 'admin');
select tests_user('$SUSP', 'suspensa@g66m.ao', 'provider');
do \$\$
declare
  v_pub uuid := tests_provider('$OWNER', 'venue', 'g66m');
  v_sus uuid := tests_provider('$SUSP', 'venue', 'g66ms');
  v_qr uuid;
  v_b1 uuid; v_b2 uuid; v_r1 uuid; v_r2 uuid; v_m1 uuid;
begin
  insert into bookings (provider_id, client_id, resource_id, status, starts_at, ends_at)
  select v_pub, '$CLIENT', r.id, 'completed', now() - interval '20 days', now() - interval '19 days'
    from resources r where r.provider_id = v_pub returning id into v_b1;
  insert into bookings (provider_id, client_id, resource_id, status, starts_at, ends_at)
  select v_pub, '$OTHER', r.id, 'completed', now() - interval '10 days', now() - interval '9 days'
    from resources r where r.provider_id = v_pub returning id into v_b2;
  insert into reviews (provider_id, author_id, booking_id, rating_overall, comment)
  values (v_pub, '$CLIENT', v_b1, 2, 'Denunciada') returning id into v_r1;
  insert into reviews (provider_id, author_id, booking_id, rating_overall, comment, status)
  values (v_pub, '$OTHER', v_b2, 5, 'Escondida à mão', 'hidden') returning id into v_r2;
  insert into media (provider_id, kind, external_id) values (v_pub, 'image', v_pub::text || '/a') returning id into v_m1;
  insert into media (provider_id, kind, external_id) values (v_pub, 'image', v_pub::text || '/b');
  insert into reports (reporter_id, reporter_verified, target_type, target_id, reason, created_at) values
    ('$OTHER', true, 'review', v_r1, 'fake_review', now() - interval '3 days'),
    ('$OTHER', true, 'media', v_m1, 'misleading_photos', now() - interval '2 days'),
    ('$OTHER', true, 'provider', v_pub, 'wrong_info', now() - interval '1 day'),
    ('$CLIENT', true, 'booking', v_b1, 'no_show', now() - interval '12 hours');
  -- The client's quote request, with an offer from a parceiro then suspended.
  insert into quote_requests (client_id, category_id, location_id, description)
  select '$CLIENT', p.category_id, p.location_id, 'g66m: pedido' from providers p where p.id = v_sus
  returning id into v_qr;
  insert into quote_offers (quote_request_id, provider_id, price_minor) values (v_qr, v_sus, 90000);
  update profiles set status = 'suspended' where id = '$SUSP';
end \$\$;
commit;
SQL

VENUE=$(psql -tA -c "select id from providers where slug = 't-g66m-venue'")
R_REVIEW=$(psql -tA -c "select id from reports where target_type = 'review'")
R_MEDIA=$(psql -tA -c "select id from reports where target_type = 'media'")
R_PROVIDER=$(psql -tA -c "select id from reports where target_type = 'provider'")
REVIEW=$(psql -tA -c "select target_id from reports where id = '$R_REVIEW'")
HAND_HIDDEN=$(psql -tA -c "select id from reviews where status = 'hidden'")
SUSP_OFFER=$(psql -tA -c "select qo.id from quote_offers qo join quote_requests qr on qr.id = qo.quote_request_id where qr.description = 'g66m: pedido'")

as_role() {
  psql -tA -v ON_ERROR_STOP=1 2>&1 <<SQL | grep -vE '^(BEGIN|ROLLBACK|SET|INSERT 0 [0-9]+|UPDATE [0-9]+)?$' | sed 's/^psql:<stdin>:[0-9]*: //' | tr '\n' ' ' | sed 's/ $//'
begin;
set local role $1;
select set_config('request.jwt.claims', case when '$2' = '' then '' else json_build_object('sub', '$2')::text end, true) \g /dev/null
$3;
rollback;
SQL
}

RC=0
check() { if [ "$2" = "$3" ]; then echo "PASS: $1"; else echo "FAIL: $1"; echo "   got:      $2"; echo "   expected: $3"; RC=1; fi; }

# main's lib/admin.ts reportQueue(), verbatim.
MAIN_QUEUE="select r.id, r.target_type, r.target_id, r.reason, r.detail, r.status, r.created_at,
              to_char(r.created_at at time zone 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') as cursor_at,
              pr.email as account_email, r.reporter_email, r.reporter_verified,
              coalesce(p.id, rp.id, mp.id, bp.id)         as provider_id,
              coalesce(p.name, rp.name, mp.name, bp.name) as provider_name,
              coalesce(p.slug, rp.slug, mp.slug, bp.slug) as provider_slug,
              rv.comment as review_comment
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
        order by r.created_at, r.id
        limit 50"
# main's lib/provider.ts score and lib/reviews.ts list, as a visitor.
MAIN_SCORE="select count(*) || '/' || coalesce(round(avg(rv.rating_overall), 1)::text, '-') from reviews rv
             where rv.provider_id = '$VENUE' and rv.status = 'published' and rv.is_verified"
MAIN_REVIEWS="select string_agg(r.comment, ',' order by r.created_at) from reviews r
               where r.provider_id = '$VENUE' and r.status = 'published'"
# main's lib/search.ts cover, as a visitor.
MAIN_COVER="select split_part(m.external_id, '/', 2) from media m where m.provider_id = '$VENUE' and m.is_cover"

declare -a NAMES ROLES USERS SQLS EXPECT
add() { NAMES+=("$1"); ROLES+=("$2"); USERS+=("$3"); SQLS+=("$4"); EXPECT+=("$5"); }
add "an administrator reads the open queue (main's reportQueue)" authenticated "$ADMIN" \
  "select string_agg(target_type || '/' || provider_slug, ' ' order by created_at) from ($MAIN_QUEUE) q" \
  "review/t-g66m-venue media/t-g66m-venue provider/t-g66m-venue booking/t-g66m-venue"
add "an administrator keeps a report (main's resolveReport, a direct UPDATE)" authenticated "$ADMIN" \
  "update reports set status = 'upheld', resolution_note = 'g66m', resolved_by = '$ADMIN', resolved_at = now()
    where id = '$R_PROVIDER' and status in ('open', 'reviewing') returning status" "upheld"
add "a visitor reads the public score (main's getProvider)" anon "" "$MAIN_SCORE" "1/2.0"
add "a visitor reads the published reviews (main's providerReviews)" anon "" "$MAIN_REVIEWS" "Denunciada"
add "a visitor reads the cover (main's search)" anon "" "$MAIN_COVER" "a"
add "a visitor reads the supplier (provider page)" anon "" "select slug from providers where id = '$VENUE'" "t-g66m-venue"
add "the owner reads their photos (main's ownedPhotos)" authenticated "$OWNER" \
  "select count(*) from media where provider_id = '$VENUE' and kind = 'image'" "2"
add "the owner reads the published reviews about them (painel)" authenticated "$OWNER" \
  "select count(*) from reviews where provider_id = '$VENUE' and status = 'published'" "1"
add "the client reads their bookings (main's clientBookings)" authenticated "$CLIENT" \
  "select count(*) from bookings b join providers p on p.id = b.provider_id where b.client_id = '$CLIENT'" "1"
add "the author of the review hidden by hand still reads it" authenticated "$OTHER" \
  "select status from reviews where id = '$HAND_HIDDEN'" "hidden"

run_paths() {
  for i in "${!NAMES[@]}"; do
    check "$1: ${NAMES[$i]}" "$(as_role "${ROLES[$i]}" "${USERS[$i]}" "${SQLS[$i]}")" "${EXPECT[$i]}"
  done
}

# A kind another slice might add, with a digit and a hyphen: 0066 reads
# the list from the catalogue, and must keep a value like this one too.
psql -q -v ON_ERROR_STOP=1 >/dev/null <<'SQL' || { echo "FAIL: could not add the odd kind"; exit 1; }
do $$
declare v text;
begin
  select pg_get_constraintdef(oid) into v from pg_constraint where conname = 'notification_outbox_kind_check';
  if position('ARRAY[' in v) = 0 then raise exception 'unexpected constraint shape: %', v; end if;
  v := replace(v, 'ARRAY[', 'ARRAY[''g66m-kind_24h''::text, ');
  alter table notification_outbox drop constraint notification_outbox_kind_check;
  execute 'alter table notification_outbox add constraint notification_outbox_kind_check ' || v;
end $$;
SQL

CHECKS="select string_agg(conname || '=' || pg_get_constraintdef(oid), ' ' order by conname) from pg_constraint
         where conname in ('audit_log_target_type_check', 'notification_outbox_kind_check')"
values_of() {
  psql -tA -c "select string_agg(v, ',' order by v) from (
                 select distinct m[1] as v from pg_constraint c, regexp_matches(pg_get_constraintdef(c.oid), '''([^'']+)''', 'g') m
                  where c.conname = '$1') s"
}
AUDIT_BEFORE=$(values_of audit_log_target_type_check)
OUTBOX_BEFORE=$(values_of notification_outbox_kind_check)

# ---- before 0066: the bug --------------------------------------------------------
check "before 0066: upholding a review's report leaves the review public" \
  "$(as_role authenticated "$ADMIN" "update reports set status = 'upheld', resolved_by = '$ADMIN', resolved_at = now()
       where id = '$R_REVIEW'; set local role anon; select set_config('request.jwt.claims', '', true) \\g /dev/null
       select count(*) from reviews where id = '$REVIEW'")" "1"
run_paths "before 0066"
# main's acceptOffer, first statement: no row means «forbidden».
check "before 0066: main's acceptOffer finds no offer from a suspended parceiro (answers forbidden)" \
  "$(as_role authenticated "$CLIENT" "select count(*) from quote_offers qo
       join quote_requests qr on qr.id = qo.quote_request_id join providers p on p.id = qo.provider_id
      where qo.id = '$SUSP_OFFER' and qo.status = 'submitted' and qr.status = 'open'")" "0"

# ---- 0066 ---------------------------------------------------------------------------
OUT="$(psql -q -v ON_ERROR_STOP=1 --single-transaction -f "$ROOT/supabase/migrations/0066_moderation_hide.sql" 2>&1)" \
  || { echo "FAIL: 0066 did not apply"; echo "   got: $OUT"; exit 1; }
echo "PASS: 0066 applies over open reports and a review hidden by hand"

AUDIT_AFTER=$(values_of audit_log_target_type_check)
OUTBOX_AFTER=$(values_of notification_outbox_kind_check)
missing() { comm -23 <(tr ',' '\n' <<<"$1" | sort) <(tr ',' '\n' <<<"$2" | sort) | tr '\n' ',' | sed 's/,$//'; }
check "0066: audit_log.target_type keeps every value it had" "$(missing "$AUDIT_BEFORE" "$AUDIT_AFTER")" ""
check "0066: notification_outbox.kind keeps every value it had" "$(missing "$OUTBOX_BEFORE" "$OUTBOX_AFTER")" ""
check "0066: the outbox takes the two new kinds" \
  "$(comm -13 <(tr ',' '\n' <<<"$OUTBOX_BEFORE" | sort) <(tr ',' '\n' <<<"$OUTBOX_AFTER" | sort) | tr '\n' ' ' | sed 's/ $//')" \
  "content_hidden content_restored"
check "0066: the review hidden by hand has a record, reason 'other', so it can be restored" \
  "$(psql -tA -c "select reason || '/' || (restored_at is null) from content_hides where target_id = '$HAND_HIDDEN'")" "other/true"

run_paths "after 0066"
# The client reads the offer now (provider_is_counterparty); the accept is
# refused as insufficient_privilege (42501), which main's acceptOffer
# catches and answers «forbidden», as before.
ACCEPT=$(as_role authenticated "$CLIENT" "\\set VERBOSITY verbose
update quote_offers set status = 'accepted' where id = '$SUSP_OFFER' returning id")
case "$ACCEPT" in
  *"ERROR:  42501: an offer from a listing that is not public cannot be accepted"*)
    echo "PASS: after 0066: main's acceptOffer is refused with insufficient_privilege for a suspended parceiro (answers forbidden)" ;;
  *) echo "FAIL: after 0066: main's acceptOffer of a suspended parceiro's offer"; echo "   got: $ACCEPT"; RC=1 ;;
esac
check "after 0066: the request with that offer is still open" \
  "$(psql -tA -c "select qr.status || '/' || qo.status from quote_offers qo join quote_requests qr on qr.id = qo.quote_request_id where qo.id = '$SUSP_OFFER'")" "open/submitted"

# ---- the new build's door, on reports filed before 0066 ---------------------------------
check "after 0066: resolve_report() hides a photograph reported before" \
  "$(as_role authenticated "$ADMIN" "select resolve_report('$R_MEDIA', 'upheld', true, null);
       set local role anon; select set_config('request.jwt.claims', '', true) \\g /dev/null
       $MAIN_COVER")" "hidden b"
check "after 0066: the review hidden by hand is restored from its record" \
  "$(as_role authenticated "$ADMIN" "select restore_content((select id from content_hides where target_id = '$HAND_HIDDEN'), null);
       set local role anon; select set_config('request.jwt.claims', '', true) \\g /dev/null
       $MAIN_SCORE")" "restored 2/3.5"

[ "$RC" -eq 0 ] && echo "PASS: 0066 applies on live's shape, the deployed build's paths still work, and the new door works on old reports"
exit $RC
