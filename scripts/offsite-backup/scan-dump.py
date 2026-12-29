# =====================================================================
# Check a decrypted off-site backup before anything loads it (slice 70b).
# Run by restore-from-r2.sh as: python3 -I scan-dump.py < decrypted-dump
#
# psql is what will read the file, so this reads it the way psql does and
# accepts only what pg_dump writes in a plain, data-only dump:
#
#   - COPY data is passed through uncounted only between a line
#     `COPY schema.table (cols) FROM stdin;` and a line that is exactly
#     `\.`. psql also ends COPY data on `\.` followed by a carriage
#     return, so any carriage return, anywhere, rejects the file: pg_dump
#     never writes one raw (COPY text format escapes it as \r, and
#     comments have it replaced). A NUL byte rejects it too: Postgres text
#     cannot hold one.
#   - Every other line is empty, a `--` comment, or one of a handful of
#     exact statements (SET of known settings, setval, set_config of
#     search_path, REFRESH MATERIALIZED VIEW, \restrict / \unrestrict).
#     No backslash is allowed in any of them except the two \restrict
#     lines, so psql can never meet a meta-command, and an escaped quote
#     cannot open a string that runs on into the lines below.
#
# Works on bytes, line by line, exactly as split by "\n" (what psql's
# fgets does), never on a decoded or re-wrapped view.
#
# Prints, one per line:
#   H <table> <columns>   for every COPY header
#   C <table> <rows>      for every COPY block, when it ends
#   BAD <line> <reason>   and exits 3, at the first line that is wrong
#   TRUNCATED             if the input ends inside a COPY block
# Only names and counts are printed, never a row.
# =====================================================================
import re
import sys

ID = rb'(?:[a-z_][a-z0-9_$]*|"(?:[^"\'\\]|"")+")'
COPY_RE = re.compile(rb"COPY (" + ID + rb"\." + ID + rb") \((" + ID + rb"(?:, " + ID + rb")*)\) FROM stdin;")
SET_NAMES = (rb"statement_timeout|lock_timeout|idle_in_transaction_session_timeout|transaction_timeout"
             rb"|client_encoding|check_function_bodies|xmloption|client_min_messages|row_security"
             rb"|default_tablespace|default_table_access_method")
ALLOWED = [
    re.compile(rb"SET (?:" + SET_NAMES + rb") = (?:[A-Za-z0-9_]+|'[A-Za-z0-9_]*');"),
    # pg_dump always writes "on"; "off" would make a backslash an escape.
    re.compile(rb"SET standard_conforming_strings = on;"),
    re.compile(rb"SELECT pg_catalog\.setval\('[^'\\]+', -?[0-9]+, (?:true|false)\);"),
    re.compile(rb"SELECT pg_catalog\.set_config\('search_path', '', false\);"),
    re.compile(rb"REFRESH MATERIALIZED VIEW " + ID + rb"\." + ID + rb";"),
]
RESTRICT_RE = re.compile(rb"\\(?:un)?restrict [A-Za-z0-9]+")

out = sys.stdout.buffer


def bad(lineno, reason):
    out.write(b"BAD %d %s\n" % (lineno, reason.encode()))
    out.flush()
    sys.exit(3)


incopy = False
table = b""
rows = 0
lineno = 0
for raw in sys.stdin.buffer:
    lineno += 1
    line = raw[:-1] if raw.endswith(b"\n") else raw
    if b"\r" in line:
        bad(lineno, "carriage return")
    if b"\0" in line:
        bad(lineno, "NUL byte")
    if incopy:
        if line == b"\\.":
            out.write(b"C " + table + b" %d\n" % rows)
            incopy = False
        else:
            rows += 1
        continue
    if line == b"":
        continue
    if RESTRICT_RE.fullmatch(line):
        continue
    if b"\\" in line:
        bad(lineno, "backslash outside table data")
    if line.startswith(b"--"):
        continue
    m = COPY_RE.fullmatch(line)
    if m:
        table, rows, incopy = m.group(1), 0, True
        out.write(b"H " + m.group(1) + b" " + m.group(2) + b"\n")
        continue
    if any(r.fullmatch(line) for r in ALLOWED):
        continue
    bad(lineno, "unknown statement")

if incopy:
    out.write(b"TRUNCATED\n")
