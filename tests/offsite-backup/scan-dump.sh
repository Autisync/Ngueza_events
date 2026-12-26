#!/usr/bin/env bash
# =====================================================================
# scripts/offsite-backup/scan-dump.py, the check restore-from-r2.sh runs
# on a decrypted backup before psql reads it (slice 70b). No network, no
# database, no key: CI runs this. tests/offsite-backup.sh repeats the
# forged cases end to end, through age and the restore script.
#
#   1. a dump shaped like pg_dump 17's data-only output passes, with the
#      right row count per table, including rows that carry escaped
#      backslashes, \r and \n (COPY text format);
#   2. every forged form is refused, among them the two that aim at how
#      psql, not pg_dump, reads the file: a COPY block ended by "\." and a
#      carriage return, and standard_conforming_strings off with a
#      backslash-escaped quote.
# =====================================================================
# `test && ok || bad` is safe here: ok() only echoes, so it cannot fail.
# shellcheck disable=SC2015
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
SCAN="$ROOT/scripts/offsite-backup/scan-dump.py"
fails=0
ok() { echo "  ✓ $*"; }
bad() { echo "  ✗ $*"; fails=$((fails + 1)); }

echo "→ a genuine data-only dump passes"
good=$(printf '%s\n' \
  '--' \
  '-- PostgreSQL database dump' \
  '--' \
  '\restrict a1B2c3D4e5' \
  'SET statement_timeout = 0;' \
  'SET lock_timeout = 0;' \
  'SET idle_in_transaction_session_timeout = 0;' \
  'SET transaction_timeout = 0;' \
  "SET client_encoding = 'UTF8';" \
  'SET standard_conforming_strings = on;' \
  "SELECT pg_catalog.set_config('search_path', '', false);" \
  'SET check_function_bodies = false;' \
  'SET xmloption = content;' \
  'SET client_min_messages = warning;' \
  'SET row_security = off;' \
  '' \
  '-- Data for Name: users; Type: TABLE DATA; Schema: auth; Owner: -' \
  'COPY auth.users (id, email, "Weird ""col""") FROM stdin;' \
  $'1\ta@example.com\tline\\nbreak\\r and \\\\ backslash' \
  $'2\t\\N\t\\.not-the-end' \
  '\.' \
  'COPY public.profiles (id) FROM stdin;' \
  '\.' \
  "SELECT pg_catalog.setval('public.bookings_seq', 42, true);" \
  'REFRESH MATERIALIZED VIEW public.search_index;' \
  '\unrestrict a1B2c3D4e5')
out=$(python3 -I "$SCAN" <<< "$good") && rc=0 || rc=$?
[ "$rc" = "0" ] && ok "exits 0" || { bad "exit $rc"; echo "$out"; }
grep -qx 'C auth.users 2' <<< "$out" && ok "counts 2 rows in auth.users" || bad "wrong count: $out"
grep -qx 'C public.profiles 0' <<< "$out" && ok "counts 0 rows in public.profiles" || bad "wrong count: $out"
if grep -q 'example' <<< "$out"; then bad "printed a row"; else ok "prints names and counts only"; fi

echo "→ forged dumps are refused"
refused() {  # description, payload
  local out rc
  out=$(printf '%s' "$2" | python3 -I "$SCAN") && rc=0 || rc=$?
  if [ "$rc" = "3" ] && grep -q '^BAD ' <<< "$out"; then ok "$1"; else bad "$1: exit $rc, $out"; fi
}
copy=$'COPY public.profiles (id) FROM stdin;\n'
refused 'a meta-command after a COPY block' "$copy"$'\\.\n\\! touch FORGED\n'
refused 'COPY ... TO PROGRAM' $'COPY public.profiles (id) TO PROGRAM \'touch FORGED\';\n'
refused 'a COPY block ended by "\." + carriage return, then a meta-command' "$copy"$'\\.\r\n\\! touch FORGED\n\\.\n'
refused 'standard_conforming_strings off' $'SET standard_conforming_strings = off;\n'
refused 'an escaped quote in setval' $'SELECT pg_catalog.setval(\'a\\\', 1, true);\n'"$copy"$'\' \\! touch FORGED\n\\.\n'
refused 'a carriage return inside a row' "$copy"$'1\r\n\\.\n'
# A bash string cannot hold a NUL byte: printf writes it.
out=$(printf 'COPY public.profiles (id) FROM stdin;\n1\0002\n\\.\n' | python3 -I "$SCAN") && rc=0 || rc=$?
{ [ "$rc" = "3" ] && grep -q '^BAD 2 NUL' <<< "$out"; } && ok "a NUL byte" || bad "a NUL byte: exit $rc, $out"
refused 'a backslash in a comment' $'-- \\! touch FORGED\n'
refused 'two statements on one line' $'SET lock_timeout = 0; SELECT 1;\n'
refused 'any other SQL' $'DROP TABLE public.profiles;\n'
refused 'a SET of another setting' $'SET session_replication_role = origin;\n'
refused 'a quoted value with a quote in it' $'SET lock_timeout = \'0\'\';\n'

if [ "$fails" -gt 0 ]; then echo "✗ $fails check(s) failed"; exit 1; fi
echo "✓ scan-dump.py: all checks passed"
