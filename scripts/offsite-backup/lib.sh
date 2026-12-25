# shellcheck shell=bash
# =====================================================================
# Shared helpers for the off-site backup (slice 70b). Sourced, never run.
#
# Rules every script here follows:
#   - a database URL is read from the environment, split into PG* variables
#     (so the password never sits in a process's argv), and never printed;
#   - in GitHub Actions every derived credential (user, password, host,
#     account id, endpoint, bucket) is masked before anything can print it;
#   - no `set -x`, anywhere.
# =====================================================================

ob_fail() { echo "✗ $*" >&2; exit 1; }
ob_warn() { echo "! $*" >&2; }
ob_info() { echo "→ $*"; }

ob_in_actions() { [ "${GITHUB_ACTIONS:-}" = "true" ]; }

# Mask a value in the Actions log. Empty and very short values are skipped:
# masking "5432" or "1" would blank every number in the log.
ob_mask() {
  local v="${1:-}"
  ob_in_actions || return 0
  [ "${#v}" -ge 4 ] || return 0
  echo "::add-mask::$v"
}

ob_require_tools() {
  local t missing=""
  for t in "$@"; do
    command -v "$t" >/dev/null 2>&1 || missing="$missing $t"
  done
  [ -z "$missing" ] || ob_fail "missing tools:$missing"
}

# sha256 of a file, hex only. sha256sum on Linux, shasum on macOS.
ob_sha256() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  else
    shasum -a 256 "$1" | awk '{print $1}'
  fi
}

ob_bytes() { wc -c < "$1" | tr -d ' '; }

# Every age file starts with this line, in clear (age spec, v1).
OB_AGE_HEADER="age-encryption.org/v1"
ob_is_age_file() {
  local first
  first=$(head -c ${#OB_AGE_HEADER} "$1" 2>/dev/null || true)
  [ "$first" = "$OB_AGE_HEADER" ]
}

# Split a postgres URL (read from the variable NAMED by $1) into the libpq
# environment: PGHOST, PGPORT, PGUSER, PGPASSWORD, PGDATABASE, PGSSLMODE.
# Python parses it so percent-encoded passwords survive; the URL goes in
# through the environment, never argv. Masks every part in Actions.
ob_pg_env_from_url() {
  local var="$1" k v
  [ -n "${!var:-}" ] || ob_fail "$var is empty"
  unset PGHOST PGPORT PGUSER PGPASSWORD PGDATABASE PGSSLMODE PGSERVICE
  while IFS='=' read -r k v; do
    case "$k" in
      host) export PGHOST="$v" ;;
      port) export PGPORT="$v" ;;
      user) export PGUSER="$v"; ob_mask "$v" ;;
      password) export PGPASSWORD="$v"; ob_mask "$v" ;;
      dbname) export PGDATABASE="$v" ;;
      sslmode) export PGSSLMODE="$v" ;;
      error) ob_fail "$var is not a valid postgres URL: $v" ;;
    esac
  done < <(OB_URL="${!var}" python3 -I -c '
import os, sys
from urllib.parse import urlsplit, unquote, parse_qs
u = os.environ["OB_URL"]
try:
    p = urlsplit(u)
    if p.scheme not in ("postgres", "postgresql"):
        raise ValueError("scheme must be postgresql://")
    out = {
        "host": p.hostname or "",
        "port": str(p.port or ""),
        "user": unquote(p.username or ""),
        "password": unquote(p.password or ""),
        "dbname": unquote(p.path.lstrip("/")),
    }
    q = parse_qs(p.query)
    if "host" in q and not out["host"]:
        out["host"] = q["host"][0]
    if "sslmode" in q:
        out["sslmode"] = q["sslmode"][0]
except Exception:
    # Never the exception text: urlsplit quotes the "port" it could not
    # read, and with an unencoded "#", "/" or "?" in the password that is
    # the start of the password.
    print("error=it could not be parsed. A password with characters other than letters and digits must be percent-encoded")
    sys.exit(0)
for k, v in out.items():
    if "\n" in v:
        print("error=newline in " + k); sys.exit(0)
    if v:
        print(k + "=" + v)
')
  [ -n "${PGHOST:-}" ] && ob_mask "$PGHOST"
  [ -n "${PGDATABASE:-}" ] || export PGDATABASE=postgres
  return 0
}

# True when PGHOST names this machine (or a Unix socket).
ob_pg_host_is_local() {
  case "${PGHOST:-}" in
    ""|localhost|127.0.0.1|::1|/*) return 0 ;;
    *) return 1 ;;
  esac
}

# A description of the connection that is safe to print: no user, no
# password. In Actions the host is masked anyway.
ob_pg_describe() {
  printf '%s:%s/%s' "${PGHOST:-local socket}" "${PGPORT:-5432}" "${PGDATABASE:-postgres}"
}

ob_psql() { psql -X -q -At -v ON_ERROR_STOP=1 "$@"; }

# Read a plain-format pg_dump stream on stdin and print "schema.table rows"
# for every COPY block, in dump order. Only names and counts leave this
# function: the rows themselves are counted, never printed. LC_ALL=C keeps
# awk byte-oriented, so any encoding passes untouched.
ob_count_copy_blocks() {
  LC_ALL=C awk '
    incopy && $0 == "\\." { print t, n; incopy = 0; next }
    incopy { n++; next }
    /^COPY / { t = $2; n = 0; incopy = 1 }
  '
}

# The same as a pass-through filter: the stream goes to stdout unchanged,
# and the counts are written to the file named by $1 when the stream ends.
ob_tee_copy_counts() {
  LC_ALL=C awk -v out="$1" '
    { print }
    incopy && $0 == "\\." { counts = counts t " " n "\n"; incopy = 0; next }
    incopy { n++; next }
    /^COPY / { t = $2; n = 0; incopy = 1 }
    END { printf "%s", counts > out; close(out) }
  '
}

# YYYYMMDD of N days before today (UTC), with GNU or BSD date.
ob_days_ago_ymd() {
  date -u -d "-$1 days" +%Y%m%d 2>/dev/null || date -u -v-"$1"d +%Y%m%d
}

# --- S3-compatible storage (Cloudflare R2, or MinIO in tests) ----------
#
# Reads R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET.
# OB_S3_ENDPOINT overrides the endpoint (tests point it at a local MinIO);
# otherwise it is R2's: https://<account>.r2.cloudflarestorage.com.
ob_s3_setup() {
  local missing="" v
  for v in R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY R2_BUCKET; do
    [ -n "${!v:-}" ] || missing="$missing $v"
  done
  if [ -z "${OB_S3_ENDPOINT:-}" ] && [ -z "${R2_ACCOUNT_ID:-}" ]; then
    missing="$missing R2_ACCOUNT_ID"
  fi
  [ -z "$missing" ] || ob_fail "missing:$missing"
  ob_require_tools aws

  ob_mask "${R2_ACCOUNT_ID:-}"
  ob_mask "$R2_ACCESS_KEY_ID"
  ob_mask "$R2_SECRET_ACCESS_KEY"
  # shellcheck disable=SC2153  # R2_BUCKET comes from the environment
  ob_mask "$R2_BUCKET"

  export AWS_ACCESS_KEY_ID="$R2_ACCESS_KEY_ID"
  export AWS_SECRET_ACCESS_KEY="$R2_SECRET_ACCESS_KEY"
  export AWS_DEFAULT_REGION=auto
  export AWS_REGION=auto
  # Newer AWS CLIs add CRC checksums to every upload unless told to only
  # when required; Cloudflare's R2 docs ask for this setting.
  export AWS_REQUEST_CHECKSUM_CALCULATION=when_required
  export AWS_RESPONSE_CHECKSUM_VALIDATION=when_required
  # No profile, no shared config file: only what is set here.
  export AWS_CONFIG_FILE=/dev/null
  export AWS_SHARED_CREDENTIALS_FILE=/dev/null
  unset AWS_PROFILE AWS_SESSION_TOKEN
  export AWS_PAGER=""
  OB_S3_URL="${OB_S3_ENDPOINT:-https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com}"
  ob_mask "$OB_S3_URL"
  OB_BUCKET="$R2_BUCKET"
}

ob_s3api() { aws --endpoint-url "$OB_S3_URL" --no-cli-pager s3api "$@"; }
ob_s3() { aws --endpoint-url "$OB_S3_URL" --no-cli-pager s3 "$@"; }

# Every key under a prefix, one per line, sorted. The CLI pages for us.
ob_s3_list_keys() {
  ob_s3api list-objects-v2 --bucket "$OB_BUCKET" --prefix "$1" \
    --query 'Contents[].Key' --output text \
    | tr '\t' '\n' | grep -v '^None$' | grep -v '^$' | LC_ALL=C sort || true
}
