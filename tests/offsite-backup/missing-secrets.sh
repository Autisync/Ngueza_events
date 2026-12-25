#!/usr/bin/env bash
# =====================================================================
# The off-site backup workflow stays green before the owner sets it up,
# and fails loudly once a setup is broken (slice 70b). No network, no
# database, no secret: CI runs this.
#
#   1. scripts/offsite-backup/check-config.sh exits 0 with a ::notice::
#      and configured=false when NO setting is present;
#   2. it fails (exit 1, ::error::) when some are present and others are
#      not, or when the public key is malformed (the whole age-keygen line,
#      a trailing space), naming what to fix and never printing a value;
#   3. it refuses (exit 1) an age PRIVATE key where the public key goes;
#   4. in .github/workflows/offsite-backup.yml, every step of the backup
#      job after the check runs only when configured == 'true', except the
#      clean-up step, which needs no secret; the public key is read from
#      secrets, never vars, as vars are printed unmasked in the run log;
#   5. a malformed BACKUP_DATABASE_URL is reported without any part of it
#      (lib.sh, ob_pg_env_from_url).
# =====================================================================
# `test && ok || bad` is safe here: ok() only echoes, so it cannot fail.
# shellcheck disable=SC2015
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
CHECK="$ROOT/scripts/offsite-backup/check-config.sh"
WF="$ROOT/.github/workflows/offsite-backup.yml"
fails=0
ok() { echo "  ✓ $*"; }
bad() { echo "  ✗ $*"; fails=$((fails + 1)); }

# A syntactically valid classic age public key (bech32 alphabet), not a
# real key: nothing is encrypted to it.
PUB="age1$(printf 'q%.0s' $(seq 58))"
run() { env -i PATH="$PATH" HOME="${HOME:-/tmp}" "$@" bash "$CHECK" 2>&1; }

echo "→ nothing set"
out=$(run) && rc=0 || rc=$?
[ "$rc" = "0" ] && ok "exits 0" || bad "exit $rc"
grep -q '^::notice ' <<< "$out" && ok "prints a ::notice::" || bad "no notice"
grep -q '^configured=false$' <<< "$out" && ok "configured=false" || bad "configured not false"
unnamed=0
for v in BACKUP_DATABASE_URL R2_ACCOUNT_ID R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY R2_BUCKET BACKUP_AGE_RECIPIENT; do
  grep -q "$v" <<< "$out" || { bad "does not name $v"; unnamed=1; }
done
[ "$unnamed" = "1" ] || ok "names all six settings"

echo "→ one missing after setup (a deleted secret): the run fails, values never printed"
out=$(run BACKUP_DATABASE_URL='postgresql://u:SeKrEt-pw@h:5432/postgres' R2_ACCOUNT_ID=acct-XYZ \
        R2_ACCESS_KEY_ID=AKID-XYZ R2_SECRET_ACCESS_KEY=SAK-XYZ BACKUP_AGE_RECIPIENT="$PUB") && rc=0 || rc=$?
[ "$rc" = "1" ] && ok "exits 1" || bad "exit $rc"
grep -q '^::error ' <<< "$out" && ok "prints an ::error::" || bad "no error"
grep -q '^configured=false$' <<< "$out" && ok "configured=false" || bad "configured not false"
grep -q 'R2_BUCKET' <<< "$out" && ok "names R2_BUCKET" || bad "does not name R2_BUCKET"
grep -q 'R2_ACCESS_KEY_ID' <<< "$out" && bad "names a setting that is present" || ok "names only what is missing"
if grep -qE 'SeKrEt|acct-XYZ|AKID-XYZ|SAK-XYZ' <<< "$out"; then bad "printed a value"; else ok "prints no value"; fi

ALL=(BACKUP_DATABASE_URL=x R2_ACCOUNT_ID=x R2_ACCESS_KEY_ID=x R2_SECRET_ACCESS_KEY=x R2_BUCKET=x)
malformed() {  # description, value, pattern the error must contain
  local out rc
  out=$(run "${ALL[@]}" BACKUP_AGE_RECIPIENT="$2") && rc=0 || rc=$?
  if [ "$rc" = "1" ] && grep -q '^::error ' <<< "$out" && grep -q '^configured=false$' <<< "$out" && grep -q -- "$3" <<< "$out"; then
    ok "$1: exits 1 with an ::error::"
  else
    bad "$1: exit $rc"; printf '      %s\n' "$out"
  fi
  if grep -qF "${PUB:5:20}" <<< "$out"; then bad "$1: echoed the key"; fi
}
echo "→ a malformed public key fails the run"
malformed "not a key" "not-a-key" "not an age public key"
malformed "the whole age-keygen line" "Public key: $PUB" "without «Public key:»"
malformed "a trailing space" "$PUB " "a space or a line break"
malformed "two lines" "$PUB"$'\n'"$PUB" "a space or a line break"

echo "→ all set"
out=$(run BACKUP_DATABASE_URL=x R2_ACCOUNT_ID=x R2_ACCESS_KEY_ID=x R2_SECRET_ACCESS_KEY=x R2_BUCKET=x BACKUP_AGE_RECIPIENT="$PUB") && rc=0 || rc=$?
{ [ "$rc" = "0" ] && grep -q '^configured=true$' <<< "$out"; } && ok "configured=true" || bad "exit $rc: $out"

echo "→ a private key where the public key goes"
out=$(run BACKUP_AGE_RECIPIENT='AGE-SECRET-KEY-1QQQQ') && rc=0 || rc=$?
[ "$rc" = "1" ] && ok "exits 1" || bad "exit $rc"
grep -q '^::error ' <<< "$out" && ok "prints an ::error::" || bad "no error"
grep -q 'QQQQ' <<< "$out" && bad "echoed the key" || ok "does not echo the key"

echo "→ GITHUB_OUTPUT gets configured=false, the summary says nothing was backed up"
tmp=$(mktemp); tmps=$(mktemp); trap 'rm -f "$tmp" "$tmps"' EXIT
env -i PATH="$PATH" GITHUB_OUTPUT="$tmp" GITHUB_STEP_SUMMARY="$tmps" bash "$CHECK" >/dev/null 2>&1 || true
grep -q '^configured=false$' "$tmp" && ok "written" || bad "not written"
grep -q 'Nothing was backed up' "$tmps" && ok "summary written" || bad "no summary"

echo "→ a malformed database URL is reported without any part of it"
# shellcheck source=scripts/offsite-backup/lib.sh
for url in 'postgresql://postgres.abcref:Secr3t#Pw9@aws-1-eu-west-1.pooler.supabase.com:5432/postgres' \
           'postgresql://backup_reader.abcref:k9/xYz+Q=@aws-1-eu-west-1.pooler.supabase.com:5432/postgres'; do
  # shellcheck disable=SC2016 # the inner shell expands "$1", not this one
  out=$(env -i PATH="$PATH" GITHUB_ACTIONS=true U="$url" bash -c '. "$1"; ob_pg_env_from_url U' _ "$ROOT/scripts/offsite-backup/lib.sh" 2>&1) && rc=0 || rc=$?
  pw=$(sed -E 's#^[^:]+://[^:]+:([^@]*)@.*#\1#' <<< "$url")
  leaked=0
  for part in "${pw%%[#/?]*}" abcref pooler.supabase.com; do
    if grep -qF -- "$part" <<< "$out"; then leaked=1; fi
  done
  if [ "$rc" != "0" ] && [ "$leaked" = "0" ] && grep -q 'not a valid postgres URL' <<< "$out"; then
    ok "refused, nothing of it printed (${pw:0:2}...)"
  else
    bad "exit $rc, printed: $out"
  fi
done

echo "→ the workflow gates every secret-using step on the check"
ungated=$(awk '
  /^  [a-z]+:$/ { job = $1 }
  job != "backup:" { next }
  /^      - (name|uses):/ {
    if (name != "" && after && !gated && name !~ /Remove the local copy/) print name
    name = $0; gated = 0
    if ($0 ~ /Is it set up\?/) { after = 1; name = "" }
    next
  }
  /^        if: steps\.config\.outputs\.configured == .true.$/ { gated = 1 }
  END { if (name != "" && after && !gated && name !~ /Remove the local copy/) print name }
' "$WF")
[ -z "$ungated" ] && ok "every later step is gated" || bad "ungated steps: $ungated"
grep -q '^    environment: backups$' "$WF" && ok "runs in environment \"backups\"" || bad "no backups environment"
if grep -nE 'vars\.' "$WF" | grep -v 'vars\.BACKUP_PRUNE_APPLY'; then bad "a setting is read from vars (printed unmasked in the public log)"; else ok "the public key and every credential come from secrets"; fi
grep -qF "BACKUP_AGE_RECIPIENT: \${{ secrets.BACKUP_AGE_RECIPIENT }}" "$WF" && ok "BACKUP_AGE_RECIPIENT is a secret" || bad "BACKUP_AGE_RECIPIENT is not read from secrets"
if grep -vE '^ *#' "$WF" | grep -nE 'set -x|echo +"?\$\{?\{? *secrets'; then bad "set -x or a secret echoed"; else ok "no set -x, no secret echoed"; fi
if grep -nE 'uses: +[^ ]+@' "$WF" | grep -vE '@[0-9a-f]{40} # v[0-9]'; then bad "an action is not pinned to a commit SHA with a version comment"; else ok "every action pinned to a SHA"; fi

if [ "$fails" -gt 0 ]; then echo "✗ $fails check(s) failed"; exit 1; fi
echo "✓ missing and broken settings: all checks passed"
