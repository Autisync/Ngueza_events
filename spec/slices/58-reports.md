# Slice 58 — reports: verified accounts report directly, visitors confirm by email

**Status:** in review.
**Migration:** `supabase/migrations/0063_reports.sql` (after 0062, slice 55c, PR #80; this branch is stacked on it).
**Owner decision:** "build the reports slice your way", 10 December 2026, on the
plan below (two ways to report, nothing else; no CAPTCHA).

**Changes for visitors, clients and suppliers:** a discreet «Denunciar» link
on every public supplier page, on each review, and on the client's booking
page. It leads to `/denunciar`, a server-rendered form. A signed-in account
whose email is confirmed reports straight away. A visitor gives an email
address and confirms the report from a link we send. Suppliers see nothing
new, and never see who reported them.

## The problem

- **Anyone could put another person's name on a report.** 0011 created
  `reports_insert_any`, `for insert with check (true)`. A visitor or any
  signed-in user could insert a row into `reports` through the API with
  **any** `reporter_id`. The admin queue (`/admin/denuncias`,
  `lib/admin.ts reportQueue`) shows that account's email as the reporter. So
  someone could file a denúncia as a client, a supplier or an administrator.
  `tests/migration-0063.sh` reproduces this on a database built as live is.
- **Nothing in the app filed a report.** Checked for this slice: the only
  code that touches `reports` is the admin queue (read, count, resolve). So
  the content rules' «Como denunciar» pointed people at the help form, and
  every report in the table could only have come from a direct API insert.
- Nothing limited who could report what, how often, or how many times.

## Decisions

1. **Two ways to report, nothing else.**
   - **A signed-in account whose email is confirmed** (`profiles.email_verified`)
     reports immediately. Google sign-in counts: Supabase sets
     `email_confirmed_at` for it, and the 0016 trigger copies that into
     `email_verified`. A signed-in account whose email is **not** confirmed
     is told to confirm it first, with a link to its account page and to
     help. It is not refused silently, and it does not fall back to the
     visitor path.
   - **A visitor** (not signed in) gives an email address. The report is held
     as *pending* and a confirmation link is emailed. It reaches the admin
     queue only when the link is used. A pending report expires after
     **24 hours** and is deleted by the scheduled job. Confirming twice is
     harmless. An expired, unknown or malformed link gives a clear page, not
     an error. Confirmation happens when the person presses a button on the
     page, not when the link is opened, because mail scanners open every link
     (the newsletter works the same way).
2. **One path into `reports`: functions.** `reports_insert_any` is dropped,
   and INSERT on `reports` is revoked from `anon` and `authenticated`.
   `reporter_id` can never be chosen by the caller.
   - `file_report(target_type, target_id, reason, detail)` is SECURITY DEFINER
     and granted to `authenticated` only. It sets `reporter_id = auth.uid()`
     and checks that the account is active with a confirmed email, that the
     target is one this account may report (`report_target_ok`), the reason,
     and the detail length. It returns `filed`, or `duplicate` when this
     person already has an open report of the same target
     (`ON CONFLICT ... DO NOTHING` on the unique index, so it is race-safe).
     Each refusal is named (`report_needs_verified_email`,
     `report_target_invalid`, ...).
   - `request_report_confirmation(...)` (holds a visitor's report) and
     `confirm_report(token_hash)` (files it with `reporter_email` set) are
     SECURITY DEFINER and granted to `service_role` only. The server is the
     visitor's only door.
   - `report_target_ok()` is a plain function that no session role can call.
     It runs inside the functions above.
3. **Visitor emails.**
   - New column `reports.reporter_email` (citext). It is null for account
     reports. A check stops a row holding both an account and an email.
   - New table `report_confirmations`: token **hash** (sha256; the token
     itself is only in the email), email, target, reason, detail,
     created_at, expires_at, confirmed_at, report_id. RLS is on, with **no
     policy** and **no grant** to `anon` or `authenticated`. It is listed as
     closed on purpose in `tests/sql/10_catalog_rules.sql` and as server-only
     in `tests/sql/20_table_grants.sql`. (The newsletter stores its token in
     the clear. This table stores only the hash, so a leaked row confirms
     nothing.)
   - Only administrators see visitor emails. The existing
     `reports_admin_read` policy is `is_admin() or reporter_id = auth.uid()`,
     and a visitor's row has no `reporter_id`.
4. **Abuse limits**, with `lib/rate-limit` (fixed windows, keys hashed):

   | Key | Per hour | Per day | Why |
   |---|---|---|---|
   | Account | 5 | 20 | Nobody honest files more. Each one costs a person's time to decide. |
   | Email (visitor) | 3 | 10 | Every attempt that passes sends a real email, so this also stops the form being used to mail strangers. |
   | IP | 10 | 40 | Looser: Angolan mobile networks put many people behind one address (carrier NAT). |

   Every attempt counts, including a duplicate.
   - **One OPEN report per reporter per target.** These are unique partial
     indexes on `(reporter_id, target_type, target_id)` and on
     `(reporter_email, target_type, target_id)`, where status is open or
     reviewing. citext makes the email case-blind. A duplicate is told
     «Já denunciou este conteúdo; está em análise.», not given an error.
     Once a report is resolved, the same person may report the same thing
     again.
   - No CAPTCHA.
5. **Targets.** A visitor or an account may report a published supplier, a
   published review of one, or a photo of one. A booking can be reported
   only by an account that is the booking's client or the owner of its
   supplier. All of this is decided in the database
   (`report_target_ok`), never trusted from the form.
6. **The reported supplier never learns who reported.** Suppliers read no
   report about them (`reports_admin_read`). `tests/sql/21_reports.sql`
   asserts this per role, including for a supplier who itself filed a report.
7. **UI, no client JavaScript.**
   - `/denunciar?tipo=fornecedor|avaliacao|foto|reserva&id=...` is a
     server-rendered form with:
     - the reason, as radio buttons. Each kind of target offers its own short
       list, labelled in `lib/report-labels.ts`;
     - optional detail, up to 1000 characters;
     - for visitors, an email field and one sentence: the email is used only
       to confirm and follow up the report.
   - Outcomes:
     - an account sees «Denúncia enviada»;
     - a visitor sees «Enviámos um link para \<email\>. A denúncia só chega à
       equipa depois de confirmar.» The address travels from the action to
       this page in a ten-minute httpOnly cookie scoped to `/denunciar`,
       never in a URL;
     - the confirmation page is `/denunciar/confirmar?token=...`.
   - Links:
     - the supplier page: «Denunciar avaliação» under each review, and in the
       footer «Algo está errado neste perfil ou nas fotografias? Denunciar
       este fornecedor»;
     - the client's booking page: «... ou denuncie-a».
   - Photos have no link of their own. The gallery is the page's LCP element
     and a swipe carousel, so a link on each slide would clutter it. A
     supplier report offers «Fotografias enganosas» first among its reasons.
     `tipo=foto` works, for a later per-photo entry point.
   - The admin queue keeps its actions (confirm, archive). Each report now
     shows:
     - what kind of thing was reported and the supplier it belongs to;
     - for a review, the review's text;
     - the reporter: «Conta: email», «Visitante, email confirmado: email»,
       or «Denunciante desconhecido» for old rows;
     - links to the public page, the supplier's admin page, or the booking
       in the console.
8. **Email.** The confirmation goes through the same mailer as the newsletter
   confirmation (`lib/email.ts mailer()`), in plain text, in Portuguese, with
   a link valid for 24 hours. It is sent as `transactional`, not
   `marketing`, so a marketing unsubscribe can never stop someone
   confirming a report. The copy is in `renderReportConfirmation()` (pure,
   unit-tested).

## Retention

| What | Kept | By |
|---|---|---|
| A pending visitor report (email, target, reason, detail) | until `expires_at` (24 h after it was made), confirmed or not | `purge_report_data()`, from `/api/cron/expire` (every 5 min) |
| A visitor's email on a report | until **90 days after the report is resolved** (upheld or dismissed), then set to null | the same |
| An open report's email | for as long as it is open | — |

The numbers are set in one place, `REPORT_RULES` in `lib/report-labels.ts`
(`confirmHours`, `emailRetentionDays`, `detailMax`). The server passes them
to the functions that use them. The database also refuses detail over 1000
characters and a pending window over 7 days, as a second wall. Account
reports keep `reporter_id` as before; this slice does not change how long
they are kept.

## Rollout

**Apply 0063 before the deploy.** That order is safe; the other is not.

- The build deployed today inserts no report. Its admin queue reads, counts
  and resolves the same way after 0063. `tests/migration-0063.sh` runs
  main's own `reportQueue` SQL before and after the migration, on a
  database with the platform grants and reports from before.
- The new build needs 0063 to file reports. Before 0063, its `/denunciar`
  form would fail with a server error, because `file_report` does not
  exist yet. Its admin queue would fail too, because it reads
  `reporter_email`.

So: **apply 0063 first, then deploy.**

1. Merge #80 (0062) and apply 0062 first. This branch is stacked on it.
2. `./scripts/live-migration-status.sh` shows `0063  EM FALTA`, and says
   whether any account has two open reports of one target. 0063 refuses to
   apply in that case and changes nothing, rather than picking which report
   to keep. Decide the extra ones in `/admin/denuncias` first.
3. `./scripts/apply-migrations-from.sh 0063 0063`, then
   `./scripts/live-migration-status.sh` shows `0063  aplicada`. That means
   `file_report` exists, `reports_insert_any` is gone, neither `anon` nor
   `authenticated` can insert into `reports`, and `report_confirmations`
   exists.
4. Deploy. The cron job (`/api/cron/expire`) starts purging, and its summary
   gains `reports: { pendingDeleted, emailsCleared }`.

To reverse: re-create the policy and the grant in a new migration. Do not:
that would bring the impersonation back.

## What the owner must add to the legal texts (not written here)

Legal text is a person's job (CLAUDE.md, "never automate"). No legal draft or
legal page was touched. The owner should add:

- **Privacidade, «Que dados tratamos»:** a visitor who reports something
  gives an email address. Say what is stored with it (what was reported, the
  reason, the optional detail) and that an account's report is linked to the
  account.
- **Privacidade, «Para que usamos os dados»:** the email is used only to
  confirm the report and to follow it up. Name the legal basis.
- **Privacidade, «Quem vê os seus dados»:** only the NGUEZA team sees who
  reported; the reported supplier does not.
- **Privacidade, «Quanto tempo guardamos os dados»:** an unconfirmed report
  is deleted after 24 hours. A visitor's email is removed from a report 90
  days after the report is decided. Say how long account reports are kept
  (unchanged by this slice; today they are kept indefinitely).
- **Regras de conteúdo, «6. Como denunciar»:** today it says to use the help
  form. The owner may want it to mention the «Denunciar» link on each page,
  and that a visitor confirms by email.

## Acceptance

- [ ] `reports_insert_any` is gone. Neither `anon` nor `authenticated` holds
      INSERT on `reports`. A visitor and a signed-in user are both refused a
      direct insert, with any `reporter_id` (`21_reports.sql`,
      `migration-0063.sh`).
- [ ] `file_report()` is the only way an account files. It files as
      `auth.uid()`, refuses an unconfirmed email
      (`report_needs_verified_email`), refuses hidden or unknown targets,
      unknown reasons and detail over 1000 characters, and answers
      `duplicate` for a second open report of one target.
- [ ] A booking is reportable only by its client and its supplier's owner.
- [ ] A supplier reads no report about its listing, reviews, photos or
      bookings, and never who made one. A reporter reads only their own
      reports. An administrator reads all of them.
- [ ] `report_confirmations` has RLS on, no policy, and no grant to `anon` or
      `authenticated`. The visitor functions and the purge are `service_role`
      only. No report function is callable by a visitor
      (`06_function_grants.sql`).
- [ ] Visitor path (integration):
  - a pending row is created and one transactional email is sent (test
    outbox) with a 24-hour link;
  - confirming creates the report with `reporter_email`, and confirming twice
    creates nothing more;
  - an expired, unknown or malformed token is refused with its own outcome;
  - a duplicate sends nothing;
  - the per-email and per-IP limits trip.
- [ ] Account path (integration): files, duplicate, unconfirmed is told,
      booking parties only, and the per-account limit trips.
- [ ] Retention: the purge deletes expired pending reports, and clears visitor
      emails on reports resolved more than 90 days ago, nothing else.
- [ ] `tests/sql/20_table_grants.sql` passes, with `reports` and
      `report_confirmations` among the tables only the server writes.
- [ ] Rehearsal (`tests/migration-0063.sh`):
  - main's report paths give the same answers before and after 0063;
  - 0063 refuses to apply over duplicate open reports and changes nothing.
- [ ] `scripts/live-migration-status.sh` reports 0063 by all four parts, and
      warns about duplicate open reports before it is applied.
- [ ] `/denunciar` works with JavaScript off. A visitor, a verified account,
      an unverified account and a duplicate each see the right page. So do
      the confirm page (button, then each outcome) and the admin queue,
      checked by hand at 390px.
- [ ] `npm run gates` is green.

## Hand check at 390px

11 December 2026, against a seeded local database: migrations, reference
and demo data, one published review, and an account whose email is not
confirmed.

- **Setup.** The dev server ran with every Supabase, mail and image key
  blank, a mock JWKS for the signed-in pages, and mail written to a local
  outbox file.
- **How it was checked.** The viewport was emulated at 390×844 in the
  app's browser pane. The pane was hidden, so there are no screenshots.
  Pages were read as text and as the accessibility tree, and layout was
  measured in the page.
- **Layout.** `scrollWidth` was 390 on every page, and no element went past
  the right edge. Each radio row is 44px tall and 308px wide, and the
  submit button is 308×52.

What each page did:

- **Supplier page.** «Denunciar avaliação» appears under the review and
  «Denunciar este fornecedor» in the footer. Both links are 28px tall, and
  neither overflows.
- **Visitor, reporting the review.**
  - The form showed three reasons, the detail, the email field and the
    sentence about how the email is used.
  - After sending: «Confirme no seu email: Enviámos um link para
    visitante@exemplo.ao …». The address was not in the URL.
  - One transactional mail went to the outbox.
- **The same form without JavaScript.** It was posted with curl as a
  multipart form, the way a browser with JavaScript off sends it. The
  answer was a 303 to `&r=pendente`, the cookie was set and the mail was
  sent.
- **Confirm page.**
  - Opening the link shows only a button. Pressing it gives «Denúncia
    confirmada».
  - Pressing it again gives the same page, and no second report is filed.
  - An unknown token gives «Ligação inválida».
  - An expired link (backdated in the database) gives «Esta ligação
    expirou».
- **Verified account (Ana).**
  - The supplier form had no email field. Sending it gave «Denúncia
    enviada».
  - Reporting the same supplier again gave «Já denunciou este conteúdo;
    está em análise.»
  - On her booking page, «denuncie-a» led to the booking form, with «Não
    compareceu» first. Sending it gave «Denúncia enviada».
- **Visitor duplicate.** The same visitor, typing the email in capitals,
  reported the review again and saw «Já denunciou este conteúdo».
- **Unverified account.** The page said «Confirme primeiro o seu email»,
  with links to `/conta/perfil` and `/ajuda?assunto=conta#contacto`, and
  showed no form.
- **Visitor on a booking link.** Redirected to
  `/entrar?next=/denunciar?tipo=reserva…`.
- **Admin queue.** It listed three open reports. Each card showed:
  - the kind of target and its supplier;
  - the reporter: «Visitante, email confirmado: …» or «Conta: …»;
  - for the review, the review's text, and the reporter's detail;
  - links to the public page and to the supplier's admin page; for the
    booking, «Abrir a reserva 80000000».

  «Arquivar» dismissed one report, and `audit_log` recorded it.
