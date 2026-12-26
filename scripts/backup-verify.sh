#!/usr/bin/env bash
# =====================================================================
# Prove a restored database is whole (slice 70a). Fails loudly: every
# check runs, every failure is listed, and the exit status is non-zero
# if any failed.
#
#   scripts/backup-verify.sh TARGET_URL [options]
#
#   --dump FILE          the backup it was restored from: every table must
#                        hold exactly the rows the backup holds
#   --compare-url URL    the database the backup was taken from: same rows
#                        (count and checksum of every table) and the same
#                        catalogue (constraints, triggers, policies,
#                        indexes, functions, grants). Reads every row, so
#                        for the drill's seeded databases, not a live one
#   --sql-tests "A B"    run tests/sql/A.sql, tests/sql/B.sql against the
#                        target (local only: they need the auth shim's
#                        tests_user). Each rolls back what it writes
#   --functional         run scripts/verify-remote.sh against the target
#                        (rolls back everything it touches)
#   --strict-auth        fail, rather than warn, when public rows point at
#                        auth.users rows the target does not have
#
# It ends with what to REVIEW before the app (and so its cron jobs) runs
# against the restored database: notifications waiting to go out, some
# of which may already have been sent after the backup was taken, and
# deadlines that passed while the site was down. Those are listed, not
# failed: deciding about them is a person's job (docs/backup-restore.md).
#
# Read-only apart from --sql-tests and --functional, which roll back.
# No URL is printed.
# =====================================================================
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=scripts/backup-lib.sh
. "$ROOT/scripts/backup-lib.sh"

usage() {
  echo "usage: $0 TARGET_URL [--dump FILE] [--compare-url URL] [--sql-tests \"A B\"] [--functional] [--strict-auth]" >&2
  exit 2
}

[ $# -ge 1 ] || usage
target="$1"; shift
dump="" compare="" sql_tests="" functional=0 strict_auth=0
while [ $# -gt 0 ]; do
  case "$1" in
    --dump) [ $# -ge 2 ] || usage; dump="$2"; shift 2 ;;
    --compare-url) [ $# -ge 2 ] || usage; compare="$2"; shift 2 ;;
    --sql-tests) [ $# -ge 2 ] || usage; sql_tests="$2"; shift 2 ;;
    --functional) functional=1; shift ;;
    --strict-auth) strict_auth=1; shift ;;
    *) usage ;;
  esac
done

backup_require_tools psql pg_restore
where=$(backup_describe "$target") || exit 1
echo "→ verifying $where"

failures=0
pass() { echo "   PASS: $*"; }
fail() {
  failures=$((failures + 1))
  [ "${GITHUB_ACTIONS:-}" = "true" ] && echo "::error::restore verification: $1"
  echo "   FAIL: $1"
  [ -n "${2:-}" ] && printf '%s\n' "$2" | head -30 | backup_scrub "$target" | backup_scrub "$compare" | sed 's/^/         /'
  return 0
}

# Run a query whose rows are problems; no rows means the check passed.
check() {
  local label="$1" sql="$2" out
  if ! out=$(backup_psql "$target" -c "$sql" 2>&1); then
    fail "$label (the check itself failed)" "$out"
  elif [ -n "$out" ]; then
    fail "$label" "$out"
  else
    pass "$label"
  fi
}

# ---- structure ---------------------------------------------------------
echo "── structure"

check "row-level security is on for every table" "
  select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relrowsecurity
   order by 1"

check "the functions everything else depends on exist" "
  select f from unnest(array['is_admin', 'owns_provider', 'resource_is_free',
                             'handle_new_auth_user', 'admin_provider_health',
                             'review_display_name', 'bookings_enforce_concurrency',
                             'bookings_guard_transition', 'bookings_write_event']) f
   where not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                      where n.nspname = 'public' and p.proname = f)"

check "the double-booking constraint and the concurrency trigger exist" "
  select 'missing: bookings_no_double_booking'
   where not exists (select 1 from pg_constraint
                      where conname = 'bookings_no_double_booking' and conrelid = 'public.bookings'::regclass)
  union all
  select 'missing: bookings_enforce_concurrency'
   where not exists (select 1 from pg_trigger
                      where tgname = 'bookings_enforce_concurrency' and tgrelid = 'public.bookings'::regclass)"

# A load with triggers disabled turns them back on as it ends. If it
# stopped half way, they would stay off, and nothing else would notice.
check "no trigger was left disabled by the load" "
  select c.relname || '.' || t.tgname || ' (' || t.tgenabled::text || ')'
    from pg_trigger t join pg_class c on c.oid = t.tgrelid
    join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and t.tgenabled = 'D'
   order by 1"

# Foreign keys are triggers, so the load did not enforce them. Prove
# every one now, column by column.
fk_sql() {
  # $1: 'public' for references inside public, 'other' for the rest.
  cat <<SQL
do \$\$
declare r record; v_n bigint; v_join text; v_null text;
begin
  for r in
    select c.conname, c.conrelid::regclass as child, c.confrelid::regclass as parent,
           c.conkey, c.confkey, c.conrelid, c.confrelid
      from pg_constraint c
      join pg_class ch on ch.oid = c.conrelid join pg_namespace chn on chn.oid = ch.relnamespace
      join pg_class pa on pa.oid = c.confrelid join pg_namespace pan on pan.oid = pa.relnamespace
     where c.contype = 'f' and chn.nspname = 'public'
       and ((pan.nspname = 'public') = ('$1' = 'public'))
     order by 1
  loop
    select string_agg(format('p.%I = x.%I', pa.attname, ca.attname), ' and '),
           string_agg(format('x.%I is not null', ca.attname), ' and ')
      into v_join, v_null
      from unnest(r.conkey, r.confkey) as k(ck, pk)
      join pg_attribute ca on ca.attrelid = r.conrelid and ca.attnum = k.ck
      join pg_attribute pa on pa.attrelid = r.confrelid and pa.attnum = k.pk;
    execute format('select count(*) from %s x where %s and not exists (select 1 from %s p where %s)',
                   r.child, v_null, r.parent, v_join) into v_n;
    if v_n > 0 then
      raise notice '%', format('%s: %s rows of %s point at no row of %s', r.conname, v_n, r.child, r.parent);
    end if;
  end loop;
end \$\$;
SQL
}

fk_check() {
  local scope="$1" out
  out=$(PGCONNECT_TIMEOUT="${PGCONNECT_TIMEOUT:-15}" psql "$target" -X -q -At -v ON_ERROR_STOP=1 -c "$(fk_sql "$scope")" 2>&1)
  local rc=$?
  out=$(printf '%s\n' "$out" | sed -n 's/^.*NOTICE:  //p')
  if [ $rc -ne 0 ]; then
    echo "(the check itself failed)"
    return 1
  fi
  printf '%s' "$out"
}

if out=$(fk_check public); then
  if [ -z "$out" ]; then pass "every foreign key inside public holds"
  else fail "foreign keys inside public are broken" "$out"; fi
else
  fail "foreign keys inside public (the check itself failed)"
fi

# The backup is schema public only (docs/backup-restore.md): profiles
# point at auth.users, which a project-loss restore does not bring back.
if out=$(fk_check other); then
  if [ -z "$out" ]; then
    pass "every reference from public to auth holds"
  elif [ "$strict_auth" = "1" ]; then
    fail "public rows point at auth rows this database does not have" "$out"
  else
    backup_warn "public rows point at auth rows this database does not have (the backup holds no auth schema; see docs/backup-restore.md):"
    printf '%s\n' "$out" | sed 's/^/         /'
  fi
else
  fail "references from public to auth (the check itself failed)"
fi

# A sequence behind its column hands out an id that already exists: the
# first insert after the restore fails with a duplicate key.
check "every sequence resumes past the rows it numbered" "
  with owned as (
    select s.oid::regclass as seq, c.oid::regclass as tbl, a.attname as col
      from pg_class s
      join pg_depend d on d.objid = s.oid and d.classid = 'pg_class'::regclass
                      and d.refclassid = 'pg_class'::regclass and d.deptype in ('a', 'i')
      join pg_class c on c.oid = d.refobjid
      join pg_namespace n on n.oid = c.relnamespace
      join pg_attribute a on a.attrelid = c.oid and a.attnum = d.refobjsubid
     where s.relkind = 'S' and n.nspname = 'public'
  ), state as (
    select o.*, (xpath('//row/m/text()',
                 query_to_xml(format('select max(%I) as m from %s', o.col, o.tbl), false, false, '')))[1]::text::bigint as max_id,
                (xpath('//row/v/text()',
                 query_to_xml(format('select case when is_called then last_value else last_value - 1 end as v from %s', o.seq),
                              false, false, '')))[1]::text::bigint as used
      from owned o
  )
  select format('%s: %s.%s reaches %s but the sequence is at %s', seq, tbl, col, max_id, used)
    from state where max_id is not null and max_id > used
   order by 1"

nv=$(backup_psql "$target" -c "
  select string_agg(conrelid::regclass || '.' || conname, ', ' order by 1)
    from pg_constraint c join pg_namespace n on n.oid = c.connamespace
   where n.nspname = 'public' and not convalidated" 2>/dev/null)
[ -z "$nv" ] || echo "   note: added NOT VALID by their migrations, as on every database: $nv"

# ---- rows, against the backup itself -----------------------------------
if [ -n "$dump" ]; then
  echo "── rows, against the backup"
  if [ ! -r "$dump" ]; then
    fail "cannot read $dump"
  else
    expected=$(backup_dump_counts "$dump")
    actual=$(backup_row_counts "$target")
    diffs=$(LC_ALL=C join -a1 -e MISSING -o 0,1.2,2.2 <(printf '%s\n' "$expected") <(printf '%s\n' "$actual") \
            | awk '$2 != $3 { printf "%s: backup %s, restored %s\n", $1, $2, $3 }')
    total=$(printf '%s\n' "$expected" | awk '{s += $2} END {print s + 0}')
    tables=$(printf '%s\n' "$expected" | grep -c . || true)
    if [ -z "$diffs" ]; then
      pass "all $tables tables hold the backup's $total rows"
    else
      fail "row counts differ from the backup" "$diffs"
    fi
    empty=$(printf '%s\n' "$expected" | awk '$2 == 0 { printf "%s ", $1 }')
    [ -z "$empty" ] || echo "   note: empty in the backup, so not proven by it: $empty"
  fi
fi

# ---- rows and catalogue, against the source ----------------------------
catalogue() {
  backup_psql "$1" -F ' | ' -c "
   select kind, name, regexp_replace(def, '\s+', ' ', 'g') from (
    select 'table' as kind, c.relname::text as name, c.relkind::text || ' rls=' || c.relrowsecurity || ' acl=' || coalesce(c.relacl::text, '') as def
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'S')
    union all
    select 'constraint', conrelid::regclass || '.' || conname, pg_get_constraintdef(c.oid) || ' valid=' || convalidated
      from pg_constraint c join pg_namespace n on n.oid = c.connamespace where n.nspname = 'public'
    union all
    select 'trigger', t.tgrelid::regclass || '.' || t.tgname, pg_get_triggerdef(t.oid) || ' enabled=' || t.tgenabled::text
      from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and not t.tgisinternal
    union all
    select 'policy', tablename || '.' || policyname,
           cmd || ' ' || array_to_string(roles, ',') || ' ' || coalesce(qual, '') || ' ' || coalesce(with_check, '')
      from pg_policies where schemaname = 'public'
    union all
    select 'index', indexname, indexdef from pg_indexes where schemaname = 'public'
    union all
    select 'function', p.oid::regprocedure::text,
           md5(p.prosrc) || ' secdef=' || p.prosecdef || ' config=' || coalesce(p.proconfig::text, '')
           || ' acl=' || coalesce(p.proacl::text, '')
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'
   ) x" | LC_ALL=C sort
}

if [ -n "$compare" ]; then
  src_where=$(backup_describe "$compare") || exit 1
  echo "── rows and catalogue, against $src_where"
  if ! src_rows=$(backup_row_checksums "$compare" 2>&1) || ! dst_rows=$(backup_row_checksums "$target" 2>&1); then
    fail "could not checksum the rows" "$src_rows${dst_rows:+
$dst_rows}"
  elif [ "$src_rows" = "$dst_rows" ]; then
    pass "every table's rows are identical to the source ($(printf '%s\n' "$src_rows" | grep -c .) tables, checksummed)"
  else
    fail "rows differ from the source (table rows md5)" \
      "$(diff <(printf '%s\n' "$src_rows") <(printf '%s\n' "$dst_rows") | grep '^[<>]' | sed 's/^</source  /; s/^>/restored/')"
  fi
  if ! src_cat=$(catalogue "$compare" 2>&1) || ! dst_cat=$(catalogue "$target" 2>&1); then
    fail "could not read the catalogue" "$src_cat${dst_cat:+
$dst_cat}"
  elif [ "$src_cat" = "$dst_cat" ]; then
    pass "constraints, triggers, policies, indexes, functions and grants match the source ($(printf '%s\n' "$dst_cat" | grep -c .) objects)"
  else
    fail "the catalogue differs from the source" \
      "$(diff <(printf '%s\n' "$src_cat") <(printf '%s\n' "$dst_cat") | grep '^[<>]' | cut -c1-200 | sed 's/^</source  /; s/^>/restored/')"
  fi
fi

# ---- behaviour: assertions from tests/sql ------------------------------
if [ -n "$sql_tests" ]; then
  echo "── assertions from tests/sql, on the restored rows"
  has_shim=$(backup_psql "$target" -c "select exists (select 1 from pg_proc where proname = 'tests_user')" 2>/dev/null)
  if [ "$has_shim" != "t" ]; then
    fail "tests/sql needs the auth shim's tests_user(); restore with --local-bootstrap (local databases only)"
  else
    for t in $sql_tests; do
      f="$ROOT/tests/sql/$t.sql"
      if [ ! -r "$f" ]; then fail "tests/sql/$t.sql does not exist"; continue; fi
      if out=$(PGCONNECT_TIMEOUT="${PGCONNECT_TIMEOUT:-15}" psql "$target" -X -q -v ON_ERROR_STOP=1 -f "$f" 2>&1); then
        pass "$t ($(printf '%s\n' "$out" | grep -c 'NOTICE:  PASS') assertions)"
      else
        fail "$t" "$(printf '%s\n' "$out" | grep -E 'ERROR|FAIL' | head -5)"
      fi
    done
  fi
fi

# ---- behaviour: the post-deploy suite ----------------------------------
if [ "$functional" = "1" ]; then
  echo "── scripts/verify-remote.sh, on the restored database"
  if out=$(DATABASE_URL="$target" "$ROOT/scripts/verify-remote.sh" 2>&1); then
    printf '%s\n' "$out" | sed -n 's/^.*NOTICE:  /   /p'
  else
    fail "scripts/verify-remote.sh" "$(printf '%s\n' "$out" | grep -E 'ERROR|FAIL' | head -5)"
  fi
fi

# ---- before the app runs against it ------------------------------------
# A backup brings back the outbox as it was: rows sent after it was taken
# are 'pending' again. The cron jobs act on whatever database the app
# points at, at their next tick. Listed for a person to decide on.
echo "── to review before the app runs against this database (not failures)"
review() {
  # $1: a query returning "<count>|<detail>"; $2: the sentence, with %n and %d
  local row n d
  row=$(backup_psql "$target" -c "$1" 2>/dev/null) || { echo "   note: could not read: $2"; return 0; }
  n=${row%%|*}; d=${row#*|}
  if [ -n "$n" ] && [ "$n" != "0" ]; then
    printf '   REVIEW: %s\n' "$(printf '%s' "$2" | sed "s|%n|$n|; s|%d|$d|")"
  fi
}
review "select count(*) || '|' || coalesce(to_char(min(created_at) at time zone 'Africa/Luanda', 'YYYY-MM-DD HH24:MI'), '')
          from public.notification_outbox where status in ('pending', 'sending')" \
  "%n notification(s) in notification_outbox are waiting to go out (the oldest from %d, Luanda). Any sent after the backup was taken goes out again when the notify job runs against this database: check the mail provider's log first (docs/backup-restore.md, step 7)"
review "select count(*) || '|' || coalesce(to_char(min(expires_at) at time zone 'Africa/Luanda', 'YYYY-MM-DD HH24:MI'), '')
          from public.bookings where expires_at < now() and status in ('requested', 'accepted', 'awaiting_payment')" \
  "%n booking(s) passed their response or payment deadline (the earliest %d, Luanda): the expire job expires them on its first run, and queues their notifications"
review "select count(*) || '|' || coalesce(to_char(min(expires_at) at time zone 'Africa/Luanda', 'YYYY-MM-DD HH24:MI'), '')
          from public.quote_requests where status = 'open' and expires_at < now()" \
  "%n open quote request(s) passed their deadline (the earliest %d, Luanda): the expire job closes them on its first run"
if [ -n "$dump" ] && [ -r "$dump.meta" ]; then
  echo "   note: the backup was taken at $(backup_meta_get "$dump.meta" taken_at), at migration $(backup_meta_get "$dump.meta" migration_level): everything written after that is not here"
fi

echo
if [ "$failures" -gt 0 ]; then
  backup_fail "the restore is NOT proven: $failures check(s) failed"
fi
echo "✓ the restore is proven"
