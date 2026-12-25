#!/usr/bin/env bash
# =====================================================================
# End-to-end test of the off-site backup (slice 70b), on this machine
# only: local Postgres databases named ngz_r2_*, a throwaway age key, and
# a local S3 target. Never a real bucket, never the live database.
#
#   ./tests/offsite-backup.sh
#   OB_TEST_S3=stub ./tests/offsite-backup.sh   # skip MinIO
#   KEEP=1 ./tests/offsite-backup.sh            # keep databases and files
#
# S3 target: OB_TEST_S3=minio uses a local `minio` binary (brew install
# minio), started on 127.0.0.1 with throwaway credentials; =stub uses
# tests/offsite-backup/aws-stub.sh, a directory standing in for the
# bucket; =auto (default) uses MinIO when the binary is there.
#
# It proves, in order:
#   1. a read-only role with BYPASSRLS and pg_read_all_data (the role
#      docs/backup-offsite.md tells the owner to create) can take the dump;
#      a role without BYPASSRLS is refused up front;
#   2. the pipeline writes only ciphertext: the file starts with the age
#      header and holds no plaintext from the database;
#   3. upload puts daily/ and, on the 1st, monthly/ objects of the right
#      size, and verifies them; a second backup compares with the first;
#   4. restore-from-r2.sh downloads, decrypts, checks sha256 and counts,
#      rebuilds from the migrations and loads: every table in the restored
#      database has exactly the source's rows;
#   5. a much smaller backup is uploaded and kept, but fails the run;
#   6. retention lists old backups in dry run and deletes only when asked;
#   7. the restore refuses a remote host, a database not named for
#      restores, a tampered file, the wrong key, and a forged dump that
#      tries to run a command;
#   8. the workflow's missing-secrets path exits 0
#      (tests/offsite-backup/missing-secrets.sh).
# =====================================================================
# `test && ok || bad` is safe here: ok() only echoes, so it cannot fail.
# shellcheck disable=SC2015
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OB="$ROOT/scripts/offsite-backup"
SRC=ngz_r2_src RESTORE=ngz_r2_restore SMALL=ngz_r2_small
ROLE=ngz_r2_backup_reader NOBYPASS=ngz_r2_no_bypass

for t in psql pg_dump age age-keygen aws gzip python3 openssl; do
  command -v "$t" >/dev/null || { echo "✗ needs $t (brew install age awscli postgresql@17)"; exit 2; }
done

work=$(mktemp -d "${TMPDIR:-/tmp}/ngz-r2-test.XXXXXX")
chmod 700 "$work"
minio_pid=""
cleanup() {
  [ -z "$minio_pid" ] || kill "$minio_pid" 2>/dev/null || true
  if [ "${KEEP:-0}" = "1" ]; then
    echo "kept: $work and databases $SRC $RESTORE $SMALL"
    return
  fi
  psql -X -q -d postgres -c "drop database if exists $SRC" -c "drop database if exists $RESTORE" \
       -c "drop database if exists $SMALL" -c "drop role if exists $ROLE" -c "drop role if exists $NOBYPASS" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT

fails=0
step() { echo; echo "── $*"; }
ok() { echo "  ✓ $*"; }
bad() { echo "  ✗ $*"; fails=$((fails + 1)); }
expect_fail() {  # description, pattern the error must contain, command...
  local desc="$1" pat="$2"; shift 2
  local out rc=0
  out=$("$@" 2>&1) || rc=$?
  if [ "$rc" = "0" ]; then bad "$desc: it succeeded"; return; fi
  if grep -q -- "$pat" <<< "$out"; then ok "$desc"; else bad "$desc: wrong error"; tail -5 <<< "$out" | sed 's/^/      /'; fi
}

# ---- databases ------------------------------------------------------------
step "seeding $SRC (reference and demo data) and $SMALL (empty)"
PGDATABASE=$SRC WITH_REFERENCE=1 WITH_DEMO=1 "$ROOT/scripts/db-reset.sh" > "$work/reset-src.log" 2>&1 \
  || { tail -20 "$work/reset-src.log"; exit 1; }
PGDATABASE=$SMALL WITH_REFERENCE=0 WITH_DEMO=0 "$ROOT/scripts/db-reset.sh" > "$work/reset-small.log" 2>&1 \
  || { tail -20 "$work/reset-small.log"; exit 1; }
psql -X -q -d postgres -c "drop database if exists $RESTORE" >/dev/null 2>&1
ok "seeded ($RESTORE dropped, so step 4 starts from nothing)"

# The role docs/backup-offsite.md has the owner create, under a test name.
pw=$(openssl rand -hex 24)
nopw=$(openssl rand -hex 24)
psql -X -q -d postgres -v ON_ERROR_STOP=1 -v pw="$pw" -v nopw="$nopw" <<SQL >/dev/null
drop role if exists $ROLE;
create role $ROLE login password :'pw' bypassrls connection limit 2;
grant pg_read_all_data to $ROLE;
alter role $ROLE set default_transaction_read_only = on;
drop role if exists $NOBYPASS;
create role $NOBYPASS login password :'nopw';
grant pg_read_all_data to $NOBYPASS;
SQL
host="${PGHOST:-localhost}"
case "$host" in /*) host=localhost ;; esac
port="${PGPORT:-5432}"
src_url="postgresql://$ROLE:$pw@$host:$port/$SRC"
small_url="postgresql://$ROLE:$pw@$host:$port/$SMALL"
nobypass_url="postgresql://$NOBYPASS:$nopw@$host:$port/$SRC"

# ---- key ------------------------------------------------------------------
# Classic X25519, as the owner is told to make (the runner's age is 1.1).
age-keygen -pq=false -o "$work/identity.txt" 2>/dev/null
recipient=$(age-keygen -y "$work/identity.txt")
age-keygen -pq=false -o "$work/other-identity.txt" 2>/dev/null

# ---- S3 target ------------------------------------------------------------
mode="${OB_TEST_S3:-auto}"
if [ "$mode" = "auto" ]; then
  if command -v minio >/dev/null; then mode=minio; else mode=stub; fi
fi
export R2_BUCKET=ngz-r2-test
unset R2_ACCOUNT_ID
if [ "$mode" = "minio" ]; then
  step "starting a local MinIO (127.0.0.1 only, throwaway credentials)"
  mport=$(python3 -I -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')
  cport=$(python3 -I -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')
  R2_ACCESS_KEY_ID="ngzr2$(openssl rand -hex 6)"
  R2_SECRET_ACCESS_KEY="$(openssl rand -hex 20)"
  export R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY
  mkdir -p "$work/minio"
  MINIO_ROOT_USER="$R2_ACCESS_KEY_ID" MINIO_ROOT_PASSWORD="$R2_SECRET_ACCESS_KEY" MINIO_BROWSER=off \
    minio server --quiet --address "127.0.0.1:$mport" --console-address "127.0.0.1:$cport" "$work/minio" \
    > "$work/minio.log" 2>&1 &
  minio_pid=$!
  for _ in $(seq 60); do
    curl -fsS "http://127.0.0.1:$mport/minio/health/live" >/dev/null 2>&1 && break
    sleep 0.5
  done
  curl -fsS "http://127.0.0.1:$mport/minio/health/live" >/dev/null || { tail "$work/minio.log"; exit 1; }
  export OB_S3_ENDPOINT="http://127.0.0.1:$mport"
  AWS_ACCESS_KEY_ID="$R2_ACCESS_KEY_ID" AWS_SECRET_ACCESS_KEY="$R2_SECRET_ACCESS_KEY" AWS_DEFAULT_REGION=us-east-1 \
  AWS_CONFIG_FILE=/dev/null AWS_SHARED_CREDENTIALS_FILE=/dev/null \
    aws --endpoint-url "$OB_S3_ENDPOINT" s3api create-bucket --bucket "$R2_BUCKET" >/dev/null
  ok "MinIO on 127.0.0.1:$mport, bucket created"
else
  step "using the stubbed upload (no MinIO)"
  mkdir -p "$work/stub-bin" "$work/stub-s3/$R2_BUCKET"
  cp "$ROOT/tests/offsite-backup/aws-stub.sh" "$work/stub-bin/aws"
  chmod +x "$work/stub-bin/aws"
  export PATH="$work/stub-bin:$PATH"
  export OB_STUB_S3_DIR="$work/stub-s3"
  export OB_S3_ENDPOINT="stub://local"
  export R2_ACCESS_KEY_ID=stub R2_SECRET_ACCESS_KEY=stub
  ok "stub bucket in $work/stub-s3"
fi

# A read-only listing, the same way the scripts reach the bucket.
# shellcheck source=scripts/offsite-backup/lib.sh
s3keys() { # shellcheck source=scripts/offsite-backup/lib.sh
( . "$OB/lib.sh"; ob_s3_setup; ob_s3_list_keys "$1" ); }

# ---- 1. dump ----------------------------------------------------------------
day1=$(date -u +%Y-%m-01T03:15:07Z)
today=$(date -u +%Y-%m-%dT03:16:09Z)
step "1. dump as the read-only BYPASSRLS role"
expect_fail "a role without BYPASSRLS is refused before dumping" "cannot bypass row-level security" \
  env BACKUP_DATABASE_URL="$nobypass_url" BACKUP_AGE_RECIPIENT="$recipient" OB_OUT_DIR="$work/nobypass" "$OB/dump.sh"
[ ! -e "$work/nobypass" ] || [ -z "$(ls -A "$work/nobypass")" ] && ok "and it left no file" || bad "a file was left"

out=$(BACKUP_DATABASE_URL="$src_url" BACKUP_AGE_RECIPIENT="$recipient" OB_OUT_DIR="$work/a" OB_NOW="$day1" "$OB/dump.sh" 2>&1) \
  || { echo "$out"; bad "dump failed"; exit 1; }
grep -q "$pw" <<< "$out" && bad "the dump printed the password" || ok "dump ran and printed no password"
a_file=$(sed -n 's/^file=//p' <<< "$out"); a_manifest=$(sed -n 's/^manifest=//p' <<< "$out")
a_daily=$(sed -n 's/^daily_key=//p' <<< "$out"); a_monthly=$(sed -n 's/^monthly_key=//p' <<< "$out")
[ -n "$a_monthly" ] && ok "the 1st of the month gets a monthly key" || bad "no monthly key on the 1st"

# ---- 2. ciphertext only -----------------------------------------------------
step "2. only ciphertext on disk"
[ "$(head -c 21 "$a_file")" = "age-encryption.org/v1" ] && ok "starts with the age header" || bad "no age header"
plain_hits=0
for needle in "COPY public" "Salão" "Talatona" "@example" "INSERT"; do
  if LC_ALL=C grep -aqF "$needle" "$a_file"; then plain_hits=$((plain_hits + 1)); fi
done
[ "$plain_hits" = "0" ] && ok "no plaintext from the database in the file" || bad "$plain_hits plaintext marker(s) in the file"
if [ -n "$(find "$work/a" -type f ! -name '*.age' ! -name '*.manifest.json')" ]; then bad "another file was written"; else ok "nothing else written"; fi
python3 -I -c 'import json, sys; m = json.load(open(sys.argv[1])); assert m["tables"]["public.profiles"] > 0 and m["tables"]["auth.users"] > 0' "$a_manifest" \
  && ok "manifest counts public.profiles and auth.users" || bad "manifest lacks profiles or auth.users"
grep -q "$recipient" "$a_manifest" && bad "manifest holds the full public key" || ok "manifest holds a fingerprint of the key, not the key"

# ---- 3. upload --------------------------------------------------------------
step "3. upload and verify ($mode)"
OB_FILE="$a_file" OB_MANIFEST="$a_manifest" OB_DAILY_KEY="$a_daily" OB_MONTHLY_KEY="$a_monthly" \
  "$OB/upload.sh" > "$work/up-a.log" 2>&1 && ok "first upload verified" || { cat "$work/up-a.log"; bad "first upload failed"; }
keys=$(s3keys "")
absent=0
for k in "$a_daily" "$a_daily.manifest.json" "$a_monthly" "$a_monthly.manifest.json"; do
  grep -qxF "$k" <<< "$keys" || { echo "      missing $k"; absent=$((absent + 1)); }
done
[ "$absent" = "0" ] && ok "daily and monthly objects present" || bad "$absent object(s) missing"

out=$(BACKUP_DATABASE_URL="$src_url" BACKUP_AGE_RECIPIENT="$recipient" OB_OUT_DIR="$work/b" OB_NOW="$today" "$OB/dump.sh" 2>&1) \
  || { echo "$out"; bad "second dump failed"; exit 1; }
b_file=$(sed -n 's/^file=//p' <<< "$out"); b_manifest=$(sed -n 's/^manifest=//p' <<< "$out")
b_daily=$(sed -n 's/^daily_key=//p' <<< "$out"); b_monthly=$(sed -n 's/^monthly_key=//p' <<< "$out")
OB_FILE="$b_file" OB_MANIFEST="$b_manifest" OB_DAILY_KEY="$b_daily" OB_MONTHLY_KEY="$b_monthly" \
  "$OB/upload.sh" > "$work/up-b.log" 2>&1 && ok "second upload verified" || { cat "$work/up-b.log"; bad "second upload failed"; }
grep -q "previous backup: daily/" "$work/up-b.log" && ok "and compared with the previous backup" || bad "previous backup not found"

# ---- 4. restore -------------------------------------------------------------
step "4. restore from the bucket into $RESTORE"
if RESTORE_DATABASE_URL="postgresql://$host:$port/$RESTORE" \
   "$OB/restore-from-r2.sh" --identity "$work/identity.txt" --object "$b_daily" > "$work/restore.log" 2>&1; then
  ok "restore-from-r2.sh succeeded"
else
  cat "$work/restore.log"; bad "restore failed"
fi
grep -q "$pw" "$work/restore.log" && bad "restore printed a credential" || ok "restore printed no credential"
mismatch=0 n=0
while read -r t _; do
  a=$(psql -X -At -d "$SRC" -c "select count(*) from $t")
  b=$(psql -X -At -d "$RESTORE" -c "select count(*) from $t")
  n=$((n + 1))
  if [ "$a" != "$b" ]; then echo "      $t: source $a, restored $b"; mismatch=$((mismatch + 1)); fi
done < <(python3 -I -c 'import json, sys; [print(t, n) for t, n in json.load(open(sys.argv[1]))["tables"].items()]' "$b_manifest")
[ "$mismatch" = "0" ] && ok "all $n tables: restored rows = source rows" || bad "$mismatch table(s) differ"
# Contents, not only counts: one checksum over every public table.
sum() {
  psql -X -At -d "$1" -c "
    select md5(string_agg(t || ':' || h, ',' order by t)) from (
      select c.relname as t,
             (xpath('/row/h/text()', query_to_xml(format('select md5(coalesce(string_agg(x::text, %L order by x::text), %L)) as h from public.%I x', '|', '', c.relname), false, true, '')))[1]::text as h
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relkind = 'r') s"
}
[ "$(sum "$SRC")" = "$(sum "$RESTORE")" ] && ok "every public table's contents identical" || bad "contents differ"
seqs=0 seq_bad=0
for s in $(psql -X -At -d "$SRC" -c "select quote_ident(sequencename) from pg_sequences where schemaname = 'public'"); do
  seqs=$((seqs + 1))
  [ "$(psql -X -At -d "$SRC" -c "select last_value from public.$s")" = "$(psql -X -At -d "$RESTORE" -c "select last_value from public.$s" 2>/dev/null)" ] \
    || { echo "      sequence $s differs"; seq_bad=$((seq_bad + 1)); }
done
[ "$seqs" -gt 0 ] && [ "$seq_bad" = "0" ] && ok "all $seqs sequences resume where the source left them" || bad "$seq_bad of $seqs sequences differ"

# ---- 5. suspiciously small --------------------------------------------------
step "5. a much smaller backup fails the run but is kept"
out=$(BACKUP_DATABASE_URL="$small_url" BACKUP_AGE_RECIPIENT="$recipient" OB_OUT_DIR="$work/c" \
      OB_NOW="$(date -u +%Y-%m-%dT03:17:11Z)" OB_REQUIRED_TABLES="public.profiles auth.users" "$OB/dump.sh" 2>&1) \
  || { echo "$out"; bad "small dump failed"; exit 1; }
c_file=$(sed -n 's/^file=//p' <<< "$out"); c_manifest=$(sed -n 's/^manifest=//p' <<< "$out")
c_daily=$(sed -n 's/^daily_key=//p' <<< "$out")
expect_fail "upload of a backup far smaller than the previous one fails" "suspiciously small" \
  env OB_FILE="$c_file" OB_MANIFEST="$c_manifest" OB_DAILY_KEY="$c_daily" OB_MONTHLY_KEY="" "$OB/upload.sh"
grep -qxF "$c_daily" <<< "$(s3keys daily/)" && ok "and the small backup is still kept" || bad "the small backup was not kept"

# ---- 6. retention -----------------------------------------------------------
step "6. retention: dry run by default"
old_d="daily/2020/01/01/ngueza-20200101T031500Z.sql.gz.age"
old_m="monthly/2020/01/ngueza-20200101T031500Z.sql.gz.age"
# shellcheck source=scripts/offsite-backup/lib.sh
( . "$OB/lib.sh"; ob_s3_setup
  for k in "$old_d" "$old_m"; do
    # shellcheck disable=SC2153  # OB_BUCKET is set by ob_s3_setup
    ob_s3 cp "$a_file" "s3://$OB_BUCKET/$k" --only-show-errors
    ob_s3 cp "$a_manifest" "s3://$OB_BUCKET/$k.manifest.json" --only-show-errors
  done )
out=$(OB_KEEP_MIN_DAILY=1 "$OB/prune.sh" 2>&1)
grep -q "would delete  $old_d" <<< "$out" && grep -q "would delete  $old_m" <<< "$out" && ok "lists the two old backups" || { echo "$out"; bad "dry run did not list them"; }
grep -qxF "$old_d" <<< "$(s3keys daily/)" && ok "and deletes nothing" || bad "dry run deleted something"
grep -q "would delete  $b_daily" <<< "$out" && bad "would delete a recent backup" || ok "recent backups not listed"
OB_KEEP_MIN_DAILY=1 OB_PRUNE_APPLY=1 "$OB/prune.sh" > "$work/prune.log" 2>&1 || { cat "$work/prune.log"; bad "prune failed"; }
left=$(s3keys "")
if grep -qF "2020/01" <<< "$left"; then bad "old backups remain after apply"; else ok "apply deletes them and their manifests"; fi
grep -qxF "$b_daily" <<< "$left" && grep -qxF "$a_monthly" <<< "$left" && ok "recent daily and monthly kept" || bad "a recent backup was deleted"

# ---- 7. restore guards ------------------------------------------------------
step "7. restore guards"
expect_fail "refuses a remote host" "must be on this machine" \
  "$OB/restore-from-r2.sh" --identity "$work/identity.txt" --file "$b_file" --target "postgresql://u:p@db.example.invalid:5432/ngueza_restore"
expect_fail "refuses a local database not named for restores" "must be on this machine" \
  "$OB/restore-from-r2.sh" --identity "$work/identity.txt" --file "$b_file" --target "postgresql://$host:$port/$SRC"
[ "$(psql -X -At -d "$SRC" -c "select count(*) from public.profiles")" != "0" ] && ok "and $SRC was left untouched" || bad "$SRC was changed"

cp "$b_file" "$work/tampered.age"; cp "$b_manifest" "$work/tampered.age.manifest.json"
printf 'x' | dd of="$work/tampered.age" bs=1 seek=200 conv=notrunc 2>/dev/null
expect_fail "refuses a tampered file" "sha256 mismatch" \
  "$OB/restore-from-r2.sh" --identity "$work/identity.txt" --file "$work/tampered.age" --target "postgresql://$host:$port/$RESTORE"
expect_fail "refuses the wrong key" "wrong identity file" \
  "$OB/restore-from-r2.sh" --identity "$work/other-identity.txt" --file "$b_file" --target "postgresql://$host:$port/$RESTORE"

# A forged backup, encrypted to the right key with a matching manifest:
# a psql meta-command, then COPY ... TO PROGRAM.
for forged in '\! touch FORGED_MARKER' "COPY public.profiles (id) TO PROGRAM 'touch FORGED_MARKER';"; do
  printf 'SET statement_timeout = 0;\nCOPY public.profiles (id) FROM stdin;\n\\.\n%s\n' "$forged" | gzip -n | age -r "$recipient" 2>/dev/null > "$work/forged.age"
  OB_F="$work/forged.age" OB_SHA="$( (sha256sum "$work/forged.age" 2>/dev/null || shasum -a 256 "$work/forged.age") | awk '{print $1}')" python3 -I -c '
import json, os
f = os.environ["OB_F"]
json.dump({"format": "ngueza-offsite-backup/1", "bytes": os.path.getsize(f), "sha256": os.environ["OB_SHA"],
           "repository": {"latest_migration": "x"}, "tables": {"public.profiles": 0}}, open(f + ".manifest.json", "w"))'
  expect_fail "refuses a forged dump ($(cut -c1-24 <<< "$forged")...)" "not something pg_dump writes" \
    "$OB/restore-from-r2.sh" --identity "$work/identity.txt" --file "$work/forged.age" --target "postgresql://$host:$port/$RESTORE"
done
if [ -n "$(find "$ROOT" "$work" "$PWD" -maxdepth 2 -name FORGED_MARKER 2>/dev/null)" ]; then bad "the forged command ran"; else ok "the forged commands never ran"; fi

# ---- 8. missing secrets -----------------------------------------------------
step "8. the workflow's missing-secrets path"
"$ROOT/tests/offsite-backup/missing-secrets.sh" > "$work/missing.log" 2>&1 && ok "exits 0 with a notice (tests/offsite-backup/missing-secrets.sh)" \
  || { cat "$work/missing.log"; bad "missing-secrets test failed"; }

echo
if [ "$fails" -gt 0 ]; then echo "✗ $fails check(s) failed"; exit 1; fi
echo "✓ off-site backup end to end ($mode): all checks passed"
