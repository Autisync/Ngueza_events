# Incident runbooks

What to do when something breaks. Each entry covers how you'll notice, what
to check, what to do, and what clients and suppliers see meanwhile.

**Fill in before December:**

| | |
|---|---|
| On call this week | _name, phone_ |
| Second | _name, phone_ |
| Supabase project | _dashboard URL_ |
| Portainer (media + cron) | _URL_ |
| Vercel project | _URL_ |
| Uptime monitor on `/api/saude` | _service, who receives alerts_ |
| Supabase backups | _daily or point in time; retention; who can restore_ (`docs/backup-restore.md`) |
| Off-site copy, if any | _where; who holds the key_ |
| Agreed RPO / RTO | _proposed: 24 h / 1 working day now; 15 min / 4 h once bookings are real_ |

Two tools for every incident:

- **`/api/saude`**: the scheduled jobs (`expire`, `notify`, `daily`,
  `outbox`), the public pages (`home`, `search`, `search_date`,
  `nearest_days`, `category`, `profile`) and `database`. A 503 names the
  failing check. One answer is shared for 45 seconds, a failure for 15, so
  either can take that long to show. The admin dashboard shows the same under "Tarefas
  agendadas e páginas públicas".
- **Emergency switches** (admin dashboard, "Interruptores de emergência"):
  - **Suspender novos pedidos de reserva** stops all new booking requests
    within seconds. The database refuses them, so an open tab can't slip
    one in. Existing bookings carry on, and suppliers can still block dates.
  - **Suspender a criação de contas** stops new accounts. Existing users
    sign in as normal.
  - Both show a public message you can write, and every flip is in the
    audit log under your name. Turn them off again from the same place.

---

## Visitors cannot use the site

**You notice:** `/api/saude` returns 503 with one or more of the checks
below ("não funciona" or "demora demasiado a responder"), or the monitor
alerts. Each runs what the page itself runs, as a visitor.

| Check | What visitors cannot use |
|---|---|
| `home` | `/` |
| `search` | `/procurar` |
| `search_date` | `/procurar` with a date |
| `nearest_days` | `/procurar` when nothing is free on the date asked |
| `category` | the category pages, `/categorias/...` |
| `profile` | the parceiros' pages, `/fornecedor/...` |

An empty catalogue is healthy: nothing listed is not a failure. The checks
do not cover every query of every page, so a page can fail while they pass.
Each failed read is tried once more before it is reported. Set the monitor
to alert on a second failure at least 15 seconds after the first, so a short
slowdown wakes nobody.

**Check first:** which migrations live has. A build that needs one that is
not applied fails exactly like this (30 December 2026: `/`, `/procurar` and
`/categorias` answered 500 until the missing ones were applied). It only
reads:

```bash
set -a; source .env.local; set +a
./scripts/live-migration-status.sh
```

**Do:**
- A migration is missing ("EM FALTA"): apply it as the script says, one at a
  time, or roll back to the build before (see "A bad deploy").
- None is missing: the real error is in the Vercel logs, "health check
  `<check>` failed", and in Sentry under `area: health`.
- "demora demasiado a responder" (more than 4 seconds): the database is
  slow or out of connections. Look at the Supabase dashboard first.

Then open the pages in the table yourself. The scheduled jobs do not depend
on these checks and carry on.

## A scheduled job has stopped

**You notice:** `/api/saude` returns 503 with `expire`, `notify` or `daily`
("último sucesso há N min", or "há N h"), or the monitor alerts.

**Effect:**
- `expire` stopped: dates nobody paid for stay held, and past bookings never
  complete, so reviews never unlock.
- `notify` stopped: no email goes out at all.
- `daily` stopped (unhealthy after 49 hours): newsletter rows unsubscribed
  more than 30 days ago are not deleted. Nothing is sent to them meanwhile;
  the retention promise slips by a day per missed run.

**Check:** the `ngueza-cron` Worker's logs on Cloudflare (dashboard →
Workers → ngueza-cron → Logs), or, on the Portainer fallback, the
`ngueza-cron-expire` and `ngueza-cron-notify` containers: running? `docker logs -f ngueza-cron-expire`. A 401 means
`CRON_SECRET` differs between the app and the container. A 503 from the app
means `CRON_SECRET` isn't set on Vercel.

**Do:** restart the container. To catch up immediately:

```bash
curl -fsS -X POST -H "authorization: Bearer $CRON_SECRET" https://ngueza.co.ao/api/cron/expire
curl -fsS -X POST -H "authorization: Bearer $CRON_SECRET" https://ngueza.co.ao/api/cron/notify
curl -fsS -X POST -H "authorization: Bearer $CRON_SECRET" https://ngueza.co.ao/api/cron/daily
```

All three are safe to run as often as you like.

## Emails are not being delivered

**You notice:** `/api/saude` shows `outbox` unhealthy ("N por enviar, M
falhados"), or people say they got nothing.

**Check:** the latest failed runs on the admin dashboard show the SMTP
error. Typical causes are an expired password, a sending limit reached, or
the provider blocking the domain.

**Do:** fix the credentials in Vercel (`SMTP_*`) and redeploy. Queued emails
go out on the next `notify` run; nothing is lost. Rows that reached
`failed` are not retried automatically.

**Note:** Supabase Auth's own emails (sign-up confirmation, password reset)
use a separate mailer, configured in the Supabase dashboard. See
`docs/supabase.md`.

## The database is unreachable

**You notice:** `/api/saude` returns `database: sem resposta`, and every
page that reads data errors. The public pages' checks fail with it.

**Check:** the Supabase status page and the project's dashboard.
`DATABASE_URL` must point at the **pooler**; `db.<ref>.supabase.co` is
IPv6-only (`docs/supabase.md`).

**Do:** wait for Supabase, or fix the connection string. Nothing to restore:
writes that failed were never committed.

## Data was lost or damaged: restore the database

**You notice:** a migration or a manual data fix went wrong, rows are
missing, the Supabase project is gone, or the account is locked.

**First, stop new writes:** switch on **Suspender novos pedidos de
reserva** and **Suspender a criação de contas**, with a message such as
"Estamos a fazer manutenção. Volte dentro de algumas horas."

**Then choose the source**, in this order:

1. **Supabase point-in-time recovery**, if it is on: restore to the minute
   before the damage (dashboard → Database → Backups). Brings back
   accounts too.
2. **Supabase's daily backup**: the same, to the last daily backup. Up to a
   day of data is lost.
3. **A data-only dump** (`scripts/backup-dump.sh`, or the off-site copy if
   the owner set one up), when the project or account itself is lost:
   follow "Restoring, step by step" in `docs/backup-restore.md`. Restore
   from a checkout of `main` (or the commit production runs); keep the
   dump's `.meta` file beside it, which says which migration it was taken
   at. **Accounts are not in that dump: every existing client and
   parceiro is locked out**, and neither a password reset nor signing up
   again with the same email works (step 5 there). Leave *Suspender a
   criação de contas* on until the owner has decided what to do.

**Verify before reopening:** `scripts/backup-verify.sh` against the
restored database (`docs/backup-restore.md`, "Verifying a restore").
**Before the app points at it, pause the cron Worker** and go through the
verifier's `REVIEW:` lines: notifications already sent after the backup
are waiting to go out again, and deadlines that passed while the site was
down expire on the first tick (step 7 there). Then point the app at it,
switch the cron back on, check `/api/saude`, and only then switch the
emergency switches off.

**Afterwards:** write down the window of lost data (from the backup's time
to the damage) and which bookings it touched; the clients and parceiros
affected may need to be contacted. Whether and how is NGUEZA's decision.

**Is the procedure still good?** The *Restore drill* workflow runs it every
week on a seeded database. If its last run failed (an open issue "The
weekly restore drill failed"), fix that first if you can: the scripts may
no longer match the migrations.

## A scam wave, or a fraudulent supplier

**You notice:** help requests about "fraude" in `/admin/apoio` (they're
listed first), or reports in `/admin/denuncias`.

**Do, in order:**
1. **Suspend the supplier** from their admin page. Their listing and photos
   disappear, and new requests to them are refused.
2. If it's spreading, or you don't yet know how, switch on **Suspender
   novos pedidos de reserva**, with a message such as "Estamos a rever
   pedidos por razões de segurança. Volte dentro de algumas horas."
3. Write to the affected clients (their emails are on each booking in the
   admin): "não pague", and what to do if they already did.
4. Police complaints and any data-protection (APD) notification are
   NGUEZA's legal decision, not an engineering one.

Remember the model: NGUEZA never holds money. There is nothing to refund
from the platform; the record of what happened is `booking_events`,
`payments`, and `refund_attestations` (what the supplier says they returned,
and whether the client confirmed or disputed it, slice 47).

## Two clients say they have the same date

**Check:** this should be impossible for a space: the database refuses
overlapping holds (`bookings_no_double_booking`). Look at both bookings'
history (`booking_events`). Usually one was only "aceite", and slice 28
(0033) now closes it the moment the other takes the date. If two
*confirmed* overlapping bookings exist for one space, it's a bug: switch on
**Suspender novos pedidos de reserva** and escalate to engineering.

**Do:** contact both clients and the supplier. The one confirmed first
keeps the date. Any refund is agreed with the supplier, as always.

## After each deploy

Someone opens the live pages, signed out: `/`, `/procurar`, `/procurar` with
a date, a category page and one parceiro's page. Then `/api/saude`: 200. If
one fails, start at "Visitors cannot use the site". Migrations the build
needs are applied before it is deployed; the migration's PR says when one
goes after.

## A bad deploy

**You notice:** errors in Sentry right after a deploy, or pages failing.

**Do:** roll back to the previous deployment in Vercel (instant).

**Except across 0052 (slice 55).** 0052 closes the street columns, and
builds from before slice 55 read them directly. Once 0052 is on live, a
rollback to such a build fails on every supplier page, booking, painel and
admin review. Roll forward instead, or, only if a pre-slice-55 build is
unavoidable, first re-open the columns in a new migration:
`grant select on providers to authenticated; grant select (address_line, lat, lng) on providers to anon;`

**Nor across 0054 to a build before slice 56,** whose planner queries fail
on the compatibility views 0054 leaves (a view has no primary key to group
by). Roll back only to slice 56 or later.

**Nor across 0055 (slice 57).** 0055 drops the planner's old table names,
which builds from before slice 57 use. Roll forward instead.

**Across 0056 (slice 57b), only with care.** The slice-57a build still runs
on 0056, but it does not know "Não preciso": it shows those lines as
ordinary ones and deletes template lines outright, which a later 57b
reconcile may add back. Roll forward instead when you can. Projects the
57a build makes after a rollback are safe: they take the baseline default,
so 57b never doubles their lines.

**Across 0058 (slice 55b), only to slice 55b or later.** 0058 closes a
supplier's owner, email, social links, verifier and rejection reason to
signed-in users, and builds from before slice 55b read `owner_id` and
`rejection_reason` directly. Once 0058 is on live, a rollback to such a
build fails on the painel, photo and document uploads, service areas, the
admin review page and queue, and the admin console's search (all of it:
bookings and people too, since they share one transaction). Roll
forward instead, or, only if a pre-55b build is unavoidable, first re-open
the columns in a new migration (which re-opens the leak 0058 closed):
`grant select (owner_id, email, social, verified_by, rejection_reason) on providers to authenticated;`

**Migrations can't be rolled back.** They're append-only by design, so a
schema problem is fixed with a new migration. If a migration is the
problem, pause bookings while it's fixed.

## Uploads or photos are failing

**You notice:** suppliers report "o armazenamento de fotografias não está
disponível", clients can't send payment proof, or listings show
placeholders.

**Check:** `ngueza-minio` and `ngueza-imgproxy` in Portainer
(`deploy/media/README.md`), and `https://media.ngueza.co.ao/minio/health/live`.

**Do:** restart the stack. `minio-init` re-runs and keeps both buckets
private. Confirm that `GET /ngueza-media/` still answers 403.

**If `ngueza-minio-init` logs `lookup minio on 127.0.0.11:53: server
misbehaving`:** MinIO is running but detached from its network — open
`ngueza-minio` in Portainer; if *Networks* and *Ports* are empty, its host
port is taken (usually by Portainer on 9000). Set `MINIO_PORT` to a free
port (production uses 9010) in the stack's environment variables and
redeploy. A restart alone will not fix it.

## "Demasiadas tentativas" for everyone

**Cause:** Supabase Auth's own per-IP limit. Every sign-in reaches it from
the app's servers. Slice 33 forwards the visitor's IP, but whether hosted
Supabase honours it is unverified.

**Do:** raise the limits in the Supabase dashboard (Auth → Rate Limits) and
make sure custom SMTP is configured there. The built-in mailer's limit is a
few emails per hour.

## Suspected data exposure

**Do immediately:**
- Rotate whatever may be exposed: Supabase service-role key, database
  password, `CRON_SECRET`, MinIO keys, `IMGPROXY_KEY`/`SALT`, SMTP password.
- Redeploy with the new values.
- Check `audit_log` and Supabase's logs for what was touched.

**Then:** whether and how to notify the APD and the people affected is a
legal decision for NGUEZA, with counsel. Write down a timeline as you go.
