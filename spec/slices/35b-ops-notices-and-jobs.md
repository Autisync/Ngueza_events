# Slice 35b — operational notices and jobs: suspension emails, newsletter retention, disputes reach the team

**Status:** in review.
**Migration:** `supabase/migrations/0067_ops_notices_and_jobs.sql` (number
reserved for this slice; 0064–0066 are neighbouring slices built in
parallel, and 0067 is written so they can land in any order, see decision 7).
**Owner decisions, 17 December 2026 (settled):**
- suspending an account sends one email with the reason and how to appeal;
- newsletter rows unsubscribed more than 30 days ago are deleted by a daily job;
- a client's dispute automatically opens a help request with a response deadline;
- the email domain is `ngueza.co.ao`.

**Changes people see:**
- A suspended person gets one email: the reason, and how to contest it.
  When the account is reactivated, they get one more.
- A client who says «não recebi» to a refund statement is told when the
  NGUEZA team will answer.
- The parceiro sees that the team was told.
- The team sees the request in `/admin/apoio`, with its deadline in Luanda
  time and a link to the booking.
- An administrator now writes a reason when suspending, and can suspend
  any account (clients too) from the account's own page.

## The problem

1. **A suspended account was told nothing.** `setAccountStatus`
   (`lib/admin.ts`) set `profiles.status = 'suspended'` and nothing else.
   The person found out only by failing to sign in. No email went out, no
   reason was recorded, and there was no way to appeal. A suspended
   *listing* already sent `provider_suspended` (0019), with a reason. But
   its email pointed to `fornecedores@ngueza.com`, an address on the old
   domain. And a client-only account could not be suspended from any
   screen at all: `/admin/utilizadores/[id]` said so.
2. **No job deleted unsubscribed newsletter rows.** 0009 and 0048 keep a
   row (and its consent trail) for as long as the database lives. That
   includes rows of people who left. Retention is a promise we could not
   keep.
3. **A client's dispute reached the parceiro only.** When a client answers
   a refund statement with `client_response = 'disputed'` (0045,
   `answerRefund`), the outbox emails the parceiro (`refund_disputed`).
   The team was never told, even though this is exactly where a person
   needs us.

## Decisions

### Suspension notices (A)

1. **The reason is written for the person.** It goes in a new column,
   `profiles.suspension_reason`: text, 3 to 1000 characters, null unless
   `status = 'suspended'`. It is written in the same UPDATE that
   suspends. Internal notes stay in `admin_notes` (0040), which nothing in
   this slice reads.
   - **Only an administrator may set it.** A new trigger,
     `profiles_suspension_reason`, refuses a change by any other session
     role (`insufficient_privilege`). It is a separate trigger, not a
     branch of `profiles_guard_account()`: other slices re-create that
     function, and re-creating it here would undo their change, or theirs
     would undo this one.
   - **The trigger clears the reason whenever the status is not
     `suspended`** (reinstated, erased, or new), whoever wrote the row. So
     an old reason is never shown again.
   - **The person can read their own reason** (own-row RLS, unchanged).
2. **The emails ride on the audit trail, as the listing notices do (0019).**
   - `profiles_audit` now also watches `suspension_reason`.
   - A new trigger on `audit_log`, `audit_log_notify_account`, enqueues
     `account_suspended` when a status goes `active → suspended`, and
     `account_reinstated` for `suspended → active`. `deleted` (erasure)
     writes to nobody.
   - **Idempotent by construction.** An audit row exists only when the
     status actually changed. A double click, a replayed form, or twenty
     administrators at once change it once. The rest change nothing, write
     no audit row, and send nothing. The outbox key `(source_table =
     'audit_log', source_id = audit id, kind, recipient)` also stops a
     retried trigger from enqueuing twice. `lib/admin.ts` adds `and status
     is distinct from $2`, so a repeat is a no-op even before the trigger
     runs. `tests/concurrency-ops.sh` races 20 sessions, half without that
     guard: one email.
   - **What the email can say is fixed by its context:** `profile_id`,
     `full_name` and `reason`, nothing else. It carries no administrator,
     no note and no audit details. The SQL test and the integration test
     assert the exact keys.
3. **How to appeal** (`appealLines`, `lib/notify.ts`):
   - reply to the email (its Reply-To is the team);
   - or write to `SUPPORT_EMAIL`, `suporte@ngueza.co.ao` by default;
   - or use the help form, `/ajuda?assunto=conta#contacto`.
   The help form already accepts a visitor who is signed out, which a
   suspended person is. A suspended listing's email (`provider_suspended`)
   now gives the same three ways (`assunto=fornecedor`), instead of the
   old-domain address. Reply-To is new in `lib/email.ts` for SMTP, Resend
   and the outbox file, and only these three kinds set it.
4. **A suspension needs a reason, in the app.** `setAccountStatus` refuses
   a blank or out-of-range reason as `{ ok: false, reason: 'reason' }`.
   The form says so and opens again. The bounds are counted in characters
   (code points, `[...text].length`), as the column's `char_length` CHECK
   counts them, so «😀😀» is two characters and is refused cleanly. Should
   the two counts ever disagree, a `profiles_suspension_reason_check`
   violation is still answered as the refusal `reason`, never a server
   error. The database allows a null reason
   (main's build, and accounts suspended before 0067). The email then says
   no reason was given and how to ask for it. One form,
   `app/admin/AccountStatusForm.tsx`, serves both the parceiro's page
   («Conta do responsável») and the account's own page («Suspensão»,
   new). It shows the reason the person was sent, and works without
   JavaScript.
4a. **The reason shown is the reason emailed.** The email goes out only on
   the change of status, so rewriting `suspension_reason` while the
   account stays suspended would send nothing while the console showed
   the new text as «Motivo enviado à pessoa». `profiles_suspension_reason`
   therefore refuses, from any session role (administrators included), a
   change of reason while the status stays `suspended`
   (`check_violation`, constraint `suspension_reason_fixed`). No screen
   offers it; a direct PostgREST or SQL write is refused. To say
   something else, reinstate and suspend again, which emails the new
   reason.
4b. **An erased account stays erased.** `profiles_guard_account` (0059)
   lets an administrator set any status, so a hand-made form post could
   move a `deleted` account back to `active` (with `deleted_at` still set
   and its data possibly gone) or to `suspended`. A new trigger,
   `profiles_guard_erased`, refuses any move out of `deleted` from a
   session role, administrators included (constraint
   `admin_status_deleted`, which `lib/admin` turns into the refusal
   `deleted`: «Esta conta foi eliminada: não pode ser reactivada nem
   suspensa.»). A server path (service role, a migration) can still
   correct a mistake by hand. This closes a hole that was already open on
   main through `doSetAccountStatus` for parceiro accounts.

### Newsletter retention (B)

5. **`purge_unsubscribed_newsletter()`** (SECURITY DEFINER, `service_role`
   only) deletes rows with `status = 'unsubscribed'` and
   `coalesce(unsubscribed_at, updated_at) < now() - 30 days`. Their
   consent events go with them, by cascade, which 0013 allows. It returns
   the count.
   - Safe twice, at once, or on an empty table.
   - `bounced` and `complained` rows are **kept**: they are the
     suppression list that stops us mailing a dead or hostile address.
   - The migration itself deletes nothing. The first daily run does.
6. **A third scheduled job, `daily`**, follows the slice-34 pattern:
   - `/api/cron/daily`, behind the same `CRON_SECRET`, wrapped in
     `recordRun('daily')`, so every run lands in `job_runs`;
   - `job_health()` lists it, and calls it stale after **49 hours** (two
     missed runs plus an hour of slack). Past two hours the detail reads
     in hours;
   - it is scheduled at 02:30 UTC (03:30 in Luanda) in the Cloudflare
     cron Worker (`wrangler.toml`, `SCHEDULES`), with the Portainer
     fallback service and the Vercel Pro snippet updated;
   - `/admin` names it «Apagar subscrições canceladas há mais de 30 dias
     (diária)», and `docs/runbooks.md` covers it.
   - **Can an address be re-added against its will within the 30 days?**
     No, and this slice closes the one gap there was.
     - `subscribe()` already left an existing row alone and sent nothing
       unless it was `pending`.
     - But `confirm()` confirmed any row its token matched. An old
       confirmation link from the first email could therefore put an
       unsubscribed address back on the list. Now `confirm()` moves only a
       `pending` row (and checks again in the UPDATE, so a concurrent
       unsubscribe wins), and `unsubscribe()` drops the confirm token.
   - **The trade-off:** someone who left and changes their mind within 30
     days cannot rejoin until the row is purged.
   - **After the purge** the address is unknown. Signing it up again
     starts a fresh double opt-in. Nothing is sent to it except that one
     confirmation, and nothing is sent at all unless it is confirmed.

### Disputes open a help request (C)

7. **`platform_settings`**: one row, typed columns, administrator-editable
   at runtime. Nothing else in the codebase was a settings table, and a
   key/value text table would lose the CHECK on each value. Today it
   holds `dispute_response_hours` (default **48**, between 1 and 720).
   - **Access:** RLS lets administrators read and update. Visitors get no
     grant at all. Signed-in users may update that one column only (under
     RLS, so administrators only). Nobody can insert or delete the row.
   - **Changes are audited** (`target_type = 'setting'`, added to the
     audit CHECK).
   - **Where to change it:** `/admin/apoio` («Prazo para responder a uma
     disputa»). A change applies to disputes opened after it. A request
     keeps the deadline it was given.
8. **`support_requests.refund_attestation_id`** (unique, `on delete
   restrict`) and **`respond_by timestamptz`**. The link is stored once,
   from the request to the statement. The statement finds its request
   through this column, so the link works both ways. A second column
   pointing back would be a copy that could disagree.
   - A CHECK requires a deadline on a dispute's request.
   - A trigger refuses re-pointing the link, for anyone.
   - The insert policy refuses either column from `anon` and
     `authenticated`. So a client cannot take a dispute's one slot by
     filing a request that names it first, nor choose their own deadline.
9. **`refund_attestations_open_help`** (AFTER UPDATE OF `client_response`,
   SECURITY DEFINER) opens the request when a statement becomes
   `disputed`, in the same transaction as the client's answer.
   - **The request:** it belongs to the client, about `pagamento`. It
     names the booking reference and the parceiro, and quotes the
     client's note. Its deadline is `now() + dispute_response_hours`.
   - **Exactly one per dispute:** `ON CONFLICT (refund_attestation_id) DO
     NOTHING`, on top of 0045's "the client answers once". Twenty
     administrators re-disputing one statement at once still leave one
     request (`tests/concurrency-ops.sh`).
   - **The team is emailed** through the existing `support_request_new`.
     Its context now carries `respond_by` and `dispute`, and the email
     reads «Disputa de devolução — … · Responder até … (hora de Luanda)».
   - **Who sees what:**

     | Who | Sees |
     |---|---|
     | Team (`/admin/apoio`) | Fraud first, then overdue, then oldest; the order is the query's (`lib/support` `supportQueue`), not only the page's, so a request past its deadline is never left outside the 100 loaded when the inbox is long. Each request shows «Responder até» or «Prazo ultrapassado», in Luanda time, and links to the booking's console page. |
     | Console timeline | Both statements: the parceiro's, with the amount formatted by `lib/money` and the method named by `lib/refunds`; and the client's answer. Also the request, with its deadline. |
     | Client (`/reservas/[id]`) | «Abrimos um pedido de ajuda à equipa NGUEZA. Respondemos por email até …». |
     | Parceiro | «A equipa NGUEZA foi avisada e pode contactá-lo.» Never the request itself (RLS). |
10. **Disputes from before 0067** get their request when 0067 is applied.
    - There is one request each, with a deadline counted from the
      migration, and a message that says it was opened late and gives the
      dispute's date in Luanda time.
    - The team is emailed for each.
    - `scripts/live-migration-status.sh` counts them first, read-only.
11. **Neighbouring migrations.** 0067 widens three CHECK lists: the
    outbox's kinds, the audit trail's targets, and `job_runs.job`. It
    reads each from the catalogue and re-adds every value present, so a
    value added by 0064, 0065 or 0066 survives in either order (the
    pattern of 0061). `tests/migration-0067.sh` plants a neighbour's value
    and checks it is still there afterwards. `job_health()` is re-created
    with `daily` added. If a neighbour also re-creates it, the later
    migration must carry both.

**No money moves and no refund behaviour changes.** Refund statements are
read, never written, by this slice. Amounts are formatted only in
TypeScript (`lib/money`).

## Accepted trade-offs

- An account suspended before 0067 has no reason. The admin screen says
  «Sem motivo registado». Reinstating it sends the reinstatement email.
- Main's build, between applying 0067 and the deploy, suspends without a
  reason. Its notify worker cannot render `account_suspended`, so such a
  row fails after its retries (see Rollout).
- A suspended account's email is sent to `profiles.email`. An account
  without an address (none today) gets nothing.
- `account_suspended` also appears in the in-app inbox of an account that
  cannot sign in. Harmless, and it is there if the account comes back.
- A deadline is a promise to the client, not an SLA engine. Overdue
  requests are ordered and flagged, but nothing escalates on its own.

## Rollout

**Apply 0067, then deploy, then run the daily job once.**

1. `./scripts/live-migration-status.sh` shows `0067  EM FALTA` and counts,
   read-only:
   - the disputes that will get a help request (and one team email each);
   - the newsletter rows the first daily run will delete;
   - the accounts already suspended (they get no email now).
2. `./scripts/apply-migrations-from.sh 0067 0067`. The status script then
   shows `0067  aplicada`.
   - Main's build keeps working on 0067. `tests/migration-0067.sh` runs
     main's suspension, support queue, help form, refund answer and
     `job_health` after it.
   - **Until the deploy, avoid suspending or reinstating accounts.**
     Main's mailer does not know the two new kinds, and such a row ends
     `failed` after its retries. If one does, it counts in the outbox
     health on `/admin`. Write to that person by hand: this slice adds no
     way to re-queue a failed row.
   - `/api/saude` turns 503 with `daily: nunca correu com sucesso` from
     this point until step 4.
3. Deploy the build, and `cd deploy/cloudflare-cron && npx wrangler
   deploy`. The new cron trigger lives in `wrangler.toml`.
4. Run the daily job once by hand. `/api/saude` is green again.

   ```bash
   curl -fsS -X POST -H "authorization: Bearer $CRON_SECRET" https://www.ngueza.co.ao/api/cron/daily
   ```

5. Optional: set `SUPPORT_EMAIL` on Vercel if the team's mailbox is not
   `suporte@ngueza.co.ao`. **That mailbox must exist and be read:**
   suspension emails send replies there.

The new build before 0067 would fail on `suspension_reason`,
`platform_settings` and `support_requests.respond_by`. Do not deploy first.

**To reverse:** a new migration dropping the two triggers stops the emails
and the automatic requests. Rows already written stay as they are.

## What the owner/lawyer must add (not written here)

Legal text is a person's job (CLAUDE.md, "never automate"). No legal draft
or page was touched.

- **Privacidade, «Quanto tempo guardamos os dados»:** a newsletter
  subscription that was cancelled is deleted 30 days after cancellation,
  with its consent record. Addresses that bounced or complained are kept
  so we never write to them again; say for how long.
- **Privacidade, «Que dados tratamos»:** when an account is suspended, we
  record the reason and send it to the person. When a client disputes a
  refund, we open a help request with the client's note, and the team
  sees the booking's refund statements.
- **Termos (suspension clause):** the person is told the reason and can
  contest it by replying, writing to `suporte@ngueza.co.ao`, or using the
  help form. Whether to promise a time to answer an appeal is the owner's
  call. Nothing here sets one.
- **Termos / cancellation policy:** if the owner wants to promise clients
  a response time on refund disputes, the default is 48 hours and an
  administrator can change it. The wording, and whether to promise
  anything at all, is not written here.

## Acceptance

- [x] Suspending an account needs a reason of 3 to 1000 characters,
      counted in code points as the database counts them (app), and only
      an administrator may write one (database). Reinstating or erasing
      clears it.
- [x] Suspending sends exactly one `account_suspended` email: to the
      person, with the reason, Reply-To the team, the team's address and
      the help form link. A double click, a replay or 20 concurrent
      sessions send no second one (`23_ops_notices.sql`,
      `ops-notices.test.ts`, `concurrency-ops.sh`). Rewriting the reason
      while the account stays suspended is refused, so the reason shown
      is always the one emailed.
- [x] An erased account is never reactivated or suspended from a session,
      administrators included; the admin sees the refusal `deleted`.
- [x] The email's context holds only `profile_id`, `full_name` and
      `reason`. An internal note on the account never reaches it.
- [x] Reinstating sends exactly one `account_reinstated`, without the old
      reason. Erasure sends nothing.
- [x] A suspended listing's email gives the same three ways to appeal, on
      `ngueza.co.ao`.
- [x] `/admin/utilizadores/[id]` suspends and reinstates any account but
      one's own. Both screens show the reason the person was sent.
- [x] `purge_unsubscribed_newsletter()` deletes only rows unsubscribed
      more than 30 days ago, with their consent events. A second run and
      an empty table delete nothing. Only `service_role` can call it.
- [x] `/api/cron/daily` refuses without the secret, runs the purge, and
      records a `job_runs` row. `job_health()` reports `daily`, healthy
      for 49 hours after a success. The Cloudflare Worker schedules it at
      `30 2 * * *`.
- [x] An unsubscribed address cannot be put back by an old confirmation
      link or a new signup until its row is purged. After the purge, a
      signup starts a fresh double opt-in.
- [x] A client's dispute opens exactly one help request (unique on
      `refund_attestation_id`; idempotent under concurrency). It is linked
      to the statement, and the statement finds it. Its `respond_by` is a
      `timestamptz` of now + `dispute_response_hours`. A `received` answer
      opens none.
- [x] `platform_settings`:
      - administrators read and change it within 1 to 720 hours, and the
        change is audited;
      - a client reads nothing and changes nothing;
      - a visitor has no grant;
      - nobody inserts or deletes the row;
      - signed-in users hold UPDATE on `dispute_response_hours` only.
- [x] A client cannot file a request that names a dispute or sets a
      deadline. Nobody can re-point a request or drop its deadline.
- [x] The request is in `/admin/apoio` with «Responder até» or «Prazo
      ultrapassado» in Luanda time, and on the booking's console timeline.
      Fraud and overdue requests are loaded first by the query, even with
      more than 100 open requests.
      The team's email carries the deadline. The client sees when the
      team will answer. The parceiro sees that the team was told, and
      nothing more.
- [x] Disputes recorded before 0067 get one request each when it is
      applied. Main's build still works on 0067 (`migration-0067.sh`). A
      neighbour's CHECK values survive.
- [x] No amount of money and no refund behaviour changes.
- [x] `npm run gates` green. `spec/schema.sql` regenerated.

## Hand check at 390px

18 December 2026, against a local seeded database (migrations, reference
and demo data, `ngz_opsjobs_dev`).

**Setup.** Every Supabase, mail and image key was blank, and mail went to
the local outbox file. Signed-in pages used a mock JWKS and `auth.sessions`
rows: the local verification recipe, on its own ports (54467 and 3467) so
the parallel slices were not disturbed. The fixtures were João's booking
at Salão Horizonte, cancelled by the parceiro with a stated refund that
João disputed as himself, a help-form request about fraud, and Ana's
account suspended by the administrator. The viewport was emulated at
390×844 in the app's browser pane, with screenshots at 0.6 scale. Facts
were read from the page, and `scrollWidth` was measured. The dev server,
mock and databases were removed afterwards.

- **`/admin/apoio`.**
  - The fraud request comes first, then «Disputa de devolução · reserva
    D2A28CB5».
  - The dispute shows «Responder até 20 de dezembro de 2026 às 01:00 (hora
    de Luanda)», 48 hours after it was opened at 01:00 Luanda time. Then
    the message (parceiro, reference, «Nota do cliente: …») and the link
    «Ver a reserva, a devolução declarada e a resposta do cliente».
  - `scrollWidth` 390.
  - After `respond_by` was moved into the past in the database, the pill
    read «Prazo ultrapassado» with the time in Luanda.
- **Deadline setting** (same page).
  - Saving 36 gave «Prazo guardado.», and the audit trail on `/admin`
    showed `setting · dispute_response_hours: 48 → 36`.
  - 999, posted past the field's `max` by script, gave «Indique um número
    inteiro de horas, entre 1 e 720.» and changed nothing.
- **Console timeline** (`/admin/consola/reserva/…#cronologia`).
  - The parceiro's statement is now worded «Devolução registada pelo
    parceiro: 450 000,00 Kz, por transferência bancária» with «Referência:
    TRF-2026-118» under it.
  - The first look printed the method's code («transferencia»). That was
    fixed in this slice, and the integration test asserts the words.
  - The client's «Cliente diz que não recebeu a devolução» and the help
    entry «responder até 17/12/2026 23:01» (Luanda) are both there.
- **`/admin/utilizadores/[Ana]#estado`.**
  - «Conta suspensa. Motivo enviado à pessoa: «Pediu pagamentos fora da
    plataforma a dois clientes.»» and «Reactivar conta».
  - Reactivating gave «Conta reactivada. A pessoa recebe um email…».
  - A two-character reason, posted past `minlength`, gave the refusal
    message. After this check the form now opens again on that refusal.
  - The form submitted twice in a row by script made **one**
    `account_suspended` row.
  - The «Fornecedores» card no longer says suspension is impossible.
- **`/admin/fornecedores/[Horizonte]#conta`.** «Suspender conta…» opens
  the reason field. With `?erro=conta_reason` it opens by itself under the
  message.
- **Emails** (`/api/cron/notify`, then the outbox file).
  - The suspension email: greeting, «Motivo: …», the three ways to appeal,
    with `replyTo: suporte@ngueza.co.ao`.
  - The reinstatement email has no old reason and links to `/entrar`.
  - The team's email: «Disputa de devolução — pagamento · ref. D2A28CB5»,
    with «Responder até: 20 de dezembro de 2026 às 01:00 (hora de Luanda)».
- **`/reservas/[id]#devolucao`** as João: «Disse que não recebeu», then
  «Abrimos um pedido de ajuda à equipa NGUEZA. Respondemos por email até 20
  de dezembro de 2026 às 01:00 (hora de Luanda).» `scrollWidth` 390.
- **`/painel/…/reservas/[id]`** as the parceiro: under the client's note,
  «A equipa NGUEZA foi avisada e pode contactá-lo.» No deadline and no
  help request appear. `scrollWidth` 390.
- **`/admin` «Tarefas agendadas».** «Apagar subscrições canceladas há mais
  de 30 dias (diária) — OK · último sucesso há 0 min», after
  `/api/cron/daily` answered `{"newsletterDeleted":0}`.
  - `/admin` measured `scrollWidth` 492 at 390. The cause is the
    screen-reader table of the bookings chart (`dash-module srOnly`), from
    before this slice. It is not changed here.

**After the review fixes, 19 December 2026.** Same recipe, a fresh
`ngz_opsjobs_dev` (migrations, reference and demo data), ports 54468 and
3467, 390×844. Only the screens the fixes touched were checked again.

- **`/admin/apoio` with 106 open requests.** 105 old «Outro assunto»
  requests from ten days ago, then one `pagamento` request a day old with
  `respond_by` an hour in the past. The overdue one is first, with
  «Prazo ultrapassado 19 de dezembro de 2026 às 07:41 (hora de Luanda)»,
  then the oldest. The page shows 100 requests and the counter shows 106.
  `scrollWidth` 390. Before this fix it would not have been loaded at
  all: it was the newest of 106 and the query took the oldest 100.
- **`/admin/utilizadores/[Ana]#estado`, a stale form against an erased
  account.** The suspension form was opened for Ana, then her row was
  erased in the database (`status = 'deleted'`), then the form was
  submitted with a reason. The page came back with «Não foi possível
  alterar o estado da conta. Esta conta foi eliminada: não pode ser
  reactivada nem suspensa.» and «Conta eliminada. Não pode ser suspensa
  nem reactivada.». The row stayed `deleted`, `deleted_at` stayed set,
  and no `account_*` row was queued. `scrollWidth` 390.
- **`/admin/utilizadores/[João]#estado`, reason «😀😀».** That is two
  characters and four UTF-16 units, so the browser's `minlength=3` lets
  it through. The server answered with the reason refusal («Escreva o
  motivo da suspensão (entre 3 e 1000 caracteres)…»), not a 500 error,
  and the form opened again. `scrollWidth` 390.

No route gained client JavaScript: every changed screen is a server
component with plain forms.
