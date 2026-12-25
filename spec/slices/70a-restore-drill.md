# Slice 70a — the restore drill

**Status:** in review.
**Part of:** pivot slice 70 (scale and ops, `spec/pivot/plan.md`), the
"backup and verify-remote checks" part; readiness item E10, the part that
needs no live data.
**Migration:** none.
**Changes for people:** none on the site. Engineering and the owner get a
restore procedure that is scripted and proven every week, and a clear list
of what the owner must switch on in Supabase.

## The problem

- `docs/backup-restore.md` described a restore (schema from the migrations,
  data from a data-only dump) that was rehearsed **once, by hand**, in
  August 2026, against a local Postgres. Since then 40-odd migrations have
  landed. Nothing would notice if one broke the restore.
- The runbook's commands needed `.env.local` and a person at a terminal.
  There was no way to run them against a throwaway database and check the
  result mechanically.
- The runbook said nothing about targets (how much data we can lose, how
  long we can be down) or about what Supabase itself provides and what it
  costs, so the owner could not decide what to turn on.

## Decisions

1. **Three reusable scripts, each taking a database URL argument**:
   - `scripts/backup-dump.sh SOURCE_URL FILE`: exactly the runbook's
     `pg_dump --format=custom --data-only --schema=public`. The file is
     written readable by its owner only, never overwritten without
     `--force`, and the script checks `pg_dump` is at least the server's
     major version. Beside it, `FILE.meta` records the migration level
     (by `live-migration-status.sh`'s read-only probes, read just before
     the snapshot), the time and the dump's sha256; no credentials.
   - `scripts/backup-restore.sh TARGET_URL FILE`: replays
     `supabase/migrations` **up to the backup's level** (each in its own
     transaction, as `apply-migrations-from.sh` applied them to live),
     checks the schema then holds exactly the backup's tables and columns,
     then, **in one transaction**, empties the tables the backup holds and
     loads it with triggers off, and last applies the migrations newer
     than the backup, triggers on, so their backfills reach the restored
     rows. The level comes from `FILE.meta`, `--level NNNN`, or is
     inferred (`--level infer`, or no `.meta`): the first migration whose
     columns are the backup's. Options: `--level`, `--data-only` (the
     target's columns must be the backup's; a newer schema is refused),
     `--replace-data`, `--local-bootstrap` (test grants and auth shim,
     refused on Supabase), `--replica` (`session_replication_role =
     replica` instead of `--disable-triggers`), `--allow-any-name`. Logs
     go to a private temporary folder, never next to the dump.
   - `scripts/backup-verify.sh TARGET_URL`: structural checks, row counts
     against the backup file, optional comparison against the source, a
     sample of `tests/sql`, and `scripts/verify-remote.sh`. Every check
     runs; every failure is listed; the exit status is non-zero if any
     failed.
2. **Refuse the wrong target.** `backup-restore.sh` refuses a database whose
   name contains neither `restore` nor `test` unless `--allow-any-name` is
   given, and refuses to replay migrations into a schema that is not
   empty. A restore empties every table the backup holds, so the guard
   sits before anything is touched. (The guard is a name check: it stops
   slips, not intent. A real recovery into Supabase, whose database is
   named `postgres`, needs the flag, typed on purpose.)
3. **Never print credentials.** Scripts name a database by what the server
   reports (`current_database()`, the host address); a connection failure
   names only the host given, and whatever `psql`, `pg_dump` or
   `pg_restore` print passes through `backup_scrub`, which replaces every
   password the connection string carries (`user:password@`,
   `?password=`, a `key=value` conninfo's `password=`, quoted or not, as
   given, percent-decoded and unescaped) with `***`. No script reads
   `.env.local`; the URL is an argument. URLs the drill builds carry no
   credentials (libpq reads `PGUSER`/`PGPASSWORD` itself).
4. **Count rows from the backup file itself.** `pg_restore -f -` and a count
   of each `COPY` block give the exact snapshot `pg_dump` took. A count run
   against a live source a minute later would not match, and would need a
   second connection to live.
5. **The drill uses only the seeded CI database.** `scripts/backup-drill.sh`
   builds the source from the migrations, the reference, demo and example
   seeds and a new fixture, `tests/fixtures/backup-drill-activity.sql`,
   which fills the tables the seeds leave empty (a past booking walked
   through its states, a verified review with a reply, a confirmed payment
   proof, quote and offer, projecto, report, help request, plan,
   analytics and job history; identity columns included). It backs that
   up, restores it **twice into a second, empty Postgres server** (once
   per way of turning triggers off), verifies each restore against the
   backup and against the source, then proves its own guards: a
   wrongly-named target is refused untouched, and the verifier fails a
   restore that lost a row, left a trigger off, broke a foreign key or
   left a sequence behind its rows.
6. **When it runs.** `.github/workflows/restore-drill.yml`: Mondays at 05:17
   UTC, on pull requests and pushes to main that touch the migrations, the
   seeds, `tests/bootstrap`, `tests/sql`, the drill fixture, the backup
   scripts, `live-migration-status.sh` (the level probes), `db-reset.sh`
   or `verify-remote.sh`, and on demand. A failed
   scheduled run opens, or comments on, an issue "The weekly restore drill
   failed" (the only write it makes, with `issues: write` on that one job).
   The workflow holds no secret.
7. **`tests/sql` sample.** Eight files that assert RLS and grants and pass
   on a seeded database: `06_function_grants`, `09_provider_guards`,
   `10_catalog_rules`, `13_service_areas`, `16_provider_private_columns`,
   `17_sessions`, `20_table_grants`, `24_document_requirements`. Files that
   count every row of a table (`02_rls`, `21_reports`, ...) describe an
   empty database and cannot run on restored data. Each file rolls back
   what it writes, and they run after the checksums.
8. **Nothing reaches live.** No job connects to, dumps or copies the live
   database. The owner's options for Supabase backups, point-in-time
   recovery and an off-site encrypted copy are described, with their
   trade-offs, in `docs/backup-restore.md`, "What the owner must turn on";
   none is built.

## What the drill found (and this slice fixes)

1. **The documented restore lost seven tables' data.** Migrations insert
   defaults into `amenities`, `price_units`, `document_kinds`,
   `document_requirements`, `legal_documents`, `platform_settings` and
   `platform_switches`. Loading the backup on top failed on duplicate keys
   for each, `pg_restore` reported "errors ignored on restore: 7" and went
   on, and the restored database kept the defaults (launch day, emergency
   switches, published legal versions, edited amenities and document
   rules) with rows pointing at the lost ones left dangling. Fixed: the
   restore empties the backed-up tables in the load's transaction.
   Reproduced by hand before the fix on `ngz_drill_*` databases.
2. **`scripts/verify-remote.sh` had been failing since 0065 (slice 41c)**:
   its client wrote a review without having accepted the terms. Fixed in the
   script (the client accepts them first, inside its rolled-back
   transaction). This also means the post-deploy check has not been passing
   against live since 0065; the next person to run it should see it pass
   again.
3. **The backup holds no accounts** (schema `public` only): after a restore
   into a new project every `profiles` row points at a missing
   `auth.users` row. The verifier reports it as a warning
   (`--strict-auth` makes it fail). An owner decision, not fixed here.
4. **`--disable-triggers` needs a superuser,** which Supabase's `postgres`
   role is not. `--replica` is offered and drilled; neither way is yet
   rehearsed against a Supabase project.

## Accepted trade-offs and what is not here

- An inferred level cannot tell apart consecutive migrations that change
  no column: the restore loads at the first of them and replays the rest
  after the load. Replaying an already-applied migration is the lesser
  risk (skipping one loses its backfill silently); one that cannot run
  twice fails loudly, and `--level` settles it. The recorded level in
  `.meta` avoids the question.
- The older-backup case is drilled with a fake `9999` migration (a new
  table referencing `profiles`, and a backfill), not with a real backup
  taken before 0063 or 0066: the seeds only build the current schema.
- The level probes live in `scripts/live-migration-status.sh`, and
  `backup-dump.sh` reads them from there, so that file stays the one
  place a migration's probe is added. The drill fails if the recorded
  level is not the latest migration, which also catches a migration that
  forgot its probe line.

- The drill's database is small, so it proves correctness, not time. The
  RTO stays a proposal until a person times a real restore.
- The drill restores into plain Postgres with the test auth shim, not into
  Supabase. Supabase's roles, extensions schema and non-superuser
  `postgres` are described, not proven.
- `--compare-url` reads every row of every table; it is for the drill. A
  live comparison would need a second connection to live, which this slice
  does not make.
- `tests/fixtures/backup-drill-activity.sql` covers 43 of 54 tables with
  rows; the verifier lists the tables empty in the backup (for example
  `refunds`, `refund_attestations`, `session_activity`) as "not proven by
  it". Adding rows to them is cheap later.
- shellcheck and actionlint were run by hand at the review round: both
  clean on `scripts/backup-*.sh` and `restore-drill.yml` (shellcheck's
  `grep -q` under `pipefail` warnings were real and are fixed). CI does
  not run them.

## Parallel work

No UI, no migration, no lib code: nothing here touches the visitor redesign
round (slices 73–79: `app/fornecedor/[slug]`, the home page, `SupplierCard`,
`/procurar`) or its reserved migrations 0072–0076. The only shared file a
later slice may also edit is `scripts/verify-remote.sh` (a fixture block
near the top) and `README.md` (one table row).

One new expectation on every later migration, including 0072–0076: its
probe line in `scripts/live-migration-status.sh` (already the
convention) is now also what `backup-dump.sh` records as the backup's
level. The restore drill runs on every migration change and fails if the
recorded level is not the newest migration, so a migration without its
probe line fails that PR's drill.

## Rollout

1. Merge. The workflow runs on the PR itself (it touches the scripts).
2. Nothing to apply to live. No environment variable, no secret.
3. Optional, by a person: run `./scripts/verify-remote.sh` against live
   once to confirm the fix in finding 2 (it rolls back everything).

## What the owner must decide or turn on (not done here)

- Accept or change the proposed RPO/RTO (`docs/backup-restore.md`).
- Supabase plan with daily backups, and whether to add point-in-time
  recovery.
- Whether to keep an off-site encrypted copy (options A/B/C), and who holds
  the key.
- What happens to accounts after a project-loss restore without
  Supabase's own backup (today: everyone is locked out; options in
  `docs/backup-restore.md`, open question 3).
- After a restore: hold back every waiting notification, or only those
  the mail log shows as sent; and whether to extend deadlines that passed
  during the outage.
- A rehearsal into a scratch Supabase project from a seeded backup, run by
  a person, to prove `--replica` there and time it.
- Fill in the new rows of the table at the top of `docs/runbooks.md`.

## What the lawyer must add (not written here)

Listed in `docs/backup-restore.md`, "Open questions and items for the
lawyer": backups and their retention in the Política de Privacidade; how
backup retention squares with account deletion; storage outside Angola
under Lei n.º 22/11; what to tell people if a backup copy is exposed.

## Review record

Review of the first version (five findings, all verified on local
`ngz_drill_f1_*` databases against the pre-fix scripts before fixing):

1. **Medium, real: a backup older than the checkout.** Reproduced with the
   pre-fix `backup-restore.sh` and a copy of the migrations plus a fake
   `9999` (table referencing `profiles`, backfill): `ERROR: cannot truncate
   a table referenced in a foreign key constraint ... Table "drill_newer"
   references "profiles"`. Fixed as in decision 1 (level in `.meta`,
   inferred otherwise, load at the level, newer migrations after; data-only
   into a newer schema refused). The runbook no longer sends the operator
   to `live-migration-status.sh`, which cannot run when the project is
   lost. Drill step 6 (a)–(d) fails on the pre-fix scripts.
2. **Medium, real: the accounts paragraph was wrong.** Signing up again
   with a restored email is refused by `profiles_email_key`, and a reset
   needs an account. `docs/backup-restore.md` step 5, the owner question
   and `docs/runbooks.md` now say every existing person is locked out, and
   name the ways back (Supabase's own backup; re-creating accounts with
   their old ids, not built; `auth` in an off-site copy). Drill step 7
   pins both facts to the database. A docs fix: the drill step passes on
   the pre-fix scripts too, because the database behaved this way all
   along; it guards the page against drifting from it.
3. **Low, real: a password in a conninfo string or a malformed URL was
   printed.** Reproduced: `backup-verify.sh "host=... password=S3CRETkv
   ..."` printed it in the ✗ line, and `postgresql://u:S3CR%ZZET@...` made
   psql echo the token. Fixed with `backup_scrub` and
   `backup_where_given`. Drill step 8 fails on the pre-fix scripts.
4. **Low, real: logs next to the dump.** Reproduced from a `chmod 500`
   folder: `Permission denied` on `d.dump.migration.log` after the shim
   was applied. Fixed: a private `mktemp -d` folder, removed on exit.
   Drill step 6 (b) restores from a read-only folder and fails on the
   pre-fix script.
5. **Low, real: a restored outbox re-sends.** The runbook now pauses the
   cron and reviews waiting notifications and passed deadlines (new step
   7) before the app points at the restored database, and
   `backup-verify.sh` ends with `REVIEW:` lines listing them. Drill step
   6 (e) fails on the pre-fix verifier (no `REVIEW:` line).

Finishing round (25 Dec 2026): each of the five fixes was read again in
the diff against its finding above and confirmed; no new finding. Gates
on local databases `ngz_drillr_f*`, with `main` unchanged since the
branch point (1893da6): typecheck clean; lint 0 errors (34 warnings,
none in this slice's files); unit 388/388; integration 532/532;
`db:test` green (612 PASS lines, concurrency included); the drill passed
on one server and with `DRILL_RESTORE_PORT` pointing at a second, freshly
`initdb`'d PostgreSQL 17 server (67 PASS lines each, steps 1–8);
shellcheck and actionlint clean on `scripts/backup-*.sh` and
`restore-drill.yml`.

## Acceptance

- [ ] `scripts/backup-dump.sh`, `backup-restore.sh` and `backup-verify.sh`
      take a database URL argument, never print it (checked with a URL
      carrying a password), and never read `.env.local`.
- [ ] `backup-dump.sh` runs exactly `pg_dump --format=custom --data-only
      --schema=public`, writes the file mode 600, and refuses to overwrite
      without `--force`.
- [ ] `backup-restore.sh` refuses a target whose name contains neither
      `restore` nor `test` without `--allow-any-name`, changing nothing;
      refuses to replay migrations into a non-empty schema; with
      `--data-only`, refuses tables that hold rows without `--replace-data`.
- [ ] A restore replays the migrations up to the backup's level (from
      its `.meta`, `--level`, or inferred), checks the schema holds exactly
      the backup's tables and columns, empties the tables the backup holds
      and loads the data in one transaction (a failed load changes
      nothing), then applies the newer migrations so their backfills
      reach the restored rows. A wrong level, and a data-only load into a
      newer schema, are refused before any row moves.
- [ ] The restore writes nothing next to the dump; it works from a
      read-only folder.
- [ ] No script prints a password given in a URL, a query string or a
      `key=value` conninfo, even when the connection fails.
- [ ] `backup-verify.sh` lists, as `REVIEW:` lines, the notifications
      waiting in the outbox and the deadlines passed; the runbook reviews
      them, with the cron paused, before the app points at the restore.
- [ ] The runbook describes accounts after a restore without `auth` as
      the database behaves (locked out; sign-up again refused), checked
      by the drill.
- [ ] `backup-verify.sh` checks RLS on every table, the key functions, the
      double-booking constraint and concurrency trigger, no disabled
      trigger, every foreign key inside `public`, sequences past their
      rows, row counts against the backup file, and (drill only) checksums
      and catalogue against the source, eight `tests/sql` files and
      `verify-remote.sh`; lists every failure; exits non-zero on any.
- [ ] `scripts/backup-drill.sh` passes locally on `ngz_drill_*` databases,
      on one server and with `DRILL_RESTORE_PORT` pointing at a second,
      empty one, for both `--disable-triggers` and `--replica`, and
      proves its guards and the review's fixes (steps 6–8).
- [ ] `.github/workflows/restore-drill.yml` runs weekly, on changes to the
      migrations and backup scripts, and on demand; installs the
      PostgreSQL 17 client; uses only its own service databases; opens an
      issue when a scheduled run fails.
- [ ] `scripts/verify-remote.sh` passes on a database carrying 0065.
- [ ] `docs/backup-restore.md`: RPO/RTO proposals, "What the owner must
      turn on" (daily backups, point-in-time recovery, off-site copy
      options with trade-offs), the step-by-step restore, what the drill
      found, lawyer items. `docs/runbooks.md`: a restore runbook and new
      rows in the on-call table.
- [ ] No migration; typecheck, lint and unit tests green.

## Hand check

No screen changes, so no 390px check. The drill was run end to end
locally, on one server and with a second, freshly `initdb`'d server, and
passed both times.
