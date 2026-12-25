# Slice 70b — Daily encrypted off-site backup to Cloudflare R2

## Problem

NGUEZA runs on Supabase's free plan, which keeps no backup the owner can
restore. Until now the only copy of the live data was the live database
itself: a bad data fix, a deleted project, a suspended account or a
mistaken migration would lose every client, parceiro, booking, review and
payment proof for good.

The owner approved (25 December 2026) a daily backup to storage at another
provider, Cloudflare R2, staying on the free plan. This slice builds it. It
is the only backup of live data, so it must work unattended, tell the
owner when it does not, and be restorable by the owner alone.

`docs/backup-restore.md` already sets the strategy: the schema comes from
`supabase/migrations`, the data from a data-only dump. Slice 70a (branch
`slice/70a-restore-drill`) scripts that restore and drills it weekly in CI on
a seeded database. This slice takes the same strategy off-site.

## What it does

`.github/workflows/offsite-backup.yml`, daily at 03:15 UTC (after the 02:30
daily cron) and on demand, in the GitHub environment `backups`:

1. `scripts/offsite-backup/check-config.sh`: with none of the six secrets
   set (before setup), a `::notice::` and the step summary say nothing was
   backed up and the job succeeds. With some set and others missing, or a
   public key that is not exactly `age1...`, it fails with an `::error::`
   naming what to fix, so a broken setup opens «Backup falhou».
2. `install-pg-client.sh`: asks the server its `server_version_num` and
   installs the matching `postgresql-client-NN` from the official PGDG apt
   repository (signing key fingerprint checked), plus `age` from Ubuntu.
3. `dump.sh`: `pg_dump --data-only` of schema `public`, `auth.users` and
   `auth.identities` → row counter → `gzip` → `age -r <public key>` → file.
   No plaintext touches the disk. Writes a manifest. Fails, keeping
   nothing, if `auth.users`, `public.profiles`, `public.categories` or
   `public.locations` is empty: that is not the live database.
4. `upload.sh`: uploads to `daily/YYYY/MM/DD/ngueza-<stamp>.sql.gz.age` (and
   `monthly/YYYY/MM/` on the 1st), then checks each object exists, has the
   right size and starts with the age header; fails the run (keeping the
   object) if the backup is under 2 KB or under half the previous backup's
   size or row count. Neither step prints a size or a row count: the
   repository and its run logs are public. The summary shows the object
   and its sha256.
5. `prune.sh`: retention in code, dry run unless enabled.
6. On failure, a separate job opens or comments on the issue «Backup falhou»
   with the run's link only.

`scripts/offsite-backup/restore-from-r2.sh` is for the owner, on their own
machine: download (or a local file) → check size and sha256 against the
manifest → decrypt once to check every line and row count without loading →
replay the migrations into a fresh database → decrypt again and load in one
transaction with triggers off → compare every table's count with the
manifest.

## Decisions, with reasons

1. **A dedicated role `backup_reader` with `BYPASSRLS`, `pg_read_all_data`
   and read-only sessions, not the `postgres` role.** `pg_dump` turns row
   security off for its session and fails on the first table with a policy
   unless the role can bypass RLS; every NGUEZA table has RLS. Supabase
   documents exactly this role for `pg_dump`
   ([KB: "pg_dump fails with 'query would be affected by row-level
   security policy'"](https://supabase.com/kb/troubleshooting/pg_dump-fails-with-query-would-be-affected-by-row-level-security-policy)):
   `create role ... login password ... bypassrls; grant pg_read_all_data
   ...; alter role ... set default_transaction_read_only = on`. Supabase
   restricts changing attributes of its *reserved* roles (`postgres`
   included) but lets `postgres` set them on roles it creates, and nothing in
   that article limits it to paid plans. Least privilege: it can read
   every row and write nothing by default; it owns nothing, cannot create
   roles, cannot change the schema. It is the job's only database
   credential. Not yet run on the live project (engineering never connects
   to it): if `create role ... bypassrls` is refused there, the documented
   fallback is the `postgres` connection string, with the risks in
   `docs/backup-offsite.md` §3.
2. **`auth.users` and `auth.identities` are in the dump.** Every `profiles`
   row references `auth.users` (0015); without accounts a project-loss
   restore leaves nobody able to sign in (70a's finding 2). `pg_read_all_data`
   reads them without any grant on `auth` (which hosted Supabase does not
   allow `postgres` to give). Sessions, refresh tokens and MFA factors are
   left out: sessions would be stale, and second-factor secrets should not
   travel; administrators enrol MFA again after such a restore.
3. **Plain SQL inside gzip, not pg_dump's custom format.** It streams
   through a pipe into age (custom format to stdout works too, but row
   counts would need a second pass over the decrypted data), and it lets
   the row counter read the stream as it passes. Restoring needs only
   `psql`. 70a's scripts read custom format; the drill can restore this
   format by decrypting it and feeding it to `psql` the same way
   `restore-from-r2.sh` does, or a later slice can teach `backup-restore.sh`
   a `--plain` input.
4. **age, to a public key.** The runner only ever holds the public key, so
   a stolen GitHub secret or R2 token cannot read a single backup. One file,
   no configuration, audited format; the header is plain text so the job
   can check it without the key. The key must be a classic X25519 key
   (`age-keygen -pq=false`): Ubuntu 24.04's age (1.1) cannot encrypt to the
   post-quantum keys age 1.3+ makes by default. The job tests the key and
   says so if it cannot use it.
5. **The manifest is stored in plain JSON, next to the backup.** It holds
   sizes, sha256, the age key's fingerprint, the migration and commit the
   backup was taken at, and per-table row counts. None of that is personal
   data, and the job must read the previous manifest to spot a shrinking
   backup without the private key. Counts do reveal business volume (how
   many bookings, parceiros): a trade-off of this design, listed below for
   the owner to confirm; table contents never appear. They stay in the
   private bucket: the run log, the step summary and the failure message
   carry no size and no count (a shrink is reported as a percentage),
   because this repository's run logs are public. Because the manifest sits in
   the same bucket, someone with write access could replace both file and
   manifest; the sha256 is also written to the GitHub run summary, which
   lives elsewhere, and the restore script asks the owner to compare.
6. **AWS CLI, not rclone.** It is preinstalled on GitHub's Ubuntu runners
   (no third-party download), speaks R2's S3 API, and Cloudflare documents
   it for R2. Run with no config files, region `auto`, and
   `AWS_REQUEST_CHECKSUM_CALCULATION=when_required`, which Cloudflare asks
   for with recent CLIs.
7. **Upload verification reads back only the first 64 bytes** (age header)
   and the object's size, not the whole file: a full download every night
   would double egress for no extra assurance over size + header + the
   owner's monthly rehearsal, which decrypts everything.
8. **A smaller backup is kept, but fails the run.** A mass deletion is
   exactly what a backup must capture; refusing to upload it would lose
   the evidence. Failing the run makes the owner look.
9. **Retention is `prune.sh`, not an R2 lifecycle rule.** GitHub disables
   a public repository's scheduled workflows after 60 days without
   activity; nothing then runs and nothing fails. A lifecycle rule would
   keep deleting meanwhile and, after 35 days, leave no daily backup.
   `prune.sh` runs only after a verified upload, always keeps the newest
   seven daily backups, and deletes only when asked (`prune` input, or
   `BACKUP_PRUNE_APPLY=1`, which the owner sets after the first
   rehearsal). The docs tell the owner not to add a deleting lifecycle
   rule, and how to spot and undo a disabled schedule.
10. **The issue is opened by a separate job** with `issues: write` and no
    secrets; the backup job has `contents: read` only. The issue carries the
    run's link, never a log line.
11. **The restore refuses anything but a local database named for
    restores** unless `--i-know-this-is-not-live` is passed, checked before
    connecting, and `scan-dump.py` validates every non-data line of the
    decrypted dump against the statements pg_dump writes in a data-only
    dump before loading anything. It reads the bytes the way psql will:
    any carriage return (psql also ends COPY data on `\.` + CR) or NUL
    rejects the file, no backslash is allowed outside table data except
    pg_dump's `\restrict` lines, and `standard_conforming_strings` may
    only be `on`. With that, and `ON_ERROR_STOP` on the load, a forged or
    corrupted backup cannot run a psql meta-command or `COPY ... TO
    PROGRAM` on the owner's laptop.
12. **The age public key is a secret, not a variable.** It is not secret,
    but this repository is public and GitHub prints each step's `env:` in
    the run log, masking only secrets. The likeliest setup mistake is
    pasting the private key where the public one goes; as a secret it stays
    masked while `check-config.sh` refuses it.
13. **Files live under `scripts/offsite-backup/` and `docs/backup-offsite.md`**
    so they do not collide with 70a's `scripts/backup-*.sh`; only a short link
    is added to `docs/backup-restore.md`.

## Threat model

| Threat | What it gives the attacker | Mitigation |
|---|---|---|
| **Stolen R2 token** (object read/write on the bucket) | The encrypted backups and their manifests. Can delete or overwrite them. | Ciphertext only; the private key is never in GitHub or R2. Token scoped to one bucket. Owner can enable R2 bucket lock (retention) so objects cannot be deleted before N days; manifests reveal row counts only. Rotate the token (doc). |
| **Stolen GitHub secret / compromised `backups` environment** | `BACKUP_DATABASE_URL`: read access to every row of live, including emails, phones and `auth.users` password hashes. The R2 token as above. | Dedicated role, read-only by default, no write privileges granted, cannot change roles or schema; `connection limit 2`. Environment restricted to `main`. Rotate the password (doc). It cannot decrypt past backups. Residual: a read credential for live data exists in GitHub; that is the price of an automated backup on the free plan. |
| **Leaked logs** (the repository is public, so are its run logs) | Whatever a step prints. | No `set -x`; the URL is split into `PG*` variables, never on a command line; every derived value (user, password, host, account id, endpoint, bucket) is `::add-mask::`ed; a URL that cannot be parsed is reported without the parser's message, which quotes part of it; the age key is a secret, so even a private key pasted by mistake is masked; tests assert no password is printed. No size or row count is printed, only the object name, the sha256 and the number of tables. The failure issue carries the run link only. |
| **Lost age private key** | Nothing to an attacker; to NGUEZA, every backup becomes unreadable. | Two copies: password manager and an offline copy (doc). The monthly rehearsal proves the key still decrypts. Rotation keeps the old key until its last backup expires. |
| **Compromised action or runner image** | Code running with the job's secrets. | One third-party action, `actions/checkout`, pinned to a full commit SHA with `persist-credentials: false`; no other actions; PGDG key fingerprint checked; tools from apt only. Secrets passed to the steps that need them, not job-wide. |
| **Forged or corrupted backup handed to the restore** | Code execution on the owner's laptop via psql meta-commands or `COPY ... TO PROGRAM`. | sha256 against the manifest; every non-data line checked against pg_dump's data-only vocabulary before anything loads; loads only into a local scratch database by default. |
| **A backup silently shrinks** (bug, mass deletion, wrong database) | Months of empty backups nobody notices. | Size floor and 50% size/row comparison with the previous manifest fail the run and open the issue. On the first run, with nothing to compare with, the dump fails if the accounts, profiles, categories or locations are empty. |
| **The backup stops without failing** (a broken setup, a disabled schedule) | No new backups and no red run. | A partly set or malformed setup fails the run. A disabled schedule cannot be detected from inside it: retention never deletes without a new backup, and the monthly checklist looks for the *Enable workflow* banner and an object and sha256 on last night's summary. |

## Accepted trade-offs

- **RPO 24 hours.** Up to a day of bookings can be lost. Point-in-time
  recovery needs a paid plan.
- **A live read credential lives in GitHub.** Mitigated, not eliminated.
- **Row counts are visible** to whoever can read the bucket (never in the
  public run logs).
- **Removing all six secrets at once** (or renaming the environment) looks
  like "not set up yet": green, with «Nothing was backed up» on the
  summary. Only the monthly checklist catches it.
- **GitHub disables the schedule after 60 quiet days** in a public
  repository. Detected by the monthly checklist, not by the job.
- **Photos and documents are not in it** (MinIO/Cloudflare Images, slice 05).
- **A restore into a real Supabase project is not rehearsed**: loading
  `auth.users` into a project whose GoTrue version differs, and
  `session_replication_role` as the non-superuser `postgres`, are open, as
  in 70a. The owner's rehearsal is into a local database.
- **Classic, not post-quantum, age keys** until the runner's age can use them.

## Acceptance checklist

- [ ] `offsite-backup.yml`: daily 03:15 UTC + `workflow_dispatch`, environment
      `backups`, `permissions: {}` with `contents: read` (backup) and
      `issues: write` (notify job only), concurrency group, timeouts,
      `set -euo pipefail`, every action pinned to a commit SHA.
- [ ] With no secret set, the job exits 0 with a `::notice::` naming the six
      and a summary saying nothing was backed up; with some set and others
      missing, or a malformed public key, it fails with an `::error::`
      naming what to fix (`tests/offsite-backup/missing-secrets.sh`, in CI).
- [ ] The age public key, like every credential, is read from `secrets`,
      never `vars`.
- [ ] `pg_dump` major matches the server, from PGDG.
- [ ] dump | gzip | age, nothing in clear on disk; manifest with sha256,
      bytes, per-table counts.
- [ ] Upload to `daily/` and, on the 1st, `monthly/`; verified size and age
      header; fails on a suspiciously small backup, and on a first backup
      of an empty database; no size or row count in the log or summary.
- [ ] Prune step, dry run by default.
- [ ] «Backup falhou» issue on failure, run link only.
- [ ] `restore-from-r2.sh`: download or file, sha256, migrations, load, counts;
      refuses non-local or non-"restore" targets without the flag; prints no
      credential; refuses forged dumps, including `\.` + CR and
      `standard_conforming_strings = off` (`tests/offsite-backup/scan-dump.sh`,
      in CI).
- [ ] `docs/backup-offsite.md` and a link from `docs/backup-restore.md`.
- [ ] `tests/offsite-backup.sh` passes locally (MinIO or stub), shellcheck
      and actionlint clean; `npm run typecheck` and `npm run lint` pass.

## Owner actions

In `docs/backup-offsite.md`, in order: create the private R2 bucket and a
bucket-scoped token; generate the age key pair (`-pq=false`) and store the
private key twice; create `backup_reader` on Supabase; build the session
pooler connection string; create the `backups` environment and add the
six secrets (the public key included); run the workflow once by hand and
check its summary shows an object and a sha256; rehearse a restore on the
laptop; then set the variable `BACKUP_PRUNE_APPLY=1`; add **no** R2
lifecycle rule that deletes objects; put the monthly rehearsal in the
calendar. Decide with the lawyer what the Política de Privacidade says
about the copy (70a lists the questions).

## Review record

**25 December 2026, review of the first version** (nine findings: two
important, four medium, one low, two nits; all fixed). "Fails before"
means the new test was run against the first version's scripts and failed.

1. *The restore's pre-load scanner could be bypassed* (important). awk
   ended a COPY block only on a line that is exactly `\.`; psql also ends
   it on `\.` + CR, so a forged dump could hide `\! <command>` after such a
   line, and the scanner counted it as a row. Confirmed by hand with psql
   17: the command runs. A second bypass of the same kind:
   `SET standard_conforming_strings = off` with `setval('a\', ...)` puts
   psql inside a string while the scanner thinks the lines below are table
   data. **Fixed:** `scripts/offsite-backup/scan-dump.py` replaces the awk
   and reads the bytes as psql does (decision 11). `tests/offsite-backup.sh`
   forges both, into a table no foreign key points at, so without the check
   the load reaches the command; against the first version both were
   loaded and `FORGED_MARKER` was created. `tests/offsite-backup/scan-dump.sh`
   (new, in CI) covers twelve forged forms and a genuine dump.
2. *A missing or malformed setting left a green no-op* (important), with
   only a notice, and the docs called any green tick a backup. **Fixed:**
   no secret at all is "not set up" (green, notice, summary «Nothing was
   backed up»); some but not all, or a key that is not exactly `age1...`
   (the whole `Public key: ...` line, a trailing space, two lines), fails
   with an `::error::` and so opens «Backup falhou». The docs' step 6 says a
   run worked only when the summary shows an object and a sha256.
   `missing-secrets.sh` fails before. Residual, accepted: all six removed
   at once looks like "not set up" (trade-offs).
3. *The public key was a variable, printed unmasked in the public run log*
   (medium), so a private key pasted there by mistake would be published
   before the check refused it. **Fixed:** it is a secret (decision 12);
   `missing-secrets.sh` fails if any setting but `BACKUP_PRUNE_APPLY` is read
   from `vars`. Fails before.
4. *GitHub disables a quiet public repository's schedules after 60 days,
   and the recommended lifecycle rule would then delete every daily backup*
   (medium). **Fixed in the docs and design** (decision 9): no deleting
   lifecycle rule, retention only in `prune.sh` after a verified upload, a
   section «If the nightly runs stop», and the monthly checklist looks for
   the *Enable workflow* banner. Not testable from inside the workflow;
   the retention test (item 9) covers the guard that remains.
5. *A malformed database URL leaked the start of its password* (medium):
   urlsplit's message quotes the "port" it could not read. **Fixed:**
   `lib.sh` reports a fixed message, and the docs say how to
   percent-encode the fallback `postgres` password. `missing-secrets.sh`
   tries passwords with `#` and `/`; fails before (it printed `Secr3t`).
6. *No row check on a first backup* (medium): a fresh or staging project
   passed green and became the baseline. **Fixed:** `dump.sh` fails if
   `auth.users`, `public.profiles`, `public.categories` or
   `public.locations` is empty (`OB_NONEMPTY_TABLES`). The e2e dumps an
   empty migrated database as a first backup; fails before.
7. *Sizes and row counts in the public run log and summary* (low).
   **Fixed:** none printed; a shrink is a percentage. The e2e greps the
   dump log, upload log and summary for the byte count and for
   `N rows`/`N bytes`; fails before.
8. *The real-restore command put the new production password on the
   command line* (nit). **Fixed:** the docs read it into
   `RESTORE_DATABASE_URL` with `read -rs`; the script's usage says so. Docs
   only.
9. *The default "keep the newest seven" guard was never tested* (nit).
   **Fixed:** the retention step now runs with the default guard on six old
   and three recent daily backups and expects exactly the two oldest
   listed. With `prune.sh` changed to keep only one, the test fails.

Also: `tests/offsite-backup.sh` takes `OB_TEST_PREFIX`, so parallel runs on
one machine use their own databases and roles.
