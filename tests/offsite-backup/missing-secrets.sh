#!/usr/bin/env bash
# =====================================================================
# The off-site backup workflow stays green before the owner sets it up
# (slice 70b). No network, no database, no secret: CI runs this.
#
#   1. scripts/offsite-backup/check-config.sh exits 0 with a ::notice::
#      and configured=false when any setting is missing, names what is
#      missing and never prints a value;
#   2. it refuses (exit 1) an age PRIVATE key where the public key goes;
#   3. in .github/workflows/offsite-backup.yml, every step of the backup
#      job after the check runs only when configured == 'true', except the
#      clean-up step, which needs no secret.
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
for v in BACKUP_DATABASE_URL R2_ACCOUNT_ID R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY R2_BUCKET BACKUP_AGE_RECIPIENT; do
  grep -q "$v" <<< "$out" || bad "does not name $v"
done
ok "names all six settings"

echo "→ one missing, values never printed"
out=$(run BACKUP_DATABASE_URL='postgresql://u:SeKrEt-pw@h:5432/postgres' R2_ACCOUNT_ID=acct-XYZ \
        R2_ACCESS_KEY_ID=AKID-XYZ R2_SECRET_ACCESS_KEY=SAK-XYZ BACKUP_AGE_RECIPIENT="$PUB") && rc=0 || rc=$?
[ "$rc" = "0" ] && ok "exits 0" || bad "exit $rc"
grep -q 'R2_BUCKET' <<< "$out" && ok "names R2_BUCKET" || bad "does not name R2_BUCKET"
grep -q 'R2_ACCESS_KEY_ID' <<< "$out" && bad "names a setting that is present" || ok "names only what is missing"
if grep -qE 'SeKrEt|acct-XYZ|AKID-XYZ|SAK-XYZ' <<< "$out"; then bad "printed a value"; else ok "prints no value"; fi

echo "→ a malformed public key counts as missing"
out=$(run BACKUP_DATABASE_URL=x R2_ACCOUNT_ID=x R2_ACCESS_KEY_ID=x R2_SECRET_ACCESS_KEY=x R2_BUCKET=x BACKUP_AGE_RECIPIENT=not-a-key) && rc=0 || rc=$?
{ [ "$rc" = "0" ] && grep -q '^configured=false$' <<< "$out"; } && ok "exits 0, configured=false" || bad "exit $rc"

echo "→ all set"
out=$(run BACKUP_DATABASE_URL=x R2_ACCOUNT_ID=x R2_ACCESS_KEY_ID=x R2_SECRET_ACCESS_KEY=x R2_BUCKET=x BACKUP_AGE_RECIPIENT="$PUB") && rc=0 || rc=$?
{ [ "$rc" = "0" ] && grep -q '^configured=true$' <<< "$out"; } && ok "configured=true" || bad "exit $rc: $out"

echo "→ a private key where the public key goes"
out=$(run BACKUP_AGE_RECIPIENT='AGE-SECRET-KEY-1QQQQ') && rc=0 || rc=$?
[ "$rc" = "1" ] && ok "exits 1" || bad "exit $rc"
grep -q '^::error::' <<< "$out" && ok "prints an ::error::" || bad "no error"
grep -q 'QQQQ' <<< "$out" && bad "echoed the key" || ok "does not echo the key"

echo "→ GITHUB_OUTPUT gets configured=false"
tmp=$(mktemp); trap 'rm -f "$tmp"' EXIT
env -i PATH="$PATH" GITHUB_OUTPUT="$tmp" bash "$CHECK" >/dev/null 2>&1 || true
grep -q '^configured=false$' "$tmp" && ok "written" || bad "not written"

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
if grep -vE '^ *#' "$WF" | grep -nE 'set -x|echo +"?\$\{?\{? *secrets'; then bad "set -x or a secret echoed"; else ok "no set -x, no secret echoed"; fi
if grep -nE 'uses: +[^ ]+@' "$WF" | grep -vE '@[0-9a-f]{40} # v[0-9]'; then bad "an action is not pinned to a commit SHA with a version comment"; else ok "every action pinned to a SHA"; fi

if [ "$fails" -gt 0 ]; then echo "✗ $fails check(s) failed"; exit 1; fi
echo "✓ missing-secrets path: all checks passed"
