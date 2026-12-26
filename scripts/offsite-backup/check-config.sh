#!/usr/bin/env bash
# =====================================================================
# Is the off-site backup set up? (slice 70b)
#
# Reads, from the environment, the six secrets the workflow needs (all
# from the GitHub environment "backups"):
#
#   BACKUP_DATABASE_URL   read-only backup role, session pooler
#   R2_ACCOUNT_ID         Cloudflare account id
#   R2_ACCESS_KEY_ID      R2 API token, this bucket only
#   R2_SECRET_ACCESS_KEY
#   R2_BUCKET             bucket name
#   BACKUP_AGE_RECIPIENT  age PUBLIC key (age1...). A secret although it
#                         is public: GitHub prints a step's environment in
#                         the public run log and masks only secrets, so a
#                         private key pasted here by mistake stays hidden.
#
# None of them set: not set up yet. A ::notice:: and the step summary say
#   nothing was backed up; configured=false; exit 0, so CI stays green
#   before the owner switches it on.
# Some set, some not, or the public key malformed: the setup is broken,
#   and on the only backup of live data that must not look green. An
#   ::error:: names what to fix; exit 1, so the run fails and the
#   «Backup falhou» issue is opened.
# A PRIVATE age key where the public one belongs: exit 1, too.
# All set and well formed: configured=true.
#
# configured=... goes to $GITHUB_OUTPUT in Actions, and to stdout.
# Never prints a value, only names.
# =====================================================================
set -euo pipefail

out() {
  if [ -n "${GITHUB_OUTPUT:-}" ]; then echo "configured=$1" >> "$GITHUB_OUTPUT"; fi
  echo "configured=$1"
}
summary() {
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then printf '### Off-site backup\n\n%s\n' "$1" >> "$GITHUB_STEP_SUMMARY"; fi
}
broken() {
  echo "::error title=Off-site backup misconfigured::$1 Nothing was backed up. See docs/backup-offsite.md."
  summary "**Nothing was backed up.** $1"
  out false
  exit 1
}

names=(BACKUP_DATABASE_URL R2_ACCOUNT_ID R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY R2_BUCKET BACKUP_AGE_RECIPIENT)
missing=()
for v in "${names[@]}"; do
  [ -n "${!v:-}" ] || missing+=("$v")
done

recipient="${BACKUP_AGE_RECIPIENT:-}"
case "$recipient" in
  *AGE-SECRET-KEY-*)
    broken "The secret BACKUP_AGE_RECIPIENT holds an age PRIVATE key. Delete that secret now, generate a new key pair (docs/backup-offsite.md, «Rotating keys and passwords»), and set it to the PUBLIC key, which starts with age1." ;;
esac

if [ "${#missing[@]}" -eq "${#names[@]}" ]; then
  list=$(printf '%s, ' "${names[@]}")
  echo "::notice title=Off-site backup not set up::Nothing was backed up. Add these secrets to the GitHub environment \"backups\": ${list%, } (docs/backup-offsite.md, step 5)."
  summary "**Nothing was backed up**: the off-site backup is not set up yet (docs/backup-offsite.md)."
  out false
  exit 0
fi

if [ "${#missing[@]}" -gt 0 ]; then
  list=$(printf '%s, ' "${missing[@]}")
  broken "Some secrets of the GitHub environment \"backups\" are set but these are missing or empty: ${list%, }."
fi

# age1 + 58 characters is a classic X25519 key; age1pq1... (about 1,960
# characters) is the post-quantum hybrid key age-keygen makes since 1.3.
if ! grep -Eq '^(age1[02-9ac-hj-np-z]{58}|age1pq1[02-9ac-hj-np-z]{100,})$' <<< "$recipient" \
   || [ "$(printf '%s' "$recipient" | wc -l | tr -d ' ')" != "0" ]; then
  hint="It must be the public key alone: one line, starting with age1, no spaces."
  case "$recipient" in
    *[Pp]ublic\ key:*) hint="Paste only the part starting with age1, without «Public key:»." ;;
    *[[:space:]]*) hint="It contains a space or a line break: paste the age1... key alone." ;;
  esac
  broken "The secret BACKUP_AGE_RECIPIENT is not an age public key. $hint"
fi

out true
