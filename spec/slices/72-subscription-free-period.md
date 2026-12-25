# Slice 72 — parceiro subscriptions, the launch free period, no charging

**Status:** in review.
**Migration:** `supabase/migrations/0070_subscription_free_period.sql` (after
0067, slice 35b, which creates `platform_settings`; #85 is merged and this
branch carries main up to 0067).
**Owner decisions:** 17 December 2026. NGUEZA never takes a commission on a
booking; it earns from parceiro subscriptions. At launch every parceiro lists
free for three months counted from launch day; a parceiro that registers after
launch day gets three months from its own registration. Launch day is an
administrator's setting, unset until the owner sets it. No charging code.
**24 December 2026:** «their own sign-up» is the parceiro's account, not each
business: every business one account owns shares one free period (decision 12).

**Changes for people:** a parceiro reads one calm line under the business name
on its dashboard (`/painel/<id>`): «Período gratuito começa no lançamento»
while launch day is unset, then «Gratuito até 15 de março de 2027». Clients and
visitors see nothing new. Administrators get **Subscrições** in the admin
sidebar: launch day, the plans, and every business's state.

## The problem

- The owner decided how NGUEZA earns (subscriptions, three free months from
  launch), but nothing in the system recorded a plan, a launch day or a free
  period. The home page promises «Sem comissão» and «0% Comissão», which stays
  true; nothing said what a parceiro will pay, or from when.
- One parceiro account can own several businesses. The free period is the
  account's, so a second business must not bring three fresh months.
- The free period depends on a date nobody knows yet (launch day). It has to
  be computable before that date exists, and must not silently change when the
  date is set or moved.
- Launch day moves every parceiro's free period at once. A slip of a date
  field must not do that unnoticed.

## Decisions

1. **Plans are rows, not code.** `subscription_plans` (name, `price_minor`
   bigint cêntimos, `period_months` in 1/3/6/12, `is_active`). Administrators
   add, rename, reprice and retire them at runtime. Names are unique whatever
   the case and surrounding spaces. No plan is ever deleted (a business may be
   on it): retiring takes it out of the choices, and a business already on it
   stays on it. The period is a closed set of months because it is a billing
   mechanic, not a catalogue.
2. **Nothing charges.** No payment adapter, invoice, reminder or email. A plan
   has a price so the owner can prepare the offer; this slice never reads that
   price to collect anything (CLAUDE.md, "never automate": anything that moves
   money).
3. **A business's subscription** is `provider_subscriptions` (one row per
   business, created when an administrator first puts it on a plan; none means
   "no plan"). `active_until` is the end of a paid period. **No session role
   can write it**: the column grant is withheld. A later billing slice, with a
   human in the loop, decides how it is set.
4. **Launch day** is `platform_settings.launch_on`, a day in Luanda, bounded
   2026–2040 to catch a typed year (wide enough that tests can use 2037
   fixtures, as the shared fixtures do). Rules, held by a trigger:
   - the first setting needs nothing more (the screen asks for a confirming
     tick);
   - once set it is **never cleared**;
   - **moving it needs a written reason in the same update**, different from
     the last one (10–500 characters), so a move is never a slip;
   - a reason sent without a move changes nothing.
   Every setting and every move is in `audit_log` (`target_type = 'setting'`)
   under the administrator's name, with the reason. The screen also refuses to
   overwrite a date someone else changed meanwhile (compare-and-set on the date
   the administrator saw).
5. **The free period is computed in the database**, never stored:
   `subscription_free_period(joined_at, launch_on)` returns the last free
   day (`free_last_day`, what people read) and the instant it ends
   (`free_until`, midnight in Luanda after it). Three months from the later of
   launch day and the day the owner's account joined (decision 12), both as
   Luanda days; 30 November + 3 months is 28 February (Postgres clamps to the
   month's end). Both null while launch day is unset: the period has not
   started, so it cannot end.
6. **The status is computed too:** `subscription_status(free_until,
   active_until, at)` is `free_period` while the free period runs or has not
   started, `active` while a paid period runs, `lapsed` otherwise. **`lapsed`
   is a word only.** Nothing reads it to hide a listing, refuse a booking or
   send an email; what an unpaid listing loses is a later decision, with a
   human in the loop. A test asserts a lapsed business stays visible.
7. **The parceiro reads it through `subscription_state(provider_id)`**, a
   `SECURITY DEFINER` function that returns one row for the business's owner or
   an administrator and nothing for anyone else: `status`, `launch_on`,
   `parceiro_since` (the Luanda day the account registered its first
   business), `free_until`, `free_last_day`, `plan_name`, `active_until`. It
   is a definer function because launch day sits in `platform_settings`,
   which RLS hides from a parceiro; computed as the parceiro, every period
   would read "not started" (CLAUDE.md, "an empty result is not the same as
   no constraint"). It also reads `providers.owner_id`, which no session role
   can since 0058. The admin list reads `subscription_page()`, another
   definer function that answers administrators only and computes each
   business's state with the same three functions (`parceiro_joined_at`,
   `subscription_free_period`, `subscription_status`), so the rule lives in
   one place; `tests/sql/26` checks that it gives every business exactly
   what `subscription_state()` does, per status and per page.
8. **The retired-plan check reads plans as the definer, and steps aside for
   anyone RLS refuses.** BEFORE ROW triggers run before RLS's `WITH CHECK`,
   so for a signed-in user who is not an administrator the trigger returns
   the row untouched and RLS refuses it. A parceiro trying to write a
   subscription, with any plan id, sees only the RLS refusal: never the
   misleading "plan retired", and never a hint of which uuids are active
   plans.
9. **Copy.** «Sem comissão» and «0% Comissão» stay on the home page. Nothing a
   person reads promises «grátis para sempre» (a unit test scans `app/` and
   `lib/`). The parceiro's line names no price and says nothing about charging.
   The admin screens say plainly that nothing is charged.
   (Slice 43b, merged after this one, words the promise precisely: «Sem
   comissão nas reservas» in the trust strip and «Sem comissão sobre as
   reservas» in the parceiro call, with no «0%», which reads as «free». The
   unit test pins that wording.)
10. **Pages are plain server actions** (no client JavaScript added) and the
    business list is keyset-paginated on (registration, id), never `OFFSET`,
    served by `providers_created_at_id_idx (created_at desc, id desc)`. The
    account's first registration is `min(created_at)` over
    `providers_owner_created_at_idx (owner_id, created_at)`: one index probe
    per business shown. **A status filter never computes every business's
    state** (sized for 100k+ businesses; review of 24 December 2026):
    - «Subscrição activa» and «Período gratuito terminado» are empty without
      reading a business while launch day's own free period runs (or launch
      day is unset): no period can have ended yet;
    - «Subscrição activa» starts from the paid periods that still run
      (`provider_subscriptions_active_until_idx`), never from every business;
    - «Período gratuito», once launch day's period has ended, reads only the
      businesses registered in the last four months: a business still free
      then is free because its account joined less than three months and a
      day ago, and no business registers before its account joined;
    - otherwise the list walks the keyset index newest first in chunks, each
      a `LIMIT` query, and stops when the page is full. (One filtered query
      left the planner to guess how rare a status is, and it sorted the
      whole table.) The states are computed only for the rows each chunk
      picked (a `MATERIALIZED` CTE), and the bounds are written as index
      conditions, not `OR`s, so a cached generic plan keeps them.
11. **Registration is not a session role's to set or move.** The free period
    counts from the earliest `providers.created_at` of an account's
    businesses, which session roles could write
    (table-wide INSERT/UPDATE grants, which a column REVOKE cannot narrow):
    a parceiro could have moved its own to 2099 and its free period with it.
    The `providers_guard_registered_at` trigger (INVOKER) makes an INSERT by
    `authenticated` or `anon` take `now()`, whatever was sent, and refuses an
    UPDATE that changes it (42501), for an administrator's session too. Server
    paths (service role, migrations, seeds) still can: a correction is a
    human decision with a written trail. Other edits of a business are
    untouched.
12. **The free period is counted per account** (owner decision, 24 December
    2026: «three months from their own sign-up» means the parceiro's account,
    not each business). Every business one account owns shares one free
    period, counted three months from the later of launch day and
    `parceiro_joined_at(owner_id)`: the registration of the account's first
    business, the moment it joined as a parceiro. Not the profile's creation:
    a client account may become a parceiro years later. Opening a second
    business later does not restart the period; its `free_until` equals the
    owner's. The subscription stays per business (plan, `active_until`).
    - **Every business the account owns counts**, whatever its state:
      unpublished, pending, rejected, suspended or hidden by moderation. Those
      rows survive, so their date keeps counting. A parceiro cannot delete a
      business (only an administrator can, `providers_admin_delete`), so
      deleting the first business and opening another to restart the months
      is not open to it. A business an administrator does delete stops
      counting; that is the administrator's decision.
    - **Every business has an account.** `owner_id` is not null and its
      profile is never deleted while it owns a business (`on delete
      restrict`); erasing an account keeps the row with status `deleted`, so
      an erased owner's businesses keep their period (asserted). The
      definer still falls back to the business's own registration if no
      owner row were found, so a period never silently becomes launch day's
      alone.
    - **Ownership as it stands.** No screen moves a business between
      accounts, but an administrator's session (or a server path) can write
      `owner_id`. A moved business takes its new account's period, and its
      registration joins that account's businesses (it can only bring that
      account's first day earlier). The account it left counts from what it
      still owns.
    - **Both acts that move an account's first day leave a written trail**
      (decision 11 asks one of a correction). Moving a business to another
      account is in `audit_log` (`target_type = 'provider'`, `owner_id`
      before and after, `providers_owner_audit`); deleting a business is
      too, with what the row held (owner, name, registration) and an empty
      `after`, the removal convention the admin screens already read
      (`providers_audit_delete`). Both under whoever did it; a server path
      has no actor. `providers_audit` (0018) watched neither.
    - **Not a session role's.** `parceiro_joined_at()` is executable by the
      service role only: called by a signed-in user, it would say which
      businesses share an owner, which 0058 closed.
13. **A build ahead of the migration degrades quietly.** If `subscription_state()`
    does not exist (42883), `subscriptionState()` returns null and the
    dashboard simply has no subscription line, instead of every `/painel`
    page failing. The rollout still applies 0070 first.

## Accepted trade-offs

- `lapsed` is computed for businesses whose free period has ended even though
  nothing could have been paid (no billing yet). It is labelled «Período
  gratuito terminado», not «em atraso», and has no effect.
- A move of launch day changes every free period registered before it, by
  design; the screen says so before the move, and the audit trail keeps every
  value.
- The period is per account, so someone who registers a second account (a
  different email) to open a business gets that account's own three months.
  Nothing links two accounts of one person; telling them apart is a judgement
  for the team, not the database.
- An administrator moving a business between accounts, or deleting an
  account's first business, changes that account's first day (decision 12).
  Both are an administrator's act with no screen today, and both are in the
  audit trail; neither is refused. The billing slice may want to pin the
  joining day once money depends on it.
- The admin list's filters are bounded, not free (decision 10). Measured on
  20 006 businesses of 2 006 accounts (local, warm): «Subscrição activa»
  with no paid period and «Período gratuito terminado» before any period
  ends, under 15 ms each (4.3 s when each row called `subscription_state()`);
  the unfiltered first page, about 6 ms; «Período gratuito terminado» once
  most periods have ended, about 13 ms. Two cases still
  read more than they show: «Período gratuito» reads the last four months'
  registrations, and «Período gratuito terminado», while most businesses are
  still free, reads the recent registrations before the first lapsed one
  (also at most four months of them). «Subscrição activa» reads every
  running paid period once there are many; the billing slice owns that.

## Review record

**24 December 2026, review of the per-account change** (six findings, all
minor):

1. *The filtered admin list computed every business's state* (4.3–4.5 s for
   «Activo» or «lapsed» on 20 000 businesses). **Fixed:**
   `subscription_page()` (decision 10); under 15 ms for both. `tests/sql/26`
   counts the rows read from `providers` (`pg_stat_xact_user_tables`): the
   per-row `subscription_state()` query read 5 030 for «Activo» and for
   «Período gratuito» on its fixture; the function reads 3 and 12.
2. *Owner moves and deletions changed an account's period with no trail.*
   **Fixed:** both are audited (decision 12); `tests/sql/26` reproduces both
   as an administrator's session and fails without the two triggers.
   Neither is refused: there is no screen for either, and a correction
   should stay possible; the trail is what decision 11 asked for.
3. *A later business's row read like wrong arithmetic.* **Fixed:** the row
   says «conta de parceiro desde …» when the account joined on another day
   than the business registered (`accountSinceNote`, unit-tested; the list
   now carries `parceiroSince`).
4. *No test told the per-account list from a per-business one.* **Fixed:**
   integration tests with launch day before both registrations (four months
   apart) and a lapsed account with one paid business, through
   `subscriptionPage()`, filtered and not; with the function changed back to
   count from each business's own registration, both fail. `tests/sql/26`
   also compares the list with `subscription_state()` for every status.
5. *The status line could call an earlier draft of 0070 applied.*
   **Fixed:** it also checks the per-account parts, and
   `tests/migration-0070.sh` runs the script before 0070 (EM FALTA), after
   it (aplicada) and with `parceiro_joined_at` renamed away (EM FALTA).
6. *The changed screens were not checked at 390px.* **Done:** see the hand
   check of 24 December above.

## Open follow-up: `parceiro_joined_at()`'s plan

Found 25 December 2026, when `tests/sql/26` read 2 001 businesses for the
«Subscrição activa» filter on one CI run and not on the next. Not fixed:
it needs a migration, and the test was made deterministic instead
(`chore/deterministic-db-tests-and-dates`).

- **The risk.** `parceiro_joined_at()` is `select min(created_at) from
  providers where owner_id = $1`. 0070's comment says this is one probe of
  `providers_owner_created_at_idx`; that is only the planner's choice under
  some statistics. When it expects about one business per owner (for
  example a catalogue of many single-business accounts, which is what
  production will look like), it aggregates every business of the account
  through `providers_owner_idx` instead. An account with many businesses
  then costs as many rows as it has businesses, per call. With 50 000
  single-business accounts added to `tests/sql/26`'s fixture before its
  `analyze`, the «activa» check read 2 001 again (2 × 1 000 + 1) on the
  review's run; two reruns here passed, the function's statement taking
  the one-probe `Index Only Scan` at an estimated cost of 8.43. Under such
  statistics the two plans cost about the same, so which one runs turns
  on `ANALYZE`'s sample: a plan that flips between production runs. (The
  function has `set search_path`, so it is never inlined into the caller;
  it is planned on its own, for a generic owner.)
- **The fix to make.** In a new migration, rewrite the function as
  `select created_at from providers where owner_id = $1 order by created_at
  limit 1`, which matches `providers_owner_created_at_idx` exactly and has
  no aggregate to plan around; and have `subscription_page()`'s «activa»
  branch compute the joining day once per paid period, not twice (the
  planner flattens the `j` lateral, so the call is repeated wherever
  `j.joined_at` is used: in the free period and in the displayed date;
  a materialized CTE keeps it to one).
- **The test to add with it.** In `tests/sql/26`, measure the «activa»
  filter after loading many single-business accounts and analysing, so the
  count fails if the function's plan regresses under production-shaped
  statistics. Today's count does not catch that (see the comment above its
  `analyze`).

## Owner decisions taken during review

- **"Three months from their own sign-up": the account or the business?**
  The owner answered on 24 December 2026: the account. Implemented as
  decision 12 (one free period per account, from its first business). No
  open question remains for this slice.

## Rollout

**Apply 0070 before the deploy, and only after every lower-numbered
migration in main is applied (0064, 0065, 0066, 0067, and 0068/0069 if
they exist by then).** `scripts/live-migration-status.sh` stops with exit 3
when a migration is applied after a missing one, so applying 0070 early would
block every later application until someone sorts it out.

- The build deployed today never touches the new tables or columns. Its
  settings path (slice 35b: an administrator changing `dispute_response_hours`)
  still works after 0070, is still audited, and leaves launch day untouched.
  `tests/migration-0070.sh` rehearses this on a database built as live is.
- The new build's parceiro dashboard calls `subscription_state()`. Without
  0070 the page still renders, just without the subscription line (decision
  13), but the admin Subscrições screens would fail. So: **every migration
  up to 0067 applied, then 0070, then deploy.**
- 0070 also adds the guard on `providers.created_at`. The deployed build never
  sends `created_at` when it creates or edits a business
  (`lib/onboarding.ts`, the dashboard edits), so it keeps working;
  `tests/migration-0070.sh` checks an ordinary edit after 0070.

1. `./scripts/live-migration-status.sh` shows `0070  EM FALTA`.
2. `./scripts/apply-migrations-from.sh 0070 0070`; the status then shows
   `0070  aplicada` (launch day column, both tables, `subscription_state`,
   the registration guard, and the per-account parts: `parceiro_joined_at`,
   its index, `subscription_page`, the owner-move and deletion audit
   triggers). A database holding an earlier draft of 0070 reads
   `EM FALTA`; if that ever happens, ask before re-applying (0070 is not
   written to run twice).
   0070 creates no plan, no subscription, no email, and hides nothing; every
   existing business reads `free_period` with no last day.
3. Deploy. Then, when the owner decides, an administrator sets launch day in
   **Admin → Subscrições**. That is the moment every parceiro's three months
   become a date.

To reverse: drop the two tables, the functions, the two triggers on
`platform_settings` and its two columns, the three triggers on `providers`
(registration guard, owner-move audit, deletion audit) and its two indexes
in a new migration. Nothing else depends on them.

## What the owner/lawyer must add (not written here)

Legal text is a person's job (CLAUDE.md, "never automate"). No legal draft or
legal page was touched. Before any plan is charged, the owner and a lawyer
should write **subscription terms** covering:

- the free period: one per parceiro account, three months from launch day,
  or from the registration of the account's first business when later; that
  a further business shares it and does not restart it; that it ends on a
  stated day, in Luanda time; and that moving launch day moves it;
- that NGUEZA takes no commission on bookings, and what the subscription buys;
- plans, prices (Kz, VAT included or not), periods, and how a price change is
  announced and when it applies to a parceiro already on a plan;
- how and when payment is due, what proof is accepted, and what happens when a
  free or paid period ends unpaid (this slice decides nothing: a lapsed
  business keeps every listing);
- cancellation, refunds of a paid period, and changing plan mid-period;
- invoices and receipts (AGT requirements in Angola);
- that the Termos for parceiros and the Privacidade name the subscription data
  kept (plan, dates) and for how long.

## Acceptance

- [x] `subscription_plans`: admin-managed rows; price `bigint` cêntimos
      (≥ 0); period 1/3/6/12 months; active flag; names unique whatever the
      case; never deleted; every change audited under the administrator.
- [x] `provider_subscriptions`: plan per business; `active_until` written by
      no session role; a retired plan cannot be chosen, a business already on
      it stays.
- [x] RLS on both tables and grants matching intent: visitors nothing;
      clients nothing visible; a parceiro reads its own subscription only;
      administrators read and write; nobody deletes
      (`tests/sql/26_subscriptions.sql`).
- [x] `free_until` computed in the database from launch day and the owner
      account's first registration (`parceiro_joined_at`), in Luanda days,
      month ends clamped; null while launch day is unset.
- [x] One free period per account: a second business registered later
      shares its owner's `free_until`; two owners are independent; an
      account whose first business is before launch day counts from launch
      day, after it from that registration; an account with one business
      counts from it; a suspended, unpublished first business still counts;
      moving launch day moves every account's period; a business moved to
      another account takes its period; an erased owner's businesses keep
      theirs; the plan stays per business (`tests/sql/26`, integration,
      `tests/migration-0070.sh` on two businesses from before 0070).
- [x] `parceiro_joined_at()` is not callable by visitors or signed-in users;
      the lookup is one probe of `providers_owner_created_at_idx`.
- [x] Moving a business to another account and deleting one are in the
      audit trail, under the administrator (`tests/sql/26`).
- [x] The team's list (`subscription_page()`) gives each business what
      `subscription_state()` gives it, per status and keyset page, for
      administrators only; a status filter does not read every business
      (counted in `pg_stat_xact_user_tables`, `tests/sql/26`); a later
      business is listed with its account's period and first day
      (integration, unit).
- [x] Status `free_period` / `active` / `lapsed`, computed; `lapsed` hides no
      listing (asserted as a visitor).
- [x] A parceiro cannot move its business's registration (where its free
      months count from), on UPDATE or on INSERT of a new business, nor can an
      administrator's session (`tests/sql/26`, integration,
      `tests/migration-0070.sh`).
- [x] A parceiro writing a subscription with any plan id gets the RLS
      refusal, never "plan retired" (`tests/sql/26`).
- [x] The dashboard renders without the line when `subscription_state()` is
      missing (integration test; checked by hand).
- [x] Keyset index on `providers (created_at desc, id desc)`.
- [x] Launch day: unset until set; set once freely; moved only with a new
      written reason; never cleared; out-of-range refused; every setting and
      move audited with the reason; stale screens refused.
- [x] Admin screens: launch day (set / move with reason), plans (create,
      edit, retire, reactivate), every business's state (keyset pages,
      filter by status; a later business's row says «conta de parceiro desde
      …»), one business (put on a plan, history, «Conta de parceiro desde
      …»). The copy says the free period is the account's.
- [x] Parceiro dashboard line: «Período gratuito começa no lançamento» /
      «Gratuito até 15 de março de 2027».
- [x] «Sem comissão» copy stays; nothing promises «grátis para sempre»
      (unit test).
- [x] No payment collection, invoice, adapter or email.
- [x] Integration tests as each person (`tests/integration/subscriptions.test.ts`),
      unit tests for the words and parsing (`tests/unit/subscription-labels.test.ts`),
      migration rehearsal (`tests/migration-0070.sh`), read-only status line
      (which also names an earlier draft of 0070 EM FALTA, rehearsed).
- [x] `npm run gates` green locally.

## Hand check at 390px

**Re-check, 24 December 2026, after the per-account change and its review
fixes**, on a fresh seeded local database (migrations, reference and demo
data) with a second business for Salão Horizonte's owner registered
1 February 2027, launch day 15 December 2026. Same recipe (mock JWKS on a
local port, locally minted tokens for the demo administrator and the owner,
local session rows, every Supabase, mail and image key blank), 390×844:

- **Admin → Subscrições, launch-day card:** the per-account paragraph wraps
  cleanly; «Mudar o dia de lançamento» opens the move form with its note
  («… de todas as contas cujo primeiro negócio foi registado antes dele»),
  date field, reason and button within the width.
- **Business list:** the note now says the period is counted from the
  account's first business. The second business reads «Registado a
  01/02/2027 · conta de parceiro desde 24 de dezembro de 2026 · gratuito até
  24 de março de 2027 · sem plano», on three lines, status pill below; the
  other businesses (each its account's first) carry no «conta desde» part.
  The four filter pills wrap to three rows. «Subscrição activa» and
  «Período gratuito terminado» answer «Nenhum negócio neste estado.» at once;
  with launch day moved to 1 January 2026 and one business backdated to
  1 March 2026, «Período gratuito terminado» lists just that one («gratuito
  até 1 de junho de 2026»).
- **One business** (the second): «Conta de parceiro desde 24 de dezembro de
  2026 (registo do primeiro negócio). O período gratuito é o da conta: igual
  para todos os negócios do mesmo dono.» wraps to four lines under the
  «Período gratuito» pill without crowding it; «O parceiro lê no painel:
  «Gratuito até 24 de março de 2027»».
- **Parceiro dashboard** (`/painel/<second business>`, as its owner):
  «Gratuito até 24 de março de 2027», the account's day, under the venue
  line.
- `scrollWidth` 390 on every page. Dev server, mock, tokens and the database
  were removed afterwards.

**Re-check, 23 December 2026**, after the review fixes and the merge of main
(0064, 0066, 0067), same recipe on a fresh seeded local database, 390×844:

- **Admin → Subscrições:** launch day unset card as before; the date field's
  `max` is now 31/12/2040. Set 15 January 2037 with the tick (refused before
  the range was widened): «15 de janeiro de 2037». The business list reads
  «Registado a 23/12/2026 · gratuito até 15 de abril de 2037 · sem plano» for
  every demo business.
- **Parceiro dashboard** (`/painel/<Horizonte>`, merged with 58c's page):
  «Gratuito até 15 de abril de 2037» under the venue line, before the
  «Verificado» and «Visível no site» pills, quiet grey.
- **Without `subscription_state()`** (renamed for the check, then restored):
  the same dashboard answered 200 with no subscription line.
- `scrollWidth` 390 on both pages. Dev server, mock JWKS, session rows and
  tokens were removed afterwards.

**First check, 22 December 2026:**

22 December 2026, against a seeded local database (migrations, reference and
demo data), following the local verification recipe: a mock JWKS on a local
port, tokens minted for the demo administrator and the owner of Salão
Horizonte with local session rows, every Supabase, mail and image key blank.
The viewport was emulated at 390×844 in the app's browser pane; dev server,
mock, session rows and tokens were removed afterwards. There is no end-to-end
suite.

- **Admin → Subscrições, launch day unset:** the card says it is not set and
  what each parceiro reads meanwhile; the date field, the confirming tick and
  «Definir dia de lançamento» fit the width. Set 15 January 2027 with the tick:
  «Dia de lançamento guardado.», the date shown as «15 de janeiro de 2027».
- **Moving it:** «Mudar o dia de lançamento» opens a form that warns the move
  changes every free period and is recorded with the name and reason. Moved to
  1 February 2027 with a reason: the card shows the new date and the last
  reason. Every business in the list then read «gratuito até 1 de maio de
  2027» (they registered before launch).
- **Plans:** «Ainda não há planos.», then «Essencial», 15.000 Kz per month
  created; the row shows «Activo», «15 000,00 Kz por mês · 0 parceiros» and
  «Retirar». The note says nothing is charged and there is no commission.
- **One business:** Salão Horizonte, «Período gratuito», «O parceiro lê no
  painel: «Gratuito até 1 de maio de 2027»», the plan select; saving Essencial
  shows «Plano guardado.» and one history line (administrator, «sem plano →
  Essencial»), with no spurious paid-period line on creation.
- **Parceiro dashboard** (`/painel/<Horizonte>`): under the name and the venue
  line, «Gratuito até 1 de maio de 2027» in the same quiet grey, before the
  status pills; with launch day unset again, «Período gratuito começa no
  lançamento». No alert, no colour, no price.
- **Home:** «0% Comissão» still there.
- No page scrolled sideways (`scrollWidth` 390 on each). Blue and white only;
  the green of «guardado» and «Activo» is the existing semantic success tone.
- Noted, not changed: in a plan's edit row at 390px the «Período» label sits a
  few pixels lower than «Preço (Kz)» because the select is taller than the
  input; readable, aligned at the bottom with the button.
