#!/usr/bin/env bash
# =====================================================================
# Delete backups past their retention (slice 70b). DRY RUN by default.
#
# This is NGUEZA's retention. It runs only after a backup has just been
# uploaded and verified, so if the nightly runs stop (GitHub disables a
# quiet public repository's schedules after 60 days) or keep failing,
# nothing is deleted. An R2 lifecycle rule would keep deleting meanwhile,
# which is why docs/backup-offsite.md tells the owner not to add one. It
# only lists what it would delete unless OB_PRUNE_APPLY=1.
#
#   daily/YYYY/MM/DD/...   older than OB_DAILY_DAYS   (default 35)
#   monthly/YYYY/MM/...    older than OB_MONTHLY_DAYS (default 400)
#
# The age comes from the date in the key, which the backup job wrote,
# not from the object's upload time. Whatever the dates say, it always
# leaves the newest OB_KEEP_MIN_DAILY daily backups (default 7), so a
# clock or naming mistake can never empty the bucket.
# =====================================================================
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=scripts/offsite-backup/lib.sh
. "$HERE/lib.sh"

apply="${OB_PRUNE_APPLY:-0}"
daily_days="${OB_DAILY_DAYS:-35}"
monthly_days="${OB_MONTHLY_DAYS:-400}"
keep_min="${OB_KEEP_MIN_DAILY:-7}"
ob_s3_setup

daily_cut=$(ob_days_ago_ymd "$daily_days")
monthly_cut=$(ob_days_ago_ymd "$monthly_days")

# Backups (not manifests), newest first, with the date their key carries.
daily=$(ob_s3_list_keys daily/ | grep '\.sql\.gz\.age$' | LC_ALL=C sort -r || true)
monthly=$(ob_s3_list_keys monthly/ | grep '\.sql\.gz\.age$' | LC_ALL=C sort -r || true)

victims=()
i=0
while IFS= read -r k; do
  [ -n "$k" ] || continue
  i=$((i + 1))
  d=$(printf '%s' "$k" | sed -nE 's#^daily/([0-9]{4})/([0-9]{2})/([0-9]{2})/.*#\1\2\3#p')
  [ "${#d}" = "8" ] || { ob_warn "skipping $k: no date in its key"; continue; }
  [ "$i" -gt "$keep_min" ] || continue
  if [ "$d" -lt "$daily_cut" ]; then victims+=("$k"); fi
done <<< "$daily"

while IFS= read -r k; do
  [ -n "$k" ] || continue
  d=$(printf '%s' "$k" | sed -nE 's#^monthly/([0-9]{4})/([0-9]{2})/.*#\1\2-01#p' | tr -d -)
  [ "${#d}" = "8" ] || { ob_warn "skipping $k: no date in its key"; continue; }
  if [ "$d" -lt "$monthly_cut" ]; then victims+=("$k"); fi
done <<< "$monthly"

if [ "${#victims[@]}" -eq 0 ]; then
  echo "✓ nothing is past retention (daily before $daily_cut, monthly before $monthly_cut)"
  exit 0
fi

for k in "${victims[@]}"; do
  if [ "$apply" = "1" ]; then
    ob_s3api delete-object --bucket "$OB_BUCKET" --key "$k" >/dev/null
    ob_s3api delete-object --bucket "$OB_BUCKET" --key "$k.manifest.json" >/dev/null
    echo "deleted  $k (and its manifest)"
  else
    echo "would delete  $k (and its manifest)"
  fi
done
if [ "$apply" = "1" ]; then
  echo "✓ deleted ${#victims[@]} backup(s) past retention"
else
  echo "✓ dry run: ${#victims[@]} backup(s) past retention, none deleted (set prune to apply to delete)"
fi
