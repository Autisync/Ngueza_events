# Backup and restore

> **Off-site copy (slice 70b):** a nightly, encrypted copy of the live data
> goes to Cloudflare R2 once the owner switches it on. Setup, restore and
> rehearsal: `docs/backup-offsite.md`.

How NGUEZA's database is backed up, how it is restored, and how we know the
restore works. The procedure was first rehearsed by hand against the live
project on 2026-08-30. Since slice 70a it is scripted, and a CI drill runs it
every week on a seeded database (`.github/workflows/restore-drill.yml`).

**Contents**

1. [Targets: RPO and RTO (proposals)](#targets-rpo-and-rto-proposals)
2. [What the owner must turn on](#what-the-owner-must-turn-on)
3. [The strategy: schema from migrations, data from a dump](#the-strategy-schema-from-migrations-data-from-a-dump)
4. [Taking a backup](#taking-a-backup)
5. [Restoring, step by step](#restoring-step-by-step)
6. [Verifying a restore](#verifying-a-restore)
7. [The weekly drill](#the-weekly-drill)
8. [What the drill found](#what-the-drill-found)
9. [Open questions and items for the lawyer](#open-questions-and-items-for-the-lawyer)
10. [Why not a full schema+data dump](#why-not-a-full-schemadata-dump)

---

## Targets: RPO and RTO (proposals)

These are **proposals for the owner to accept or change**, not commitments.
Nothing in this repository enforces them.

- **RPO** (recovery point objective): how much recent data we can afford to
  lose, measured back from the moment of failure.
- **RTO** (recovery time objective): how long the site may be down or
  read-only while we restore.

| Stage | RPO | RTO | What it needs |
|---|---|---|---|
| Now, before real bookings | 24 hours | 1 working day | Supabase's daily backups (paid plan) and this runbook |
| Once parceiros take real bookings | 15 minutes or less | 4 hours | Point-in-time recovery (paid add-on), and a person on call who has run the restore once |
| Later, if the owner wants a copy outside Supabase | 24 hours for that copy | 1 working day from that copy | An encrypted off-site copy (below) and a drill against it |

The RTO is a guess until someone times a real restore. The CI drill takes
seconds because its database is small; a live restore takes longer, mostly
in the data load and in pointing Vercel at the restored database.

## What the owner must turn on

Engineering cannot switch these on: they are plan and billing choices in the
Supabase dashboard, and decisions about where personal data is kept. Check
Supabase's current pricing and docs before deciding; the descriptions below
are how Supabase described these features when this was written, not
something this repository has verified.

### 1. Supabase's daily backups (paid plan)

- **What it is:** Supabase takes a backup of the whole database every day
  and keeps it for a number of days that depends on the plan (about a week
  on Pro, longer on higher plans). The free plan offers no backup you can
  restore yourself.
- **What it covers:** the whole database: our `public` schema **and** the
  `auth` schema (accounts, sign-in identities), roles and extensions.
  Restoring one puts the whole project back to that day.
- **What it does not cover:** photos and documents (they live in MinIO and
  Cloudflare, not in Supabase Storage), anything written since that backup
  (up to 24 hours of bookings, reviews and messages), and the case where the
  project itself is deleted: as far as we know, deleting a project deletes
  its backups too.
- **Where:** Supabase dashboard → the project → Database → Backups.

### 2. Point-in-time recovery (paid add-on)

- **What it is:** Supabase keeps the database's change log continuously, so
  the project can be restored to any moment in the retention window
  (Supabase has described the gap as about two minutes). It replaces the
  daily backups while it is on.
- **What it covers:** the same as the daily backups, to the minute instead
  of the day. This is what makes an RPO of minutes possible: "restore to
  14:02, just before the bad data fix".
- **Trade-offs:** a monthly cost on top of the plan, and Supabase requires a
  minimum compute size for it. A restore still replaces the whole project.

### 3. Optional: an encrypted copy outside Supabase

Supabase's backups live in the same account as the project. They do not
help if the account is lost, suspended for billing, or the project is
deleted by mistake. A copy elsewhere covers that. It is optional; the
options are:

| Option | What it is | For | Against |
|---|---|---|---|
| **A. None** | Rely on Supabase's backups only | Nothing new to run, no second copy of personal data | No recovery if the Supabase account or project is lost |
| **B. Manual monthly copy** | A person runs `scripts/backup-dump.sh` (and the auth export, below) before risky work and once a month, encrypts the file and its `.meta` together, keeps them offline | No automation holding database credentials | Depends on someone remembering; up to a month of data lost |
| **C. Scheduled encrypted copy** (built in slice 70b, see `docs/backup-offsite.md`) | A scheduled job dumps the data, encrypts it to a public key (for example with `age`), and uploads it to storage at another provider (for example Cloudflare R2 or Backblaze B2) with retention and object lock | Daily, survives losing the Supabase account | A machine holds a read credential for the live database; the private key must be kept safe and offline, or the copies are useless; costs a little; is itself personal data to protect |

Whatever is chosen:

- The copy holds every client's and parceiro's personal data. Where it is
  kept, who can open it and for how long are data-protection questions for
  NGUEZA and its lawyer, not engineering ones (see
  [the items for the lawyer](#open-questions-and-items-for-the-lawyer)).
- Encrypt before the file leaves the machine that made it, and keep the key
  somewhere the copy is not.
- `scripts/backup-dump.sh` copies schema `public` only. A copy meant to
  survive losing the project also needs the accounts in `auth`, or every
  existing client and parceiro is locked out after a restore: they cannot
  sign in, reset a password or sign up again (see
  [step 5](#restoring-step-by-step)). The off-site job of slice 70b
  copies `auth` as well (`docs/backup-offsite.md`).
- A copy is only proven by restoring it. `scripts/backup-restore.sh` and
  `scripts/backup-verify.sh` work on any copy; restoring a live copy is
  something a person does, on a machine they control, never CI.

**Only the off-site job (`.github/workflows/offsite-backup.yml`, slice 70b)
reads the live database on a schedule**, and only after the owner gives it
its own read-only role and keys (`docs/backup-offsite.md`). The CI drill
uses only a database it builds from the migrations and the seeds.

---

## The strategy: schema from migrations, data from a dump

Two separate things make up this database, and they need two separate
recovery paths:

- **Schema**: every table, policy, function and trigger. Its source of
  truth is `supabase/migrations/*.sql`, which CI applies to an empty
  database on every push. There is no reason to carry it inside a backup
  file as well; doing so fights Supabase's own extension and role
  management (see the last section).
- **Data**: the rows themselves, which a migration replay can never
  recreate. This is what the backup holds.

So: **restore into an empty database by replaying the migrations, then load
a data-only dump.** Not a full `pg_dump` of everything.

## Taking a backup

```bash
./scripts/backup-dump.sh "$SOURCE_URL" "ngueza-$(date +%Y%m%d).dump"
```

- `SOURCE_URL` is the database to back up. Against Supabase, use the
  **session** pooler (port 5432), not the transaction pooler: `pg_dump`
  needs one long-lived connection. Paste it from the password manager into
  the shell; the script never prints it.
- It runs exactly `pg_dump --format=custom --data-only --schema=public`. The
  file is written readable by its owner only (it holds personal data), and
  the script refuses to overwrite an existing one without `--force`.
- `pg_dump` must be at least the server's major version (17 today). The
  script checks and says which client to install.
- The warning about circular foreign keys on `categories`, `locations`,
  `project_types` and `project_type_needs` is expected and filtered out.
  They are trees (`parent_id`), the shape CLAUDE.md requires, and they are
  why the restore loads with triggers off.

Beside the dump it writes `ngueza-YYYYMMDD.dump.meta`, a few lines with no
credentials: when the backup was taken, the dump's sha256, and the
**migration level** the database was at, read with the same read-only
probes as `scripts/live-migration-status.sh`. The restore needs that level
(next section). **Keep the two files together**, and encrypt and copy them
together. Without the `.meta` the restore still works: it infers the level
from the columns the dump holds, which is less exact (see step 4).

Take the backup from a checkout at least as new as what production runs:
the probes know only the migrations in the checkout, so an older checkout
records its own last migration, and the restore's column check then
refuses that level until `--level infer` is passed.

What the file does **not** hold: the `auth` schema (accounts and sign-in
identities). See [step 5](#restoring-step-by-step).

## Restoring, step by step

First choice in an incident is **Supabase's own restore** (daily backup or
point in time), from the dashboard: it brings back `auth` too. Use this
procedure when that is not available: the project is gone, the account is
lost, or the data must move to another Postgres host.

1. **Stop new writes.** If the site is still up, switch on *Suspender novos
   pedidos de reserva* and *Suspender a criação de contas* (admin
   dashboard), with a public message.
2. **Get an empty database.** A new Supabase project in the same region
   (`eu-west-1`) is the usual target. Its schema `public` must be empty.
3. **Check the backup file:** `pg_restore --list ngueza-YYYYMMDD.dump | head`.
   It must list `TABLE DATA public ...` entries. `cat
   ngueza-YYYYMMDD.dump.meta` shows when it was taken and at which
   migration.
4. **Restore schema and data** from a checkout of `main`, or of the commit
   production runs (Vercel shows it on the production deployment; it does
   not need the lost database). It must have at least the migration the
   backup was taken at: the script says so and stops if not.

   ```bash
   ./scripts/backup-restore.sh "$TARGET_URL" ngueza-YYYYMMDD.dump --allow-any-name --replica
   ```

   - It replays the migrations **up to the backup's level**, each in its
     own transaction, and checks the schema then holds exactly the tables
     and columns the backup holds. Then, in one transaction, it empties
     the tables the backup holds and loads the data with triggers off. If
     the load fails, nothing is changed. Last, it applies the migrations
     **newer than the backup**, each in its own transaction, with triggers
     on, as they were applied to live: their backfills (for example
     0063's copy of `profiles.email`, 0066's `content_hides` for hidden
     reviews) reach the restored rows, and a new table referencing a
     backed-up one is created only after the load has refilled it.
   - The level comes from the `.meta` file beside the dump, if its sha256
     matches. `--level NNNN` overrides it; `--level infer` ignores it.
     Inferred, the level is the first migration after which the schema
     holds exactly the backup's columns. A later migration that changes no
     column cannot be told apart from it, so it runs again after the load;
     one that cannot run twice fails there, loudly, and `--level` settles
     it. A wrong level is refused by the column check before any row is
     loaded; recreate the target empty and run again.
   - `--allow-any-name` because a Supabase database is called `postgres`;
     the script otherwise refuses any target whose name does not contain
     `restore` or `test`.
   - `--replica` turns triggers off with `session_replication_role =
     replica`. The runbook's original way, `pg_restore --disable-triggers`,
     needs a superuser, and the `postgres` role on Supabase is not one.
     Supabase documents `session_replication_role = replica` for its own
     restores. The drill proves both ways on plain Postgres; neither has yet
     been rehearsed against a Supabase project (an
     [open question](#open-questions-and-items-for-the-lawyer)).
   - It writes nothing next to the dump (logs go to a private temporary
     folder), so the dump can sit on a read-only or encrypted volume.
   - **Do not run `seed/reference/` before or after a restore.** The backup
     already holds the reference rows as they were on the day: categories
     an administrator opened, renamed or re-iconed, cross-listings, project
     types. The seed files are for a new, empty project only
     (`docs/supabase.md`).
5. **Accounts.** The backup has no `auth` schema, so every restored
   `profiles` row points at an account that does not exist. Until accounts
   come back, **every existing client and parceiro is locked out**, and
   the usual ways back do not work:
   - *Sign in* and *reset password* need the account, which is gone.
   - *Signing up again* with the same email fails: creating the account
     makes a new profile with a new id and the same email, the database
     refuses the duplicate email (`profiles_email_key`), and the sign-up
     is rolled back. The drill checks this.
   - Their bookings, listings and reviews stay attached to the old
     profiles, which nobody can reach.

   What does bring people back:
   - **Supabase's own backup or point-in-time recovery**, if there is one:
     it restores `auth` with everything else. The only way that keeps
     passwords.
   - **Re-creating each account with its old id.** An account created
     with the same id (and email) as a restored profile keeps that
     profile and everything attached to it (the database's sign-up
     trigger leaves an existing profile alone; the drill checks this);
     the person then sets a new password from `/recuperar`.
     Whether Supabase's admin API accepts a chosen id, and a script to do
     it for every profile, have **not been built or tested**: engineering
     work to do before relying on it, and an
     [open question](#open-questions-and-items-for-the-lawyer).
   - Restoring `auth` from the off-site copy (slice 70b copies it; see
     `docs/backup-offsite.md`, "Restoring for real").

   Keep *Suspender a criação de contas* on until this is settled: a
   sign-up with a restored email fails anyway, and one with a new email
   creates a second, empty account for the same person.
6. **Verify** (next section).
7. **Before the app runs against the restored database, review what it
   would do at once.** The cron jobs act on whatever database the app
   points at, at their next tick, so pause the `ngueza-cron` Worker (or
   the Portainer cron containers) first. Then go through the verifier's
   `REVIEW:` lines:
   - **Notifications waiting in `notification_outbox`.** The backup
     brought the outbox back as it was: rows sent after the backup was
     taken are `pending` again, and the notify job would email clients and
     parceiros a second time. Compare with the mail provider's log (sent
     messages since the backup's time, in the `.meta` file), and hold back
     the ones already sent, for example:

     ```sql
     update public.notification_outbox
        set status = 'failed', last_error = 'held back after the restore of YYYY-MM-DD: sent before the failure'
      where status in ('pending', 'sending') and id in (...);
     ```

     Holding back every waiting row instead is safe against duplicates,
     but then people who were never told something are not told it.
     Which to prefer is NGUEZA's call.
   - **Deadlines that passed while the site was down.** Booking requests
     and payment holds past their `expires_at` are expired by the first
     run of the expire job, which queues their notifications; open quote
     requests past their deadline are closed. Whether to extend some
     deadlines first (people could not answer while the site was down) is
     a judgement for NGUEZA, not a script.
8. **Point the app at the new database.** In Vercel, set `DATABASE_URL`
   (transaction pooler, 6543), `MIGRATION_DATABASE_URL`, the Supabase URL
   and keys for the new project, and redeploy. Then the cron Worker's
   target if it changed, and switch it back on; and Supabase Auth's
   settings (redirect URLs, SMTP; `docs/supabase.md`).
9. **Check `/api/saude`**, then switch the emergency switches off again
   (account creation only once step 5 is settled).
10. **Write down** what was lost: everything between the backup's date and
   the failure. Whether clients and parceiros must be told is NGUEZA's
   decision (`docs/runbooks.md`, "Suspected data exposure", for the
   similar questions).

To load data into a schema that already exists, add `--data-only`. Its
tables and columns must be exactly the backup's: a schema at a newer
migration is refused (the newer migrations could not run after the load),
so restore into an empty database instead. If its tables already hold
rows, the script refuses unless `--replace-data` is also given, and then
replaces them with the backup's.

## Verifying a restore

```bash
./scripts/backup-verify.sh "$TARGET_URL" --dump ngueza-YYYYMMDD.dump --functional
```

It runs every check and lists every failure, then exits non-zero if any
failed:

- row-level security is on for every table;
- the functions everything depends on exist, and so do
  `bookings_no_double_booking` and `bookings_enforce_concurrency`;
- no trigger was left disabled by the load;
- every foreign key inside `public` holds (the load did not enforce them:
  foreign keys are triggers);
- references from `public` to `auth` are reported (a warning; a failure
  with `--strict-auth`);
- every sequence resumes past the rows it numbered (otherwise the first
  insert after the restore fails on a duplicate key);
- with `--dump`: every table holds exactly the rows the backup holds,
  counted from the backup file itself;
- with `--functional`: `scripts/verify-remote.sh`, the post-deploy suite.
  It rolls back everything it touches.

It ends with `REVIEW:` lines, which are not failures: notifications
waiting in the outbox, bookings and quote requests past their deadlines,
and, with `--dump`, when the backup was taken. They are what step 7 asks
a person to decide on before the app runs against the database.

No script prints a password: messages name the host only, and what
`psql` or `pg_dump` say is shown with the password replaced by `***`,
whether it came in a URL (`user:password@`, `?password=`) or a libpq
`key=value` string.

The drill adds two checks meant for its small seeded databases only:
`--compare-url` (every table's rows checksummed against the source, and the
catalogue: constraints, triggers, policies, indexes, functions and grants)
and `--sql-tests` (assertions from `tests/sql`, which need the local auth
shim).

## The weekly drill

`scripts/backup-drill.sh`, run by `.github/workflows/restore-drill.yml`
every Monday, on every change to the migrations, the seeds, `tests/sql`, or
the backup scripts, and on demand. It:

1. builds a source database from the migrations, the reference, demo and
   example seeds, plus `tests/fixtures/backup-drill-activity.sql` (a past
   booking walked through its states, a verified review with a reply, a
   confirmed payment proof, a quote and an offer, a projecto, a report, a
   help request, a plan, analytics and job history);
2. backs it up with `scripts/backup-dump.sh`;
3. restores it twice into a **second, empty Postgres server**, once with
   `--disable-triggers` and once with `--replica`;
4. verifies each with every check above, against the backup and against
   the source;
5. proves the guards: a restore into a database not named for it is
   refused and changes nothing, and the verifier fails a restore that lost
   a row, left a trigger off, broke a foreign key or left a sequence
   behind its rows;
6. restores the backup with a checkout one migration newer than it (a
   fake `9999` that adds a table referencing `profiles` and backfills it),
   with the level from the `.meta` file and inferred from a read-only
   folder: the newer migration runs after the load and reaches every
   restored profile. A data-only load into that newer schema, and a wrong
   `--level`, are refused before any row moves. The verifier lists the
   waiting notifications;
7. checks what step 5 says about accounts: signing up again with a
   restored email is refused, and an account re-created with its old id
   keeps its profile;
8. checks no script prints a password given in a URL, a query string or
   a `key=value` string, even when the connection fails.

A failed scheduled run opens (or comments on) an issue titled "The weekly
restore drill failed". Run it locally with:

```bash
./scripts/backup-drill.sh                       # one server, ngz_drill_* databases
DRILL_RESTORE_PORT=5433 ./scripts/backup-drill.sh  # restore into a second server
KEEP=1 ./scripts/backup-drill.sh                # keep the databases to inspect
```

What the drill does **not** prove: how long a live-sized restore takes
(the RTO), the `auth` schema, photos and documents in MinIO, and a restore
into a real Supabase project, with its own roles and its non-superuser
`postgres`.

## What the drill found

The first run of the drill (slice 70a) found four things the hand rehearsal
in August had not:

1. **The documented restore lost seven tables' data.** Migrations insert
   default rows into `amenities`, `price_units`, `document_kinds`,
   `document_requirements`, `legal_documents`, `platform_settings` and
   `platform_switches`. Loading the backup on top failed on duplicate keys
   for each of those tables. `pg_restore` printed "errors ignored on
   restore: 7" and carried on, so the restored database kept the defaults:
   the launch date and plans, the emergency switches, the published legal
   versions, and every amenity, price unit and document rule an
   administrator had edited. Rows pointing at the lost ones (for example
   `resource_amenities`) were left pointing at nothing, unnoticed, because
   the load runs with foreign keys off. `scripts/backup-restore.sh` now
   empties the tables the backup holds, in the same transaction as the
   load.
2. **The backup has no accounts.** It is schema `public` only, by design.
   On a restore into a new project, every `profiles` row points at an
   `auth.users` row that does not exist, and nobody can sign in. Supabase's
   own backups cover `auth`; this procedure does not. An open question for
   the owner, below.
3. **`--disable-triggers` needs a superuser.** It worked in August because
   that restore went into a local Postgres. On Supabase the `postgres`
   role is not a superuser. The scripts offer `--replica` for that case.
4. **`scripts/verify-remote.sh` had been failing since migration 0065**
   (slice 41c): its test client wrote a review without having accepted the
   terms, which the database now refuses. It failed the same way against
   live. Fixed: the test client now accepts them first, inside the same
   rolled-back transaction.

The review of slice 70a found five more, all fixed or documented:

5. **A backup older than the checkout could not be restored, or was
   restored without later backfills.** The restore replayed every
   migration before loading: a newer table referencing a backed-up one
   blocked emptying it, and a newer migration's backfill ran on empty
   tables. The backup now records its level, and the restore loads at
   that level and applies the newer migrations afterwards.
6. **This page said people could reset their password or sign up again
   after a restore without `auth`.** Neither works (step 5).
7. **A password in a libpq `key=value` string, or in a malformed URL,
   was printed** when the connection failed. Now replaced by `***`.
8. **The restore wrote its logs next to the dump**, and failed on a
   read-only folder after it had already changed the target. Logs now go
   to a private temporary folder.
9. **A restored outbox sends again what was already sent**, and the
   runbook pointed the cron at the restored database before anyone
   looked. Step 7 now comes first, and the verifier lists what is
   waiting.

## Open questions and items for the lawyer

**For the owner**

1. Which RPO and RTO to adopt, and so which Supabase plan and whether to
   turn on point-in-time recovery.
2. Whether to keep a copy outside Supabase (options A, B or C above), and
   if so who holds the decryption key.
3. Accounts after a project-loss restore without Supabase's own backup.
   As things stand every existing client and parceiro is locked out (step
   5). Choose between: relying on Supabase's backups (paid plan) as the
   only way back for accounts; having engineering build and rehearse
   re-creating accounts with their old ids (no passwords kept; people set
   a new one); or including `auth` in an off-site copy (needs a safe way
   to export Supabase's auth tables, not yet designed, and the copy then
   holds password hashes).
4. After a restore, whether to hold back every waiting notification or
   only those the mail provider's log shows as sent, and whether to extend
   deadlines that passed while the site was down (step 7).
5. A rehearsal against a real, empty Supabase project (a scratch project,
   restored from a seeded backup, never live data), to prove `--replica`
   and the migration replay there and to time it. A person runs it.

**For the lawyer to add** (engineering writes none of this)

- In the Política de Privacidade: that backups exist, what they contain
  (all account, booking, review and payment-proof records), how long each
  kind is kept, and where (Supabase's region is the EU, Ireland; any
  off-site copy adds its provider's country).
- Whether keeping backups for N days fits the deletion promises already
  made: a person who deletes their account remains in backups until those
  expire. The policy should say so, or the retention should be shortened.
- Whether storing copies outside Angola needs anything under Angolan data
  protection law (Lei n.º 22/11) or an APD notification.
- What NGUEZA tells people if a backup copy is lost or exposed
  (`docs/runbooks.md`, "Suspected data exposure").

## Why not a full schema+data dump

Tried first, in August 2026, and the way it failed is worth keeping,
because it looks like a broken backup and is not one:

```
pg_dump: relation "public.providers" does not exist
```

`pg_dump` against a Supabase project leaves out the `CREATE EXTENSION`
statements: the dump's table of contents had no `EXTENSION` entries, while
`citext`, `btree_gist`, `pg_trgm` and `unaccent` exist on the live project.
Every table using `citext` (for example `profiles.email`) or depending on
`btree_gist` (the double-booking exclusion constraint) fails to restore,
and most of the schema cascades from there. `pgcrypto` and `uuid-ossp` also
live in a separate `extensions` schema on Supabase, so creating the
extensions by hand first fails again until that schema exists.

None of this is an NGUEZA bug. It is a known interaction between Supabase
and `pg_dump`, and it is why the schema half of recovery uses migrations.
