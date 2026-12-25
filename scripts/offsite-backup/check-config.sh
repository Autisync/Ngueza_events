#!/usr/bin/env bash
# =====================================================================
# Is the off-site backup set up? (slice 70b)
#
# Reads, from the environment, the six settings the workflow needs:
#
#   BACKUP_DATABASE_URL   secret    read-only backup role, session pooler
#   R2_ACCOUNT_ID         secret    Cloudflare account id
#   R2_ACCESS_KEY_ID      secret    R2 API token, this bucket only
#   R2_SECRET_ACCESS_KEY  secret
#   R2_BUCKET             secret    bucket name
#   BACKUP_AGE_RECIPIENT  variable  age PUBLIC key (age1... or age1pq1...)
#
# All set: prints configured=true (to $GITHUB_OUTPUT in Actions).
# Any missing: a ::notice:: naming what to add, configured=false, exit 0,
# so CI stays green before the owner has set it up.
# Exit 1 only for a setting that is present and dangerous: a PRIVATE age
# key where the public one belongs.
#
# Never prints a value, only names.
# =====================================================================
set -euo pipefail

out() {
  if [ -n "${GITHUB_OUTPUT:-}" ]; then echo "configured=$1" >> "$GITHUB_OUTPUT"; fi
  echo "configured=$1"
}

missing=()
for v in BACKUP_DATABASE_URL R2_ACCOUNT_ID R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY R2_BUCKET; do
  [ -n "${!v:-}" ] || missing+=("$v (secret)")
done
[ -n "${BACKUP_AGE_RECIPIENT:-}" ] || missing+=("BACKUP_AGE_RECIPIENT (variable)")

recipient="${BACKUP_AGE_RECIPIENT:-}"
case "$recipient" in
  AGE-SECRET-KEY-*|*AGE-SECRET-KEY-*)
    echo "::error::BACKUP_AGE_RECIPIENT holds an age PRIVATE key. Delete that variable now, generate a new key pair (docs/backup-offsite.md, «Rotating the age key»), and set the variable to the PUBLIC key, which starts with age1."
    exit 1 ;;
esac
# age1 + 58 characters is a classic X25519 key; age1pq1... (about 1,960
# characters) is the post-quantum hybrid key age-keygen makes since 1.3.
if [ -n "$recipient" ] && ! grep -Eq '^(age1[02-9ac-hj-np-z]{58}|age1pq1[02-9ac-hj-np-z]{100,})$' <<< "$recipient"; then
  missing+=("BACKUP_AGE_RECIPIENT (variable) must be an age public key, one line starting with age1")
fi

if [ "${#missing[@]}" -gt 0 ]; then
  list=$(printf '%s; ' "${missing[@]}")
  echo "::notice title=Off-site backup not set up::Nothing was backed up. Add to the GitHub environment \"backups\": ${list%; }. See docs/backup-offsite.md."
  out false
  exit 0
fi

out true
