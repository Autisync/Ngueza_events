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
     harmless: the second press repeats the first answer («Denúncia
     confirmada», or «Já denunciou este conteúdo» when the first press found
     a duplicate) and files nothing. An expired, unknown or malformed link
     gives a clear page, not an error. Confirmation happens when the person presses a button on the
     page, not when the link is opened, because mail scanners open every link
     (the newsletter works the same way).
2. **One path into `reports`: functions.** `reports_insert_any` is dropped,
   and INSERT on `reports` is revoked from `anon` and `authenticated`.
   `reporter_id` can never be chosen by the caller.
   - `file_report(target_type, target_id, reason, detail)` is SECURITY DEFINER
     and granted to `authenticated` only. It sets `reporter_id = auth.uid()`
     and checks that the account is active with a confirmed email, that the
     target is one this account may report (`report_target_ok`), the reason,
     and the detail length. It returns `filed`; `duplicate` when this
     person already has an open report of the same target
     (`ON CONFLICT ... DO NOTHING` on the unique index, so it is race-safe);
     or `limited` past the account limit (decision 4), which it counts
     itself. Each refusal is named (`report_needs_verified_email`,
     `report_target_invalid`, ...).
   - `request_report_confirmation(...)` (holds a visitor's report) and
     `confirm_report(token_hash)` (files it with `reporter_email` set) are
     SECURITY DEFINER and granted to `service_role` only. The server is the
     visitor's only door. `request_report_confirmation` answers `pending`
     for every address, whether or not it already reported the target
     (decision 4).
   - `report_target_ok()` and `report_email_key()` are plain functions that
     no session role can call. They run inside the functions above.
   - **`reports.reporter_verified`** (boolean, default false) is true only
     on a row written by `file_report()` or `confirm_report()`. Every row
     from before 0063 is false: `reports_insert_any` let anyone write any
     `reporter_id`, so the account on an old row may not be the person who
     reported. The admin queue says so (decision 7). Rows are not changed
     otherwise: the account stays visible to the administrator, labelled,
     rather than being cleared, because it is usually genuine and clearing
     it would lose the only lead.
3. **Visitor emails.**
   - New column `reports.reporter_email` (citext). It is null for account
     reports. A check stops a row holding both an account and an email.
   - **A bare address only.** The form (`REPORT_EMAIL` in
     `lib/report-labels.ts`) and the CHECKs on `reports.reporter_email` and
     `report_confirmations.email` accept `local@domain.tld` and nothing
     else: no display name, comment, list or quoting (`x<a@b.ao>`,
     `(c)a@b.ao`, `a,b@c.ao`). A mailer parses those into a different
     mailbox than the string every limit counted. The SMTP mailer is also
     given the recipient as an address object (`{ address }`), so nodemailer
     never parses it as a header.
   - **The canonical mailbox.** `reportEmailKey()` (server) and
     `report_email_key()` (database) apply one rule: lower case, the `+tag`
     dropped, and for `gmail.com` / `googlemail.com` the dots dropped and
     the domain written `gmail.com`. The per-email rate limit is keyed on it,
     and `confirm_report()` treats any open report under the same canonical
     mailbox as a duplicate (under an advisory lock on mailbox and target, so
     two links confirmed at once cannot both pass). The unique index on the
     exact address stays as the backstop. Only Gmail's dots are dropped: on
     other domains a dot may be a different person.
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
4. **Abuse limits**, fixed windows in `rate_limit_hits` (0036), keys
   hashed:

   | Key | Per hour | Per day | Counted by | Why |
   |---|---|---|---|---|
   | Account | 5 | 20 | `file_report()` itself, in the database | Nobody honest files more. Each one costs a person's time to decide. |
   | Email (visitor), canonical mailbox | 3 | 10 | the server (`lib/rate-limit`) | Every attempt that passes sends a real email, so this also stops the form being used to mail strangers. |
   | IP | 10 | 40 | the server (`lib/rate-limit`) | Looser: Angolan mobile networks put many people behind one address (carrier NAT). |

   - **The account limit is in the database** because `file_report()` is
     granted to `authenticated`: anyone signed in can call it through
     PostgREST with the anon key and their own JWT, and skip anything the
     server counts. It uses the same buckets and key hashing as
     `lib/rate-limit.ts` (`sha256(bucket || 0x00 || account id)`), and the
     numbers are mirrored in `REPORT_RULES.accountPerHour/accountPerDay`;
     `tests/sql/21_reports.sql` and the integration tests check that the
     sixth call in an hour is `limited`, however it is called. Every call
     that reaches the count is counted, a duplicate included. The visitor
     functions are `service_role` only, so the server's limits are the
     gate there; there is no second, database-side cap on pending rows per
     mailbox.
   - **A visitor's attempt is counted against the IP first**, and against
     the mailbox only if the IP allowed it, so one client past its own limit
     cannot keep using up other people's allowances by typing their
     addresses. Each attempt that passes both sends a mail (a duplicate
     included), so the mailbox bucket counts mail sent.
   - **One OPEN report per reporter per target.** These are unique partial
     indexes on `(reporter_id, target_type, target_id)` and on
     `(reporter_email, target_type, target_id)`, where status is open or
     reviewing, plus the canonical-mailbox check in `confirm_report()`
     (decision 3). Once a report is resolved, the same person may report the
     same thing again (tested for both paths).
   - **Who is told about a duplicate.** A signed-in account is told on the
     page, «Já denunciou este conteúdo; está em análise.», because it is
     authenticated as the reporter. **A visitor is told only through the
     link.** Whoever types an address has not shown it is theirs, so the
     form gives the same answer and sends the same mail whether or not that
     address already has an open report of the target: «Enviámos um link
     para …». Only the confirm page, reached from the mailbox, says «Já
     denunciou este conteúdo». Otherwise the form would be a yes/no oracle:
     a supplier sees its clients' emails on its bookings, and could type
     them on its own listing to learn which of them reported it, breaking
     decision 6.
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
     - optional detail, up to 1000 characters. A browser submits a
       textarea's line breaks as CRLF while `maxLength` counts them as one,
       so the server and both database functions turn `\r\n` into `\n`
       before measuring and storing: text the textarea accepted is never
       refused as too long;
     - for visitors, an email field and one sentence: the email is used only
       to confirm and follow up the report.
   - Outcomes:
     - an account sees «Denúncia enviada»;
     - a visitor sees «Enviámos um link para \<email\>. A denúncia só chega à
       equipa depois de confirmar.» The address travels from the action to
       this page in a ten-minute httpOnly cookie scoped to `/denunciar`,
       never in a URL. A visitor sees this whether or not the address
       already reported the target (decision 4);
     - an error (no reason, detail too long, an invalid email, the rate
       limit) shows the form again with the message above it and **what was
       typed filled back in**: reason, detail and email travel in a second
       ten-minute httpOnly cookie scoped to `/denunciar`
       (`ngz_denuncia_rascunho`, base64url JSON), tied to the one target
       they were typed for, and deleted by any other outcome. A detail too
       long for a cookie (about 3500 bytes) is cut at its end, never
       refused. Only these error outcomes carry the `#denunciar` anchor; an
       outcome page has no form, and with the anchor the client router kept
       the submit button's scroll position, leaving the heading above the
       screen;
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
       «Conta indicada, não verificada (denúncia antiga): email» for a row
       from before 0063 that names an account (`reporter_verified` false),
       or «Denunciante desconhecido» for old anonymous rows;
     - links to the public page, the supplier's admin page, or the booking
       in the console.
   - **The queue is paged**, because anyone can now file: 50 open reports at
     a time, oldest first, by keyset on `(created_at, id)`, never `OFFSET`
     (`reportQueue(adminId, { after })`). «A mostrar N de M denúncias
     abertas…» appears when there is more than one page; «Denúncias
     seguintes →» carries the last row's cursor (`?depois=<created_at to
     the microsecond, UTC>|<id>`), and «← Das mais antigas» goes back to the
     start. A malformed cursor starts from the oldest rather than failing.
8. **Email.** The confirmation goes through the same mailer as the newsletter
   confirmation (`lib/email.ts mailer()`), in plain text, in Portuguese, with
   a link valid for 24 hours. It is sent as `transactional`, not
   `marketing`, so a marketing unsubscribe can never stop someone
   confirming a report. The copy is in `renderReportConfirmation()` (pure,
   unit-tested). A duplicate gets the same mail as any other attempt.

## Accepted trade-offs

- **Anyone can use up a person's visitor allowance.** The per-mailbox limit
  (3 an hour, 10 a day) is keyed on an address the caller types, so someone
  who submits a person's address uses up that person's allowance, and that
  person cannot report *as a visitor* until the window passes. Accepted,
  because that limit is the only cap on how much mail the form sends to one
  stranger: it has to count every mail sent, whoever asked for it. Three
  things keep the cost small: the IP is counted first, so one client past
  its own limit cannot go on spending other people's allowances; the victim
  can still report straight away by signing in (the account path does not
  use the email bucket); and the victim's mailbox receives at most 3 links
  an hour and 10 a day from this form. A refusal by the email bucket is
  shown as the same «Recebemos muitas denúncias…» as the IP's, so it tells
  nothing about the address.
- **A visitor who already reported gets a second link.** Because the form
  must answer every address the same way, a visitor who reports the same
  thing twice receives a second mail, and learns it was a duplicate only
  when opening it. That costs one mail, within the limits above.
- **No database-side cap per mailbox.** `request_report_confirmation()` is
  `service_role` only, so the server's limits are the gate; a pending row
  that is never confirmed is deleted after 24 hours.

## Retention

| What | Kept | By |
|---|---|---|
| A pending visitor report (email, target, reason, detail) | until `expires_at` (24 h after it was made), confirmed or not | `purge_report_data()`, from `/api/cron/expire` (every 5 min) |
| A visitor's email on a report | until **90 days after the report is resolved** (upheld or dismissed), then set to null | the same |
| An open report's email | for as long as it is open | — |
| What a visitor typed, after an error (`ngz_denuncia_rascunho`) | 10 minutes, in the visitor's browser only; deleted by the next outcome that is not an error | the cookie's `Max-Age` |
| The address a link went to (`ngz_denuncia_email`) | 10 minutes, in the visitor's browser only | the cookie's `Max-Age` |
| Rate-limit counters (hashed keys, no address or IP in the clear) | one day | `prune_rate_limits()` (0036) |

The numbers are set in `REPORT_RULES` in `lib/report-labels.ts`
(`confirmHours`, `emailRetentionDays`, `detailMax`, and the account limit
`accountPerHour`/`accountPerDay`). The server passes the first three to the
functions that use them; the account limit is mirrored inside
`file_report()` (decision 4). `file_report()` and
`request_report_confirmation()` refuse detail over 1000 characters
(`report_detail_too_long`), `report_confirmations` has the same CHECK, and
it refuses a pending window over 7 days, as a second wall. `reports` itself
has **no** detail-length constraint: Postgres checks a constraint on every
UPDATE, even one added `NOT VALID`, so a longer detail written before 0063
(the open insert allowed any length) would have made that report impossible
to resolve. `tests/migration-0063.sh` and `21_reports.sql` resolve a legacy
row with a 1500-character detail. Account reports keep `reporter_id` as
before; this slice does not change how long they are kept.

## Rollout

**Apply 0063 before the deploy.** That order is safe; the other is not.

- The build deployed today inserts no report. Its admin queue reads, counts
  and resolves the same way after 0063, including a report from before
  whose detail is longer than 1000 characters. `tests/migration-0063.sh`
  runs main's own `reportQueue` SQL before and after the migration, on a
  database with the platform grants and reports from before (an anonymous
  one, one with a 1500-character detail, and a client's).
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
   `authenticated` can insert into `reports`, `report_confirmations`
   exists, and `reports.reporter_verified` exists. Every report already in
   the table then reads `reporter_verified = false`, and the new queue
   labels the ones that name an account «Conta indicada, não verificada
   (denúncia antiga)». Nothing in a pre-existing row blocks the migration
   other than duplicate open reports by one account: a long detail does not
   (there is no table constraint on it).
4. Deploy. The cron job (`/api/cron/expire`) starts purging, and its summary
   gains `reports: { pendingDeleted, emailsCleared }`.

The account limit's counters go in the existing `rate_limit_hits` table
(0036), buckets `report:account:h` and `report:account:d`. Nothing needs
carrying over: the build deployed today files no report.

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
- **Privacidade, if it lists cookies:** two functional cookies, httpOnly,
  scoped to `/denunciar`, kept 10 minutes: `ngz_denuncia_email` (the
  address a confirmation link was sent to, so the next page can show it)
  and `ngz_denuncia_rascunho` (what a visitor typed — reason, detail, email
  — kept only when the form comes back with an error, so it is not lost).
  Neither is used for anything else.
- **Privacidade, «Quanto tempo guardamos os dados»:** rate-limit counters
  hold a hash of the email address or IP, never the address itself, for one
  day.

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
  - an address that already has an open report of the target gets the same
    answer (`pending`) and the same mail as a fresh one; its link says
    `duplicate`, twice, and files nothing;
  - `+tags` and Gmail dots are one mailbox: one allowance, one open report;
  - only a bare address is accepted, by the form and by the database;
  - the per-email and per-IP limits trip; an attempt the IP refused does not
    count against the mailbox.
- [ ] Account path (integration): files, duplicate, unconfirmed is told,
      booking parties only, and the per-account limit trips, also when
      `file_report()` is called directly as PostgREST would.
- [ ] After an account's report is resolved, the same account may report the
      same target again (`21_reports.sql`).
- [ ] Rows from before 0063 read `reporter_verified = false` and show as
      «Conta indicada, não verificada (denúncia antiga)»; a legacy row with a
      1500-character detail can still be resolved.
- [ ] A detail of up to 1000 characters with CRLF line breaks is accepted;
      an error keeps what was typed.
- [ ] The admin queue is paged by keyset, 50 at a time.
- [ ] Retention: the purge deletes expired pending reports, and clears visitor
      emails on reports resolved more than 90 days ago, nothing else.
- [ ] `tests/sql/20_table_grants.sql` passes, with `reports` and
      `report_confirmations` among the tables only the server writes.
- [ ] Rehearsal (`tests/migration-0063.sh`):
  - main's report paths give the same answers before and after 0063;
  - 0063 refuses to apply over duplicate open reports and changes nothing.
- [ ] `scripts/live-migration-status.sh` reports 0063 by all five parts, and
      warns about duplicate open reports before it is applied.
- [ ] `/denunciar` works with JavaScript off. A visitor, a verified account,
      an unverified account and a duplicate each see the right page. So do
      the confirm page (button, then each outcome) and the admin queue,
      checked by hand at 390px.
- [ ] `npm run gates` is green.

## Hand check at 390px

The implementer's first record (11 December 2026, written before the review)
covered the screens this slice adds; its findings that this review did not
change still hold and are summarised at the end. The review fixes were
checked again, in two rounds, both on 11 December 2026, against seeded
local databases (migrations, reference and demo data). Every Supabase, mail
and image key was blank; mail went to a local outbox file; signed-in pages
used a mock JWKS and a session row (the local verification recipe). Dev
servers, mocks and databases were removed afterwards.

**How it was checked, and its limits.** The viewport was emulated at
390×844 in the app's browser pane. Screenshots did come back (at half
scale), but most facts below were read as page text and accessibility
tree, or measured in the page (`scrollWidth`, element boxes). Over-long
details were put in the textarea by script (past its `maxLength`, as a
non-browser client could), and the no-JavaScript form was posted with curl
as a multipart form. There is no end-to-end suite.

### Round 1: after the review fixes, before the last two edits

The database also held 40 anonymous reports from "30 days ago" and 10 that
name an account (Ana's or João's) inserted directly, as the old open insert
allowed, plus one booking report Ana filed through `file_report()` with a
CRLF detail.

- **Visitor reports a supplier** (`cliente.real@exemplo.ao`): «Confirme no
  seu email — Enviámos um link para cliente.real@exemplo.ao…», one
  transactional mail. The outcome page then opened scrolled 553px down,
  with its heading above the screen: the redirect kept `#denunciar`, which
  only the form has. Fixed (the anchor is now added only to the error
  outcomes that show the form); after the fix the heading sat at 200px with
  the page at the top.
- **Confirm page.** Only a button; pressing it gave «Denúncia confirmada».
- **Visitor duplicate.** The same address in capitals, another reason: the
  **same** «Enviámos um link para cliente.real@exemplo.ao…» page (`r=pendente`),
  and a second mail in the outbox. Nothing on the page differed from a
  fresh address.
- **That duplicate's link.** Pressing the button gave «Já denunciou este
  conteúdo; está em análise.» Opening the link again and pressing a second
  time gave the same page, not «Denúncia confirmada». Still one report by
  that address.
- **CRLF detail.** In the browser, 500 lines of one letter (999 characters;
  the textarea did not flag it too long) went through to «Confirme no seu
  email», stored as 999 characters with no CR. Posted without JavaScript,
  the same text as 1498 bytes with CRLF got a 303 to `r=pendente`, stored as
  999 characters. A 1401-character detail got `r=erro_detalhe` and the form
  back with the reason, the email and the detail filled in. (The first
  version of the kept draft cut that detail to 1260 characters; it was
  changed to base64url, after which all 1401 came back, in a 2972-byte
  cookie.) A 3611-character detail came back cut at its end to 2130
  characters, with the message at the top of the screen (35px).
- **Admin queue** (52 open reports). The first page showed 50 cards and «A
  mostrar 50 de 52 denúncias abertas, das mais antigas para as mais
  recentes.» The 10 direct-insert rows read «Conta indicada, não
  verificada (denúncia antiga): …», the 40 anonymous ones «Denunciante
  desconhecido». «Denúncias seguintes →» (169×26px) led to a page of 2:
  Ana's booking report as «Conta: ana.cliente@exemplo.ao» with its detail,
  and the visitor's as «Visitante, email confirmado: cliente.real@…»; «←
  Das mais antigas» led back. «Arquivar» on an old card left «50 de 51», and
  `audit_log` recorded it. `?depois=nonsense` showed the first page.
  `scrollWidth` was 390 on every page, and nothing went past the right edge.

### Round 2: the form's error round-trip, after the last edits

These edits (the anchor, and keeping what was typed through an error) came
after round 1's gates run, so they were checked again, by typing into the
form where possible.

- **Invalid email** (`ana@exemplo`, which the browser accepts and the server
  does not), with a reason chosen and two typed lines of detail: the form
  came back with «Escreva um endereço de email válido…» at the top (35px),
  «Informação incorrecta» still chosen, both lines in the detail and
  `ana@exemplo` in the email field. `scrollWidth` 390, nothing past the
  right edge (screenshot seen).
- **Then corrected and sent:** «Confirme no seu email — Enviámos um link
  para ana.teste@exemplo.ao…», heading at 200px, page at the top. Opening
  the error URL again afterwards showed an empty form: the kept draft had
  been deleted.
- **Over-long detail** (1415 characters with line breaks): «O detalhe tem
  no máximo 1000 caracteres.», with the reason, the email and all 1415
  characters back, unchanged (screenshot seen). The same error URL for
  another supplier showed an empty form: a draft fills only the target it
  was typed for.
- **Without JavaScript** (curl, multipart): 999 characters typed as 1498
  bytes of CRLF → `r=pendente`, stored as 999 characters with no CR. 1406
  characters → `r=erro_detalhe#denunciar`, and the page then served had the
  reason checked, all 1406 characters and the email.
- **The mailbox limit, through `+tags`:** `Lim.Teste+a…d@exemplo.ao` four
  times → three `r=pendente`, then `r=limite#denunciar` with «Recebemos
  muitas denúncias a partir daqui…» and the email filled back in.

The admin queue, the confirm page and the account path were not looked at
again in round 2: nothing in them changed after round 1.

### From the implementer's first record, unchanged by the review

The supplier page shows «Denunciar avaliação» under each review and
«Denunciar este fornecedor» in its footer (28px links, no overflow). Each
radio row is 44px tall and the submit button 308×52. A verified account's
form has no email field and ends at «Denúncia enviada»; reporting again
gives «Já denunciou este conteúdo; está em análise.»; its booking page's
«denuncie-a» opens the booking form. An unverified account sees «Confirme
primeiro o seu email» with links to `/conta/perfil` and help, and no form.
A visitor on a booking link is sent to `/entrar?next=…`. An unknown token
gives «Ligação inválida», an expired one «Esta ligação expirou».
