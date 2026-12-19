#!/usr/bin/env bash
# =====================================================================
# Two administrators at once on the same thing (0066, slice 58c).
#
#   A. one report, decided by both: the first holds its transaction open
#      for two seconds; the second, started meanwhile, waits on the row,
#      then finds the report no longer open and answers already_decided.
#      The first decision stands whole (upheld, hidden), never overwritten.
#   B. two reports of one photograph, each upheld with "hide" by a
#      different administrator: the photograph is hidden once, its owner
#      told once; the second answers already_hidden.
#   C. one hide, restored by both: restored once, the second answers
#      not_hidden.
#   D. the cover and the photograph that would replace it, each hidden by
#      a different administrator at once: both hidden, and the cover goes
#      to the next VISIBLE photograph. Without the supplier-row lock in
#      hide_content() the cover's hide chose the other photograph, then
#      failed on media_hidden_cover when the other hide committed.
#
# Deterministic, as tests/concurrency-reports.sh: without the row lock in
# resolve_report() and the unique partial index on content_hides, A would
# overwrite and B would hide twice.
# =====================================================================
set -uo pipefail
: "${PGDATABASE:=ngueza}"

case "$PGDATABASE" in
  *test*|ngueza) ;;
  *) echo "refusing to run against '$PGDATABASE' — use a disposable database"; exit 2 ;;
esac

OWNER=91670000-0000-0000-0000-000000000001
REPORTER=91670000-0000-0000-0000-000000000002
ADMIN1=91670000-0000-0000-0000-000000000008
ADMIN2=91670000-0000-0000-0000-000000000009
RA=91670000-0000-0000-00aa-000000000001
RB1=91670000-0000-0000-00aa-000000000002
RB2=91670000-0000-0000-00aa-000000000003
RD1=91670000-0000-0000-00aa-000000000004
RD2=91670000-0000-0000-00aa-000000000005
SLUG=t-g58cc-venue

psql -v ON_ERROR_STOP=1 -q >/dev/null <<SQL || { echo "FAIL: fixture setup did not apply"; exit 1; }
select tests_user('$OWNER', 'dona@g58cc.ao', 'provider');
select tests_user('$REPORTER', 'denuncia@g58cc.ao', 'client');
select tests_user('$ADMIN1', 'admin1@g58cc.ao', 'admin');
select tests_user('$ADMIN2', 'admin2@g58cc.ao', 'admin');
do \$\$
declare
  v_pub uuid := (select id from providers where slug = '$SLUG');
  v_m uuid; v_p uuid; v_q uuid;
begin
  if v_pub is null then
    v_pub := tests_provider('$OWNER', 'venue', 'g58cc');
  end if;
  delete from notification_outbox where source_table = 'content_hides'
    and source_id in (select id::text from content_hides where provider_id = v_pub);
  delete from content_hides where provider_id = v_pub;
  delete from reports where id in ('$RA', '$RB1', '$RB2', '$RD1', '$RD2');
  delete from media where provider_id = v_pub;
  -- In this order: a (the cover), p, q, r. B hides a, so p becomes the
  -- cover; D hides p and q at once, so r must become it.
  insert into media (provider_id, kind, external_id) values (v_pub, 'image', v_pub::text || '/a') returning id into v_m;
  insert into media (provider_id, kind, external_id) values (v_pub, 'image', v_pub::text || '/p') returning id into v_p;
  insert into media (provider_id, kind, external_id) values (v_pub, 'image', v_pub::text || '/q') returning id into v_q;
  insert into media (provider_id, kind, external_id) values (v_pub, 'image', v_pub::text || '/r');
  insert into reports (id, reporter_id, reporter_verified, target_type, target_id, reason) values
    ('$RA',  '$REPORTER', true, 'provider', v_pub, 'fake_listing'),
    ('$RB1', '$REPORTER', true, 'media',    v_m,   'offensive'),
    ('$RB2', '$OWNER',    true, 'media',    v_m,   'misleading_photos'),
    ('$RD1', '$REPORTER', true, 'media',    v_p,   'offensive'),
    ('$RD2', '$REPORTER', true, 'media',    v_q,   'offensive');
end \$\$;
SQL

OUT=$(mktemp -d)
trap 'rm -rf "$OUT"' EXIT

# Runs one statement as an administrator; $3 = seconds to hold the
# transaction open afterwards.
as_admin() {
  psql -tA -q <<SQL
begin;
set local role authenticated;
select tests_login_as('$1');
$2
select pg_sleep($3) \g /dev/null
commit;
SQL
}

fail=0

# ---- A. one report, two decisions ------------------------------------------
as_admin "$ADMIN1" "select resolve_report('$RA', 'upheld', true, 'primeiro');" 2 >"$OUT/a1" 2>&1 &
S1=$!
sleep 0.5
as_admin "$ADMIN2" "select resolve_report('$RA', 'dismissed', null, 'segundo');" 0 >"$OUT/a2" 2>&1
wait "$S1"
A1=$(tr -d '\n' <"$OUT/a1"); A2=$(tr -d '\n' <"$OUT/a2")
A_ROW=$(psql -tAc "select status || '/' || resolution_note || '/' ||
                          (select count(*) from content_hides h join reports r2 on r2.target_id = h.target_id
                            where r2.id = '$RA' and h.restored_at is null)
                     from reports where id = '$RA'")
echo "A: first decision $A1, second (started while the first was open) $A2; report $A_ROW"
if [ "$A1" = "hidden" ] && [ "$A2" = "already_decided" ] && [ "$A_ROW" = "upheld/primeiro/1" ]; then
  echo "PASS: two administrators deciding one report: the first decision stands, the second is told"
else
  echo "FAIL: expected hidden, already_decided and upheld/primeiro/1"; fail=1
fi

# ---- B. two reports of one photograph ------------------------------------------
as_admin "$ADMIN1" "select resolve_report('$RB1', 'upheld', true, null);" 2 >"$OUT/b1" 2>&1 &
S1=$!
sleep 0.5
as_admin "$ADMIN2" "select resolve_report('$RB2', 'upheld', true, null);" 0 >"$OUT/b2" 2>&1
wait "$S1"
B1=$(tr -d '\n' <"$OUT/b1"); B2=$(tr -d '\n' <"$OUT/b2")
B_ROW=$(psql -tAc "select (select count(*) from content_hides h where h.target_type = 'media' and h.target_id = r.target_id and h.restored_at is null)
                          || '/' ||
                          (select count(*) from notification_outbox o join content_hides h on o.source_id = h.id::text
                            where o.kind = 'content_hidden' and h.target_id = r.target_id)
                     from reports r where r.id = '$RB1'")
echo "B: first hide $B1, second $B2; active hides/notifications for the photo: $B_ROW"
if [ "$B1" = "hidden" ] && [ "$B2" = "already_hidden" ] && [ "$B_ROW" = "1/1" ]; then
  echo "PASS: two reports of one photograph upheld at once hide it once and tell its owner once"
else
  echo "FAIL: expected hidden, already_hidden and 1/1"; fail=1
fi

# ---- D. the cover and its replacement, hidden at once ----------------------------
D_COVER=$(psql -tAc "select (select m.external_id from media m where m.id = r.target_id and m.is_cover) from reports r where r.id = '$RD1'")
# Administrator 1 hides q (the photograph that would replace the cover) and
# holds the transaction open; administrator 2 hides p, the cover, meanwhile.
as_admin "$ADMIN1" "select resolve_report('$RD2', 'upheld', true, null);" 2 >"$OUT/d1" 2>&1 &
S1=$!
sleep 0.5
as_admin "$ADMIN2" "select resolve_report('$RD1', 'upheld', true, null);" 0 >"$OUT/d2" 2>&1
wait "$S1"
D1=$(tr -d '\n' <"$OUT/d1"); D2=$(tr -d '\n' <"$OUT/d2")
D_ROW=$(psql -tAc "select string_agg(split_part(m.external_id, '/', 2), ',' order by m.external_id)
                     from media m join providers p on p.id = m.provider_id
                    where p.slug = '$SLUG' and m.is_cover")
echo "D: cover before ${D_COVER##*/}; hide of q $D1, hide of the cover p $D2; cover now $D_ROW"
if [ "$D1" = "hidden" ] && [ "$D2" = "hidden" ] && [ "$D_ROW" = "r" ]; then
  echo "PASS: the cover and its replacement hidden at once: both hidden, the next visible photograph is the cover"
else
  echo "FAIL: expected hidden, hidden and the cover on r"; fail=1
fi

# ---- C. one hide, restored twice -------------------------------------------------
HIDE=$(psql -tAc "select h.id from content_hides h join reports r on r.target_id = h.target_id
                   where r.id = '$RB1' and h.restored_at is null")
as_admin "$ADMIN1" "select restore_content('$HIDE', null);" 2 >"$OUT/c1" 2>&1 &
S1=$!
sleep 0.5
as_admin "$ADMIN2" "select restore_content('$HIDE', null);" 0 >"$OUT/c2" 2>&1
wait "$S1"
C1=$(tr -d '\n' <"$OUT/c1"); C2=$(tr -d '\n' <"$OUT/c2")
C_ROW=$(psql -tAc "select count(*) from notification_outbox where kind = 'content_restored' and source_id = '$HIDE'")
echo "C: first restore $C1, second $C2; restore notifications: $C_ROW"
if [ "$C1" = "restored" ] && [ "$C2" = "not_hidden" ] && [ "$C_ROW" = "1" ]; then
  echo "PASS: two administrators restoring one hide restore it once"
else
  echo "FAIL: expected restored, not_hidden and 1"; fail=1
fi

psql -q >/dev/null <<SQL
delete from notification_outbox where source_table = 'content_hides'
  and source_id in (select h.id::text from content_hides h join providers p on p.id = h.provider_id where p.slug = '$SLUG');
delete from content_hides where provider_id = (select id from providers where slug = '$SLUG');
delete from reports where id in ('$RA', '$RB1', '$RB2', '$RD1', '$RD2');
delete from media where provider_id = (select id from providers where slug = '$SLUG');
SQL

exit $fail
