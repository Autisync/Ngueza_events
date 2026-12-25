# Off-site backup to Cloudflare R2

Every night a GitHub workflow copies NGUEZA's live data, encrypts it, and
stores it in a Cloudflare R2 bucket. On Supabase's free plan **this is the
only backup of the live data**: Supabase keeps none you can restore.

This page is for the owner. It goes step by step, assumes no database
experience, and takes about an hour the first time. Engineering has built
the job; only you can switch it on, because it needs accounts and keys that
must never pass through anyone else.

**Contents**

1. [How it works, in one paragraph](#how-it-works-in-one-paragraph)
2. [Step 1: the R2 bucket and its token](#step-1-the-r2-bucket-and-its-token)
3. [Step 2: the encryption key](#step-2-the-encryption-key)
4. [Step 3: a read-only database role for backups](#step-3-a-read-only-database-role-for-backups)
5. [Step 4: the connection string](#step-4-the-connection-string)
6. [Step 5: the GitHub environment and its secrets](#step-5-the-github-environment-and-its-secrets)
7. [Step 6: run it once by hand](#step-6-run-it-once-by-hand)
8. [Step 7: rehearse a restore on your laptop](#step-7-rehearse-a-restore-on-your-laptop)
9. [Step 8: retention](#step-8-retention)
10. [Targets: RPO and RTO](#targets-rpo-and-rto)
11. [Monthly rehearsal checklist](#monthly-rehearsal-checklist)
12. [When the backup fails](#when-the-backup-fails)
13. [Rotating keys and passwords](#rotating-keys-and-passwords)
14. [Restoring for real](#restoring-for-real)
15. [What it costs](#what-it-costs)
16. [What it does not cover](#what-it-does-not-cover)

---

## How it works, in one paragraph

At 03:15 UTC (04:15 in Luanda) GitHub starts
`.github/workflows/offsite-backup.yml`. It connects to Supabase as a
read-only role, copies the **data** (not the table definitions, which live in
`supabase/migrations`, see `docs/backup-restore.md`), compresses it, and
encrypts it with your **public** key using [age](https://age-encryption.org).
Only the encrypted file is ever written. It uploads that file and a small
summary (the "manifest": size, checksum, how many rows each table had) to R2,
checks the upload, and, if anything went wrong, opens an issue titled
«Backup falhou» on GitHub, which emails you. Only your **private** key, which
never leaves your hands, can open the backups.

```
Supabase ──read-only──▶ GitHub runner: dump │ gzip │ age (public key) ──▶ R2 bucket
                                                                            │
your laptop ◀── download ── restore-from-r2.sh + age (private key) ◀────────┘
```

Until all six settings below exist, the job does nothing, says what is
missing (a note on the run), and stays green.

---

## Step 1: the R2 bucket and its token

In the [Cloudflare dashboard](https://dash.cloudflare.com):

1. **R2 Object Storage** (left menu). If asked, enable R2; it needs a payment
   method on file even if you stay inside the free allowance.
2. **Create bucket.** Name: something like `ngueza-backups`. Location:
   *Automatic*, or *Europe (EEUR)* to keep the data in the EU next to
   Supabase (`eu-west-1`). Default storage class: *Standard*.
3. Open the bucket → **Settings**. Check **Public access** is *Disabled*
   (it is by default) and that there is **no custom domain** and **no r2.dev
   URL**. The bucket must stay private.
4. Back on the R2 overview page, note your **Account ID** (right-hand side).
5. **Manage R2 API Tokens** → **Create API token**:
   - Name: `ngueza-backup-github`
   - Permissions: **Object Read & Write**
   - Specify bucket(s): **Apply to specific buckets only** → your bucket
   - TTL: *Forever* (you will rotate it yourself, see
     [Rotating](#rotating-keys-and-passwords)), or a date in your calendar.
6. **Create.** Cloudflare shows an **Access Key ID** and a **Secret Access
   Key** once. Copy them into your password manager now, in an entry named
   "NGUEZA R2 backup token (GitHub)". You will paste them into GitHub in
   step 5.

Optional but recommended: in the bucket's **Settings → Bucket lock rules**,
add a rule for prefix `daily/` that locks objects for **7 days**. Then even
someone holding the token cannot delete the last week of backups.

## Step 2: the encryption key

On your Mac, in Terminal:

```bash
brew install age
age-keygen -pq=false -o ~/ngueza-backup-key.txt
```

`-pq=false` matters: it makes the classic kind of key, which GitHub's Ubuntu
runners can use. (The newer post-quantum kind is the default since age 1.3,
and the runner's age is older; the job tells you if you used the wrong one.)

The command prints one line, `Public key: age1...`. That is the **public
key**. It can only lock backups, never open them. It is not a secret.

The file `~/ngueza-backup-key.txt` holds the **private key** (a line starting
`AGE-SECRET-KEY-1`). It is the only thing that can open the backups.

**Keep the private key in two places, and nowhere else:**

1. Your password manager: a secure note named "NGUEZA backup age private
   key", with the whole content of the file.
2. An offline copy: print the file and keep the paper somewhere safe (a safe,
   a lawyer's office), or a USB stick kept apart from the laptop.

Then delete the file from the laptop: `rm ~/ngueza-backup-key.txt`. When you
need it (step 7), recreate it from the password manager for the duration of
the rehearsal.

> **If the private key is lost, every backup ever made is unreadable.**
> Nobody, not Cloudflare, not GitHub, not engineering, can recover it.
>
> **Never put the private key in GitHub**, in an email, in a chat, or in the
> repository. The job refuses to run if you paste it where the public key
> goes, and tells you to replace it.

## Step 3: a read-only database role for backups

`pg_dump`, the copying tool, has to read **every** row. NGUEZA protects
every table with row-level security, so an ordinary role sees only its own
rows, and `pg_dump` refuses to work ("query would be affected by row-level
security policy"). The role needs the right to bypass row-level security
(`BYPASSRLS`) and to read everything (`pg_read_all_data`), and nothing else.

Supabase documents exactly this role for this purpose, and does not limit
it to paid plans ([Supabase: "pg_dump fails with 'query would be affected by row-level
security policy'"](https://supabase.com/kb/troubleshooting/pg_dump-fails-with-query-would-be-affected-by-row-level-security-policy)).

**1. Generate a strong password** on your Mac. Letters and digits only, so
it needs no escaping in a URL:

```bash
openssl rand -hex 32
```

Save it in your password manager as "NGUEZA Supabase backup_reader".

**2. Create the role.** Supabase dashboard → your project → **SQL Editor** →
New query. Paste the following, replace `PASTE-THE-PASSWORD-HERE` with the
password, and **Run**:

```sql
-- Read-only backup role for the off-site backup (docs/backup-offsite.md).
create role backup_reader
  with login
       password 'PASTE-THE-PASSWORD-HERE'
       bypassrls              -- pg_dump must see every row
       connection limit 2;    -- the job uses one connection

-- Read every table, view and sequence (public and auth included),
-- and nothing else: no insert, update, delete, no schema changes.
grant pg_read_all_data to backup_reader;

-- Every session starts read-only.
alter role backup_reader set default_transaction_read_only = on;

-- A dump of a large table can take a while; do not cut it off.
alter role backup_reader set statement_timeout = 0;
```

Then clear the query from the editor (the password is in it) and check:

```sql
select rolname, rolcanlogin, rolbypassrls, rolsuper, rolcreaterole, rolcreatedb
  from pg_roles where rolname = 'backup_reader';
```

Expected: `backup_reader | true | true | false | false | false`.

What this role **can** do: read every row of every table, including
`auth.users` (email addresses and password hashes). That is what a backup is,
and why its password is a secret.
What it **cannot** do: write anything by default, change any table, create
roles, or see anything outside this database. (Supabase notes it could still
turn read-only off for its own session and, if the `pg_net` extension is
enabled, queue an HTTP request; it has no write grant on any NGUEZA table.)

**If Supabase refuses `bypassrls`** (`permission denied` on the `create role`
line): Supabase's own documentation says it is allowed, so first contact
Supabase support. The fallback, until it is solved, is to use the `postgres`
connection string (the one the migrations use) as `BACKUP_DATABASE_URL`.
It works, but **the risk is much larger**: that password can change and
delete everything, so anyone who obtains the GitHub secret could destroy the
live database, not only read it. If you take this fallback, rotate the
`postgres` password the day the dedicated role works, and restrict the
`backups` environment to `main` (step 5).

## Step 4: the connection string

GitHub's runners have no IPv6, and Supabase's direct host
(`db.<ref>.supabase.co`) is IPv6-only (`docs/supabase.md`). Use the **session
pooler**, port **5432**. (Not the transaction pooler on 6543: `pg_dump` needs
one long connection.)

1. Supabase dashboard → **Connect** (top bar) → **Session pooler**. It shows:

   ```
   postgresql://postgres.<project-ref>:[YOUR-PASSWORD]@aws-1-eu-west-1.pooler.supabase.com:5432/postgres
   ```

2. Change the user from `postgres.<project-ref>` to
   `backup_reader.<project-ref>` (keep the dot and the project ref), put the
   backup password in place of `[YOUR-PASSWORD]`, and add
   `?sslmode=require` at the end:

   ```
   postgresql://backup_reader.<project-ref>:<backup-password>@aws-1-eu-west-1.pooler.supabase.com:5432/postgres?sslmode=require
   ```

That whole line is `BACKUP_DATABASE_URL`. Keep it in your password manager.

## Step 5: the GitHub environment and its secrets

An *environment* lets these secrets be used by this one workflow, from the
`main` branch only.

1. GitHub → the repository → **Settings** → **Environments** → **New
   environment** → name it exactly `backups`.
2. **Deployment branches and tags** → *Selected branches and tags* → add
   `main`. (Do **not** add *Required reviewers*: it would hold every nightly
   run waiting for a click.)
3. **Environment secrets** → **Add environment secret**, five times:

   | Name | Value |
   |---|---|
   | `BACKUP_DATABASE_URL` | the line from step 4 |
   | `R2_ACCOUNT_ID` | the Account ID from step 1 |
   | `R2_ACCESS_KEY_ID` | the Access Key ID from step 1 |
   | `R2_SECRET_ACCESS_KEY` | the Secret Access Key from step 1 |
   | `R2_BUCKET` | the bucket name, e.g. `ngueza-backups` |

4. **Environment variables** → **Add environment variable**:

   | Name | Value |
   |---|---|
   | `BACKUP_AGE_RECIPIENT` | the **public** key from step 2 (`age1...`) |
   | `BACKUP_PRUNE_APPLY` | *(optional, leave it out for now)* `1` lets the nightly run delete backups past retention; see step 8 |

GitHub never shows a secret again after you save it, and blanks it out of
logs.

## Step 6: run it once by hand

1. GitHub → **Actions** → **Off-site backup** → **Run workflow** → branch
   `main` → **Run workflow**. (Leave "Delete backups past retention"
   unticked.)
2. Wait two to five minutes. A green tick means: the data was copied,
   encrypted, uploaded, and the upload checked.
3. Open the run. The **Summary** shows the object's name, its size, its
   **sha256**, and the number of rows. Write the sha256 and date in your
   password manager entry, or keep the summary page; the restore script asks
   you to compare.
4. In the Cloudflare dashboard, the bucket now holds
   `daily/YYYY/MM/DD/ngueza-<time>.sql.gz.age` and a `.manifest.json` beside it.

If it fails, see [When the backup fails](#when-the-backup-fails). From now
on it runs every night by itself.

## Step 7: rehearse a restore on your laptop

A backup is only proven by restoring it. Do this once now, then monthly.
Everything happens on your Mac, into a throwaway database; nothing touches
the live site.

**Once:** install the tools and give the laptop read-only access to the bucket.

```bash
brew install age awscli postgresql@17
brew services start postgresql@17
```

In Cloudflare, create a second R2 token named `ngueza-backup-laptop` with
**Object Read only**, for the same bucket. Keep it in the password manager.

**Each time:**

1. Open Terminal in your checkout of the repository, on `main`, up to date
   (`git pull`).
2. Recreate the private key file from the password manager, readable only
   by you:

   ```bash
   umask 077; pbpaste > ~/ngueza-backup-key.txt   # after copying the note
   ```

3. Give this Terminal window the read-only token (it is forgotten when the
   window closes). Type the values; they are not saved anywhere:

   ```bash
   read -r R2_ACCOUNT_ID; read -r R2_ACCESS_KEY_ID; read -rs R2_SECRET_ACCESS_KEY; read -r R2_BUCKET
   export R2_ACCOUNT_ID R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY R2_BUCKET
   ```

4. Pick the backup to restore: its key is on the run's summary page, or in
   the bucket (`daily/2026/12/25/ngueza-20261225T031512Z.sql.gz.age`).
   Run:

   ```bash
   ./scripts/offsite-backup/restore-from-r2.sh \
     --identity ~/ngueza-backup-key.txt \
     --object daily/2026/12/25/ngueza-20261225T031512Z.sql.gz.age
   ```

   By default it restores into a local database called `ngueza_restore`
   (it drops and recreates it). It:
   - checks the file's size and sha256 against the manifest (compare the
     sha256 it prints with the one on the GitHub summary);
   - decrypts it once and checks it, loading nothing;
   - rebuilds the tables from `supabase/migrations`;
   - loads the data and checks every table's row count.

   It ends with `✓ restored N tables, M rows into ngueza_restore`.
5. Look around, if you like: `psql ngueza_restore -c "select count(*) from bookings"`.
6. Clean up:

   ```bash
   rm ~/ngueza-backup-key.txt
   dropdb ngueza_restore
   ```

   and close the Terminal window.

The script refuses to restore into any database that is not on your
laptop and named with "restore", so a slip of the keyboard cannot overwrite
the live database. Write down how long step 4 took: that is most of your
real recovery time.

If the backup was taken by an older version of the repository than your
checkout and a table is missing, the script says so: check out the commit
written in the manifest (`repository.commit`) and run it again.

## Step 8: retention

How long backups are kept: **daily ones 35 days, monthly ones (taken on the
1st) 400 days**. Set this as a lifecycle rule in R2, which needs no code:

1. Cloudflare → R2 → your bucket → **Settings** → **Object lifecycle rules**
   → **Add rule**.
2. Rule 1: name `daily-35d`, prefix `daily/`, action **Delete objects** after
   **35 days**.
3. Rule 2: name `monthly-400d`, prefix `monthly/`, **Delete objects** after
   **400 days**.
4. If there is a default rule that aborts incomplete multipart uploads,
   leave it on.

The job also has a retention step of its own (`scripts/offsite-backup/prune.sh`)
for a bucket without a rule. By default it only **lists** what it would
delete, in the run's log. It deletes only when you tick "Delete backups past
retention" on a manual run, or set the variable `BACKUP_PRUNE_APPLY` to `1`.
It always keeps the newest seven daily backups whatever the dates say. With
the lifecycle rule in place you do not need it.

How long to keep backups is also a data-protection question: a person who
deletes their account remains in backups until they expire. What the
Política de Privacidade says about it is for NGUEZA and its lawyer
(`docs/backup-restore.md` lists the questions).

## Targets: RPO and RTO

- **RPO (how much data can be lost): 24 hours.** The backup runs once a day,
  so a failure just before 03:15 UTC loses up to a day of bookings, reviews
  and messages. Only a paid plan's point-in-time recovery does better.
- **RTO (how long the site is down while restoring): target 4 hours** with
  this setup, once someone has rehearsed the restore at least once. Most of
  it is creating a new Supabase project, restoring into it, and pointing
  Vercel at it ([Restoring for real](#restoring-for-real)). Replace the
  target with the time your rehearsals actually take.

## Monthly rehearsal checklist

First Monday of the month, about 20 minutes. Put it in your calendar.

- [ ] Last night's run is green (Actions → Off-site backup).
- [ ] No open issue «Backup falhou».
- [ ] The bucket holds about 35 daily backups and one monthly per month, no
      more (the lifecycle rule works) and no gaps.
- [ ] Restore last night's backup on the laptop (step 7). It ends with ✓.
- [ ] The sha256 the script printed matches the run's summary.
- [ ] Rows look right: about as many as last month, more if the site grew.
- [ ] Note the date and how long the restore took.
- [ ] The private key is still in the password manager **and** offline.
- [ ] Clean up: key file deleted, `ngueza_restore` dropped.

## When the backup fails

You receive an email from GitHub about the issue «Backup falhou», which
links to the failed run. Open the run and look at the first red step:

| Red step | Likely cause | What to do |
|---|---|---|
| Install pg_dump... "could not reach the database" | Wrong `BACKUP_DATABASE_URL`, password changed, project paused (free projects pause after a week without activity) | Check the project is active in Supabase; check the URL as in step 4 |
| Install... "post-quantum age key" | The public key was made without `-pq=false` | Step 2 again, update `BACKUP_AGE_RECIPIENT`, keep the old private key until its backups expire |
| Dump... "cannot bypass row-level security" or "cannot read auth.users" | The role lost its rights | Re-run the `create role`/`grant` lines of step 3 (use `alter role backup_reader bypassrls;` if it exists) |
| Dump... "does not hold public.profiles" | The URL points at the wrong database | Check step 4 |
| Upload... "suspiciously small" | The backup has far fewer rows or bytes than the night before | **Check the live site first**: a mass deletion is exactly what this catches. The backup was kept. If the drop is expected (test data removed), the next night passes |
| Upload... `AccessDenied` / `InvalidAccessKeyId` | R2 token revoked, expired, or for another bucket | New token (step 1), update the two secrets |

Then **Re-run jobs** on the run, or wait for the next night. When it is
green again, close the issue. A second failure comments on the same open
issue instead of opening another.

## Rotating keys and passwords

Do this once a year, and at once if you suspect a leak (a lost laptop, a
person who had access leaving).

**Database password** (if the GitHub secret may have leaked):

```sql
alter role backup_reader password 'NEW-PASSWORD';   -- openssl rand -hex 32
```

Update `BACKUP_DATABASE_URL` in the `backups` environment. The pooler may
refuse new connections for about 15 seconds after the change.

**R2 token:** create a new token (step 1), update `R2_ACCESS_KEY_ID` and
`R2_SECRET_ACCESS_KEY`, run the workflow once by hand, then delete the old
token in Cloudflare.

**age key** (if the private key may have leaked, or yearly):

1. Generate a new pair (step 2) and store the new private key twice, with
   the date in the entry's name ("... age private key 2027").
2. Update `BACKUP_AGE_RECIPIENT` to the new public key. From the next run,
   backups use the new key.
3. **Keep the old private key** until the last backup made with it has
   expired: 400 days, because of the monthly copies. The manifest of each
   backup records which key was used (`encryption.recipient_sha256`).
4. If the old private key leaked, backups made with it are readable by
   whoever has it: delete them from the bucket once a few new ones exist,
   and treat it as a possible data exposure (`docs/runbooks.md`).

## Restoring for real

When the live database is lost (project deleted, data destroyed, account
suspended). Follow `docs/backup-restore.md` "Restoring, step by step" for
the order (stop writes, new project, point Vercel at it); the data comes
from this backup:

1. Create a new Supabase project in `eu-west-1`.
2. From a checkout at the commit in the manifest (`repository.commit`):

   ```bash
   ./scripts/offsite-backup/restore-from-r2.sh \
     --identity ~/ngueza-backup-key.txt \
     --object daily/YYYY/MM/DD/ngueza-....sql.gz.age \
     --target 'postgresql://postgres.<new-ref>:<password>@aws-1-eu-west-1.pooler.supabase.com:5432/postgres?sslmode=require' \
     --i-know-this-is-not-live
   ```

   `--i-know-this-is-not-live` is required because the target is not on
   your laptop. Type it only for a **new, empty** project.
3. Accounts come back with their password hashes, so people sign in with
   their usual password. Second factors (MFA) do not: administrators enrol
   again.

**Not rehearsed yet:** a restore into a real Supabase project (as opposed to
your laptop). Two things could differ there: Supabase's own `auth` tables may
have changed columns since the backup, and the `postgres` role is not a
superuser. Rehearse it once on a scratch project with a backup before you
need it.

## What it costs

Cloudflare R2's free allowance each month is 10 GB stored, 1 million
"Class A" operations (uploads, lists) and 10 million "Class B" operations
(downloads, size checks), and R2 charges nothing for data going out. Above
it, storage is about US$0.015 per GB per month. (Cloudflare's prices when
this was written; check [R2 pricing](https://developers.cloudflare.com/r2/pricing/).)

NGUEZA's backup is small: the test database's is 32 KB compressed; the live
one, with thousands of bookings, will be a few megabytes. Even at 50 MB per
backup, 35 daily plus 13 monthly copies are about 2.4 GB, and each night
makes about 15 operations. **Expected cost: US$0 a month**, until a single
backup reaches about 200 MB. GitHub Actions minutes for a private repository:
about 3 minutes a night, roughly 90 of the free plan's 2,000 a month.

## What it does not cover

- **Photos and documents** (MinIO and Cloudflare Images, slice 05): not in
  this backup.
- **Anything written after 03:15 UTC** until the next night.
- **Supabase settings** (Auth providers, email templates, redirect URLs, the
  SMTP sender): written down in `docs/supabase.md`, set again by hand.
- **Secrets** (Vercel's environment variables): keep them in the password
  manager.

Technical background (what is in the dump, the threat model, why these
tools): `spec/slices/70b-r2-encrypted-backup.md`.
