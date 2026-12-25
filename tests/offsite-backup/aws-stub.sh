#!/usr/bin/env bash
# =====================================================================
# Test-only stand-in for the AWS CLI (slice 70b): the handful of S3 calls
# scripts/offsite-backup/ make, backed by a local directory
# ($OB_STUB_S3_DIR/<bucket>/<key>). tests/offsite-backup.sh puts it on
# PATH as `aws` when no MinIO is available. It never touches a network.
# =====================================================================
set -euo pipefail
root="${OB_STUB_S3_DIR:?OB_STUB_S3_DIR is required}"

args=()
while [ $# -gt 0 ]; do
  case "$1" in
    --endpoint-url) shift 2 ;;
    --no-cli-pager|--only-show-errors|--no-progress) shift ;;
    --content-type) shift 2 ;;
    *) args+=("$1"); shift ;;
  esac
done
set -- "${args[@]}"

path_of() {  # s3://bucket/key -> local path
  local u="${1#s3://}"
  printf '%s/%s' "$root" "$u"
}

opt() {  # value of --name in the remaining args
  local name="$1"; shift
  while [ $# -gt 0 ]; do
    if [ "$1" = "$name" ]; then printf '%s' "$2"; return; fi
    shift
  done
}

svc="$1"; cmd="$2"; shift 2
case "$svc $cmd" in
  "s3 cp")
    src="$1" dst="$2"
    case "$src" in s3://*) src=$(path_of "$src") ;; esac
    case "$dst" in s3://*) dst=$(path_of "$dst") ;; esac
    [ -f "$src" ] || { echo "stub: no such object" >&2; exit 1; }
    mkdir -p "$(dirname "$dst")"
    cp "$src" "$dst" ;;
  "s3api create-bucket")
    mkdir -p "$root/$(opt --bucket "$@")" ;;
  "s3api list-objects-v2")
    b=$(opt --bucket "$@"); p=$(opt --prefix "$@")
    keys=$(cd "$root/$b" 2>/dev/null && find . -type f | sed 's#^\./##' | grep "^$p" | LC_ALL=C sort | paste -sd '\t' - || true)
    if [ -n "$keys" ]; then printf '%s\n' "$keys"; else echo None; fi ;;
  "s3api head-object")
    f="$root/$(opt --bucket "$@")/$(opt --key "$@")"
    [ -f "$f" ] || { echo "stub: Not Found" >&2; exit 254; }
    wc -c < "$f" | tr -d ' ' ;;
  "s3api get-object")
    f="$root/$(opt --bucket "$@")/$(opt --key "$@")"
    out="${*: -1}"
    [ -f "$f" ] || { echo "stub: NoSuchKey" >&2; exit 254; }
    head -c 64 "$f" > "$out" ;;
  "s3api delete-object")
    rm -f "$root/$(opt --bucket "$@")/$(opt --key "$@")" ;;
  *)
    echo "aws-stub: unsupported: $svc $cmd" >&2; exit 2 ;;
esac
