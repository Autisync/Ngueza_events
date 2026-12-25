#!/usr/bin/env bash
# =====================================================================
# Install a pg_dump whose major version matches the server's (slice 70b).
# Ubuntu runners only (it uses sudo apt-get).
#
# pg_dump refuses a server newer than itself, and Supabase runs Postgres
# 15 or 17 depending on when the project was made. So: add the official
# PostgreSQL apt repository (PGDG), the way postgresql.org documents it,
# install the newest client, ask the server its version with it, and
# install that major's client too if it differs. Also installs age (the
# encryption tool) from Ubuntu's own archive.
#
# Reads BACKUP_DATABASE_URL from the environment. Writes the pg_dump path
# as pg_dump=... to $GITHUB_OUTPUT (and stdout).
# =====================================================================
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=scripts/offsite-backup/lib.sh
. "$HERE/lib.sh"

NEWEST="${OB_PG_NEWEST:-17}"

ob_pg_env_from_url BACKUP_DATABASE_URL
ob_pg_host_is_local || export PGSSLMODE="${PGSSLMODE:-require}"

# The PostgreSQL apt repository, set up the way postgresql.org documents
# it (download/linux/ubuntu, "manual configuration"), plus a check that the
# signing key is the one postgresql.org publishes the fingerprint of.
PGDG_FPR="B97B0AFCAA1A47F044F244A07FCC7D46ACCC4CF8"
keyring=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc
ob_info "adding the PostgreSQL apt repository (apt.postgresql.org)"
sudo apt-get update -qq
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends curl ca-certificates gnupg >/dev/null
sudo install -d /usr/share/postgresql-common/pgdg
sudo curl -fsSL -o "$keyring" https://www.postgresql.org/media/keys/ACCC4CF8.asc
fpr=$(gpg --show-keys --with-colons "$keyring" 2>/dev/null | awk -F: '$1 == "fpr" {print $10; exit}')
[ "$fpr" = "$PGDG_FPR" ] || ob_fail "the PostgreSQL apt signing key has an unexpected fingerprint"
# shellcheck disable=SC1091
codename=$(. /etc/os-release && echo "$VERSION_CODENAME")
echo "deb [signed-by=$keyring] https://apt.postgresql.org/pub/repos/apt $codename-pgdg main" \
  | sudo tee /etc/apt/sources.list.d/pgdg.list >/dev/null
sudo apt-get update -qq
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends "postgresql-client-$NEWEST" age >/dev/null
age --version

# Can this age encrypt to the configured key? Ubuntu 24.04 ships age 1.1,
# which cannot use the post-quantum keys (age1pq1...) that age-keygen
# makes by default since 1.3. Try it on an empty input.
if ! printf '' | age -r "${BACKUP_AGE_RECIPIENT:?}" >/dev/null 2>&1; then
  case "$BACKUP_AGE_RECIPIENT" in
    age1pq1*) ob_fail "BACKUP_AGE_RECIPIENT is a post-quantum age key, which this runner's age ($(age --version)) cannot use. Generate a classic key with: age-keygen -pq=false (docs/backup-offsite.md, step 2)." ;;
    *) ob_fail "age refuses BACKUP_AGE_RECIPIENT; it must be the public key line from age-keygen (docs/backup-offsite.md, step 2)" ;;
  esac
fi

psql_new="/usr/lib/postgresql/$NEWEST/bin/psql"
server_num=$(PGCONNECT_TIMEOUT=20 "$psql_new" -X -At -v ON_ERROR_STOP=1 -c "select current_setting('server_version_num')") \
  || ob_fail "could not reach the database to read its version (check BACKUP_DATABASE_URL: session pooler, port 5432, user backup_reader.<project-ref>)"
case "$server_num" in
  ''|*[!0-9]*) ob_fail "unexpected server_version_num" ;;
esac
major=$((server_num / 10000))
ob_info "server is Postgres $major ($server_num)"

if [ "$major" != "$NEWEST" ]; then
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends "postgresql-client-$major" >/dev/null
fi
pg_dump_bin="/usr/lib/postgresql/$major/bin/pg_dump"
[ -x "$pg_dump_bin" ] || ob_fail "no pg_dump for Postgres $major after install"
"$pg_dump_bin" --version

if [ -n "${GITHUB_OUTPUT:-}" ]; then
  echo "pg_dump=$pg_dump_bin" >> "$GITHUB_OUTPUT"
  echo "server_version_num=$server_num" >> "$GITHUB_OUTPUT"
fi
echo "pg_dump=$pg_dump_bin"
