#!/usr/bin/env bash
# =====================================================================
# Slice 54a (0068) under real concurrency: separate psql sessions at once.
#
# documents_complete (and so the «Verificado» badge) is worked out by
# refresh_document_status() from what each transaction can see. Without
# locks, two transactions each compute from a snapshot missing the other's
# write and the badge stays wrong for good. Each case holds one session
# open for two seconds while the other runs:
#
#   1. An administrator accepts a parceiro's last missing paper while
#      another adds a requirement for a new kind nobody holds: the badge
#      must end false, the new kind missing. Then the same in the other
#      order (the requirement first, held open).
#   2. Two administrators accept a parceiro's last two papers at once,
#      each the other's missing one: the badge must end true.
#   3. A parceiro adds a service in a category that asks for a paper
#      while an administrator accepts its last general paper: the badge
#      must end false.
# =====================================================================
set -uo pipefail
: "${PGDATABASE:=ngueza}"

case "$PGDATABASE" in
  *test*|ngueza) ;;
  *) echo "refusing to run against '$PGDATABASE' — use a disposable database"; exit 2 ;;
esac

OWNER=91545000-0000-0000-0000-000000000001
ADMIN=91545000-0000-0000-0000-000000000009
fail=0

cleanup() {
  psql -q -v ON_ERROR_STOP=1 >/dev/null 2>&1 <<SQL
delete from document_requirements where kind like 't_g54c_%';
delete from document_kinds where slug like 't_g54c_%';
delete from services where provider_id in (select id from providers where slug = 't-g54c-service');
delete from provider_documents where provider_id in (select id from providers where slug = 't-g54c-service');
SQL
}

psql -v ON_ERROR_STOP=1 -q >/dev/null <<SQL || { echo "FAIL: fixture setup did not apply"; exit 1; }
select tests_user('$OWNER', 'dona@g54c.ao',  'provider');
select tests_user('$ADMIN', 'admin@g54c.ao', 'admin');
do \$\$
begin
  if not exists (select 1 from providers where slug = 't-g54c-service') then
    perform tests_provider('$OWNER', 'service', 'g54c');
  end if;
end \$\$;
insert into categories (slug, name, default_supplier_type)
values ('t-g54c-saude', 'Saúde g54c', 'service') on conflict (slug) do nothing;
SQL
PROVIDER=$(psql -tAc "select id from providers where slug = 't-g54c-service'")
SAUDE=$(psql -tAc "select id from categories where slug = 't-g54c-saude'")

OUT=$(mktemp -d)
trap 'rm -rf "$OUT"; cleanup' EXIT

# A verified service owes identity and NIF (the seeded general rows). Sets
# up identity and NIF with the given statuses and a fresh kind for the case.
setup() {
  cleanup
  psql -q -v ON_ERROR_STOP=1 >/dev/null <<SQL
insert into document_kinds (slug, name, sort_order) values ('t_g54c_kind', 'Papel g54c', 95);
insert into provider_documents (provider_id, kind, external_id, status) values
  ('$PROVIDER', 'identity', '$PROVIDER/bi.pdf', '$1'),
  ('$PROVIDER', 'nif',      '$PROVIDER/nif.pdf', '$2');
SQL
}
state() {
  psql -tA -F' ' -c "select documents_complete, verified_badge, array_to_string(provider_missing_kinds(id), ',')
                       from providers where id = '$PROVIDER'"
}
# An administrator session that accepts one of the parceiro's papers,
# optionally holding the transaction open.
accept() {
  psql -tA -q -v ON_ERROR_STOP=1 >"$OUT/$3" 2>&1 <<SQL
begin;
set local role authenticated;
select tests_login_as('$ADMIN') \g /dev/null
update provider_documents set status = 'accepted' where provider_id = '$PROVIDER' and kind = '$1';
select pg_sleep($2) \g /dev/null
commit;
SQL
}
require() {
  psql -tA -q -v ON_ERROR_STOP=1 >"$OUT/$3" 2>&1 <<SQL
begin;
set local role authenticated;
select tests_login_as('$ADMIN') \g /dev/null
insert into document_requirements (kind, category_id) values ('t_g54c_kind', $1);
select pg_sleep($2) \g /dev/null
commit;
SQL
}
errors() { cat "$OUT"/* 2>/dev/null | grep ERROR || true; }

# ---- 1. accepting the last paper while a requirement is added ----------------
setup accepted submitted
accept nif 2 a1 & A=$!
sleep 0.5
require null 0 b1
wait "$A"
S=$(state)
if [ "$S" = "f f t_g54c_kind" ] && [ -z "$(errors)" ]; then
  echo "PASS: last paper accepted while a requirement is added: no badge, the new kind missing"
else
  echo "FAIL: accept-then-require left '$S' (complete, badge, missing) $(errors)"; fail=1
fi
rm -f "$OUT"/*

setup accepted submitted
require null 2 b2 & B=$!
sleep 0.5
accept nif 0 a2
wait "$B"
S=$(state)
if [ "$S" = "f f t_g54c_kind" ] && [ -z "$(errors)" ]; then
  echo "PASS: a requirement added while the last paper is accepted: no badge, the new kind missing"
else
  echo "FAIL: require-then-accept left '$S' (complete, badge, missing) $(errors)"; fail=1
fi
rm -f "$OUT"/*

# ---- 2. the last two papers accepted at once ------------------------------------
setup submitted submitted
accept identity 2 a3 & A=$!
sleep 0.5
accept nif 0 a4
wait "$A"
S=$(state)
if [ "$S" = "t t " ] && [ -z "$(errors)" ]; then
  echo "PASS: the last two papers accepted at once: complete, badge shown"
else
  echo "FAIL: two acceptances at once left '$S' (complete, badge, missing) $(errors)"; fail=1
fi
rm -f "$OUT"/*

# ---- 3. a service in a category that asks for a paper, while the last paper is accepted
setup accepted submitted
psql -q -v ON_ERROR_STOP=1 >/dev/null -c \
  "insert into document_requirements (kind, category_id) values ('t_g54c_kind', '$SAUDE')"
accept nif 2 a5 & A=$!
sleep 0.5
psql -tA -q -v ON_ERROR_STOP=1 >"$OUT/s5" 2>&1 <<SQL
insert into services (provider_id, category_id, name, price_mode, price_minor)
values ('$PROVIDER', '$SAUDE', 'Consulta', 'exact', 1000000);
SQL
wait "$A"
S=$(state)
if [ "$S" = "f f t_g54c_kind" ] && [ -z "$(errors)" ]; then
  echo "PASS: a service added in a category asking for a paper while the last paper is accepted: no badge"
else
  echo "FAIL: service-then-accept left '$S' (complete, badge, missing) $(errors)"; fail=1
fi

exit "$fail"
