#!/usr/bin/env bash
# =====================================================================
# Upload one backup to R2 and prove it arrived (slice 70b).
#
#   daily/YYYY/MM/DD/ngueza-<stamp>.sql.gz.age            the backup
#   daily/YYYY/MM/DD/ngueza-<stamp>.sql.gz.age.manifest.json
#   monthly/YYYY/MM/...   the same two, on the 1st of the month
#
# Then, for every object written: it exists, has the right size, and
# starts with the age header. Finally the backup must not be suspiciously
# small: at least OB_MIN_BYTES, and at least OB_MIN_RATIO of the previous
# backup's size and row count. A backup that fails that check is still
# kept (it may be the truth: a mass deletion is exactly what a backup must
# capture), but the run fails, so the owner is told.
#
# Environment: R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY,
# R2_BUCKET (see lib.sh), and OB_FILE, OB_MANIFEST, OB_DAILY_KEY,
# OB_MONTHLY_KEY (from dump.sh). Optional: OB_MIN_BYTES (default 2048),
# OB_MIN_RATIO (default 0.5).
# =====================================================================
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=scripts/offsite-backup/lib.sh
. "$HERE/lib.sh"

: "${OB_FILE:?}" "${OB_MANIFEST:?}" "${OB_DAILY_KEY:?}"
monthly_key="${OB_MONTHLY_KEY:-}"
min_bytes="${OB_MIN_BYTES:-2048}"
min_ratio="${OB_MIN_RATIO:-0.5}"
ob_require_tools python3
ob_s3_setup

if [ ! -s "$OB_FILE" ] || [ ! -s "$OB_MANIFEST" ]; then ob_fail "nothing to upload"; fi
ob_is_age_file "$OB_FILE" || ob_fail "$OB_FILE is not an age file; refusing to upload it"

work=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/ob-up.XXXXXX")
trap 'rm -rf "$work"' EXIT

mjson() { OB_M="$1" OB_K="$2" python3 -I -c 'import json, os; print(json.load(open(os.environ["OB_M"]))[os.environ["OB_K"]])'; }
bytes=$(mjson "$OB_MANIFEST" bytes)
rows=$(mjson "$OB_MANIFEST" total_rows)
sha=$(mjson "$OB_MANIFEST" sha256)
[ "$bytes" = "$(ob_bytes "$OB_FILE")" ] || ob_fail "the manifest's size does not match the file"
[ "$sha" = "$(ob_sha256 "$OB_FILE")" ] || ob_fail "the manifest's sha256 does not match the file"

# ---- the previous backup, before this one is written --------------------
prev_key=$(ob_s3_list_keys daily/ | grep '\.manifest\.json$' | grep -vF "$OB_DAILY_KEY.manifest.json" | tail -1 || true)
prev_bytes="" prev_rows=""
if [ -n "$prev_key" ]; then
  ob_s3 cp "s3://$OB_BUCKET/$prev_key" "$work/prev.json" --only-show-errors
  prev_bytes=$(mjson "$work/prev.json" bytes)
  prev_rows=$(mjson "$work/prev.json" total_rows)
  ob_info "previous backup: $prev_key ($prev_bytes bytes, $prev_rows rows)"
else
  ob_info "no previous backup found: this is the first"
fi

# ---- upload -------------------------------------------------------------
put() {  # file key content-type
  ob_s3 cp "$1" "s3://$OB_BUCKET/$2" --only-show-errors --no-progress --content-type "$3"
}
ob_info "uploading $OB_DAILY_KEY"
put "$OB_FILE" "$OB_DAILY_KEY" application/octet-stream
put "$OB_MANIFEST" "$OB_DAILY_KEY.manifest.json" application/json
keys=("$OB_DAILY_KEY")
if [ -n "$monthly_key" ]; then
  ob_info "first of the month: copying to $monthly_key"
  ob_s3 cp "s3://$OB_BUCKET/$OB_DAILY_KEY" "s3://$OB_BUCKET/$monthly_key" --only-show-errors
  ob_s3 cp "s3://$OB_BUCKET/$OB_DAILY_KEY.manifest.json" "s3://$OB_BUCKET/$monthly_key.manifest.json" --only-show-errors
  keys+=("$monthly_key")
fi

# ---- verify -------------------------------------------------------------
for k in "${keys[@]}"; do
  size=$(ob_s3api head-object --bucket "$OB_BUCKET" --key "$k" --query ContentLength --output text) \
    || ob_fail "$k is not in the bucket after upload"
  [ "$size" = "$bytes" ] || ob_fail "$k has $size bytes in the bucket, expected $bytes"
  ob_s3api get-object --bucket "$OB_BUCKET" --key "$k" --range "bytes=0-63" "$work/head" >/dev/null \
    || ob_fail "could not read back the start of $k"
  ob_is_age_file "$work/head" || ob_fail "$k does not start with the age header"
  ob_s3api head-object --bucket "$OB_BUCKET" --key "$k.manifest.json" >/dev/null \
    || ob_fail "$k.manifest.json is not in the bucket"
  ob_info "verified $k ($size bytes, age header present)"
done

# ---- summary (sha256 recorded outside the bucket too) -------------------
if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
  {
    echo "### Off-site backup"
    echo
    echo "| | |"
    echo "|---|---|"
    echo "| Object | \`$OB_DAILY_KEY\` |"
    if [ -n "$monthly_key" ]; then echo "| Monthly copy | \`$monthly_key\` |"; fi
    echo "| Bytes | $bytes |"
    echo "| sha256 | \`$sha\` |"
    echo "| Rows | $rows |"
    if [ -n "$prev_key" ]; then echo "| Previous | $prev_bytes bytes, $prev_rows rows |"; fi
  } >> "$GITHUB_STEP_SUMMARY"
fi

# ---- is it suspiciously small? -----------------------------------------
problems=""
[ "$bytes" -ge "$min_bytes" ] || problems="$problems size $bytes bytes is below the floor of $min_bytes;"
if [ -n "$prev_key" ]; then
  small=$(OB_A="$bytes" OB_B="$prev_bytes" OB_R="$min_ratio" python3 -I -c 'import os; print(int(int(os.environ["OB_A"]) < float(os.environ["OB_R"]) * int(os.environ["OB_B"])))')
  [ "$small" = "0" ] || problems="$problems size fell from $prev_bytes to $bytes bytes;"
  fewer=$(OB_A="$rows" OB_B="$prev_rows" OB_R="$min_ratio" python3 -I -c 'import os; print(int(int(os.environ["OB_A"]) < float(os.environ["OB_R"]) * int(os.environ["OB_B"])))')
  [ "$fewer" = "0" ] || problems="$problems rows fell from $prev_rows to $rows;"
fi
if [ -n "$problems" ]; then
  ob_fail "the backup was uploaded and kept, but it is suspiciously small:$problems check the live database for a mass deletion before anything else"
fi

echo "✓ uploaded and verified ${#keys[@]} backup(s): $bytes bytes, $rows rows"
