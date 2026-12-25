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

1. `scripts/offsite-backup/check-config.sh`: if any of the six settings is
   missing, a `::notice::` names what to add and the job succeeds.
2. `install-pg-client.sh`: asks the server its `server_version_num` and
   installs the matching `postgresql-client-NN` from the official PGDG apt
   repository (signing key fingerprint checked), plus `age` from Ubuntu.
3. `dump.sh`: `pg_dump --data-only` of schema `public`, `auth.users` and
   `auth.identities` → row counter → `gzip` → `age -r <public key>` → file.
   No plaintext touches the disk. Writes a manifest.
4. `upload.sh`: uploads to `daily/YYYY/MM/DD/ngueza-<stamp>.sql.gz.age` (and
   `monthly/YYYY/MM/` on the 1st), then checks each object exists, has the
   right size and starts with the age header; fails the run (keeping the
   object) if the backup is under 2 KB or under half the previous backup's
   size or row count.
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
   the owner to confirm; table contents never appear. Because the manifest sits in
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
9. **Retention is an R2 lifecycle rule, plus `prune.sh` in dry run.** The
   rule needs no credential and no code; the script exists for a bucket
   without one, always keeps the newest seven daily backups, and deletes
   only when asked (`prune` input, or `BACKUP_PRUNE_APPLY=1`).
10. **The issue is opened by a separate job** with `issues: write` and no
    secrets; the backup job has `contents: read` only. The issue carries the
    run's link, never a log line.
11. **The restore refuses anything but a local database named for
    restores** unless `--i-know-this-is-not-live` is passed, checked before
    connecting, and it validates every non-data line of the decrypted dump
    against the statements pg_dump writes in a data-only dump before loading
    anything. A forged or corrupted backup cannot run a psql meta-command or
    `COPY ... TO PROGRAM` on the owner's laptop.
12. **Files live under `scripts/offsite-backup/` and `docs/backup-offsite.md`**
    so they do not collide with 70a's `scripts/backup-*.sh`; only a short link
    is added to `docs/backup-restore.md`.

## Threat model

| Threat | What it gives the attacker | Mitigation |
|---|---|---|
| **Stolen R2 token** (object read/write on the bucket) | The encrypted backups and their manifests. Can delete or overwrite them. | Ciphertext only; the private key is never in GitHub or R2. Token scoped to one bucket. Owner can enable R2 bucket lock (retention) so objects cannot be deleted before N days; manifests reveal row counts only. Rotate the token (doc). |
| **Stolen GitHub secret / compromised `backups` environment** | `BACKUP_DATABASE_URL`: read access to every row of live, including emails, phones and `auth.users` password hashes. The R2 token as above. | Dedicated role, read-only by default, no write privileges granted, cannot change roles or schema; `connection limit 2`. Environment restricted to `main`. Rotate the password (doc). It cannot decrypt past backups. Residual: a read credential for live data exists in GitHub; that is the price of an automated backup on the free plan. |
| **Leaked logs** | Whatever a step prints. | No `set -x`; the URL is split into `PG*` variables, never on a command line; every derived value (user, password, host, account id, endpoint, bucket) is `::add-mask::`ed; tests assert no password is printed. Only table names and counts are printed, never contents. The failure issue carries the run link only. |
| **Lost age private key** | Nothing to an attacker; to NGUEZA, every backup becomes unreadable. | Two copies: password manager and an offline copy (doc). The monthly rehearsal proves the key still decrypts. Rotation keeps the old key until its last backup expires. |
| **Compromised action or runner image** | Code running with the job's secrets. | One third-party action, `actions/checkout`, pinned to a full commit SHA with `persist-credentials: false`; no other actions; PGDG key fingerprint checked; tools from apt only. Secrets passed to the steps that need them, not job-wide. |
| **Forged or corrupted backup handed to the restore** | Code execution on the owner's laptop via psql meta-commands or `COPY ... TO PROGRAM`. | sha256 against the manifest; every non-data line checked against pg_dump's data-only vocabulary before anything loads; loads only into a local scratch database by default. |
| **A backup silently shrinks** (bug, mass deletion, wrong database) | Months of empty backups nobody notices. | Size floor and 50% size/row comparison with the previous manifest fail the run and open the issue. |

## Accepted trade-offs

- **RPO 24 hours.** Up to a day of bookings can be lost. Point-in-time
  recovery needs a paid plan.
- **A live read credential lives in GitHub.** Mitigated, not eliminated.
- **Row counts are visible** to whoever can read the bucket.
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
- [ ] With any setting missing, the job exits 0 with a `::notice::` naming it
      (`tests/offsite-backup/missing-secrets.sh`, in CI).
- [ ] `pg_dump` major matches the server, from PGDG.
- [ ] dump | gzip | age, nothing in clear on disk; manifest with sha256,
      bytes, per-table counts.
- [ ] Upload to `daily/` and, on the 1st, `monthly/`; verified size and age
      header; fails on a suspiciously small backup.
- [ ] Prune step, dry run by default.
- [ ] «Backup falhou» issue on failure, run link only.
- [ ] `restore-from-r2.sh`: download or file, sha256, migrations, load, counts;
      refuses non-local or non-"restore" targets without the flag; prints no
      credential.
- [ ] `docs/backup-offsite.md` and a link from `docs/backup-restore.md`.
- [ ] `tests/offsite-backup.sh` passes locally (MinIO or stub), shellcheck
      and actionlint clean; `npm run typecheck` and `npm run lint` pass.

## Owner actions

In `docs/backup-offsite.md`, in order: create the private R2 bucket and a
bucket-scoped token; generate the age key pair (`-pq=false`) and store the
private key twice; create `backup_reader` on Supabase; build the session
pooler connection string; create the `backups` environment and add the
five secrets and one variable; run the workflow once by hand; rehearse a
restore on the laptop; set the lifecycle rule; put the monthly rehearsal in
the calendar. Decide with the lawyer what the Política de Privacidade says
about the copy (70a lists the questions).
