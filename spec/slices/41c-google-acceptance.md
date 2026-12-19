# Slice 41c — every account accepts the terms and states it is 18 or over, Google sign-up included

**Status:** in review.
**Migration:** `supabase/migrations/0065_signup_acceptance.sql` (0064 is reserved for another slice).
**Owner decision (17 December 2026):** a Google sign-up gets a one-time,
unskippable acceptance screen after its first sign-in, recorded exactly as
the email sign-up records it.

**Changes for people:** an account that has not yet accepted the Termos de
Utilização and the Política de Privacidade, or has not stated it is 18 or
over, sees one page, «Antes de continuar», before anything else works. It
asks only for what is missing, once. It links to the documents in force,
names the account it is signed in as, and offers «Não aceito, sair desta
conta». Afterwards the person lands on the page they were going to,
the supplier with the day they picked included. Nobody else sees a change.

## The problem

- **A Google sign-up accepted nothing.** Only the email form
  (`app/criar-conta`, `doSignUp`) recorded acceptance (`0042`,
  `lib/legal.ts recordSignupAcceptance`): the terms and privacy versions in
  force, `context = 'signup'`. An account created through
  `app/auth/google/*` had no row in `legal_acceptances` at all, and could
  request bookings, ask for quotes, review, report and register a business.
- **Nobody's 18+ statement was recorded.** The email form's checkbox says
  «Tenho 18 anos ou mais. Li e aceito os Termos de Utilização e a Política
  de Privacidade.», but only the two documents were stored. There was no
  table or column for the statement.
- **The app could not be the only guard.** A signed-in user can reach
  PostgREST with the public anon key and their own token, so a screen that
  only redirects could be skipped with curl.

## Decisions

1. **What every account must have** (`signup_requirements_missing(profile)`,
   returning a subset of `{terms, privacy, age}` in that order):
   - a `legal_acceptances` row for **any** version of `terms` and of
     `privacy`. A kind with no version in force is not required. Any
     version counts: the screen is one-time, and a new version of the terms
     does not by itself ask everyone again. Booking requests already record
     the terms version in force each time (0042), so a new version is still
     accepted where it matters.
   - a row in the new table **`age_confirmations`** (`profile_id` primary
     key, `confirmed_at`). One row per account, written only by the server.
2. **Administrators are exempt**, in the app and in the database. They are
   NGUEZA's staff accounts (`scripts/bootstrap-admin.sh`,
   `/admin/utilizadores`); the console must not stop behind a marketplace
   screen during an incident. A demoted administrator is an ordinary
   account again and sees the screen.
3. **No backfill.** Every existing account without the records sees the
   screen once, on its next visit. For an account created by email that
   means only «Tenho 18 anos ou mais.»: its terms and privacy rows are
   kept and not asked again. A statement cannot be invented from the date
   a checkbox text changed.
4. **The screen's one write is `accept_signup_terms(documents, adult)`**
   (SECURITY DEFINER, `authenticated` only). For the caller only, in one
   transaction, under a row lock on the profile (a double press records
   once): each missing kind is recorded at the version in force, and only
   if that version is one the screen linked to (otherwise
   `signup_acceptance_stale`, and the screen is shown again with the new
   version, «Um destes documentos foi actualizado entretanto…»); the 18+
   statement is required while missing (`signup_acceptance_age`). It
   refuses a visitor and an inactive account. It records the documents
   exactly as the email form does: `legal_acceptances`,
   `context = 'signup'`.
5. **The email sign-up records the 18+ statement too**
   (`recordSignupAcceptance` inserts into `age_confirmations`), so a new
   email account never sees the screen.
6. **Enforced in the app, server-side, not only by a redirect.**
   - `currentProfile()` (`lib/auth.ts`) returns null for an account that
     must still accept. Every page, server action and route handler that
     acts for a person asks for the profile (`currentProfile` or
     `requireProfile`; checked: every `'use server'` file but
     `app/auth-actions.ts`, whose sign-in, sign-up, sign-out and password
     actions do not write on anyone's behalf, and every `app/api` route),
     so all of them treat such an account as signed out, whatever page a
     POST claims to come from. `requireProfile()` also redirects a server
     action to the screen, so the person sees why.
   - `pendingAcceptance()` is the only way to see such an account, for the
     screen and the header.
   - The root layout sends a pending account to the screen from every page
     except the screen, the legal documents (they must be readable before
     accepting them), `/ajuda`, and the sign-in and sign-out steps
     (`isAcceptanceExempt`, `lib/signup-acceptance.ts`). On those pages the
     header offers «Concluir registo».
   - Sign-in goes straight to the screen with the whole destination,
     fragment included: `doSignIn`, `/api/auth/callback` (the Google
     callback reads the screen's path from a 200 answer; 204 still means
     straight on), `/entrar` and `/criar-conta` when already signed in.
7. **The database refuses the key writes too** (`require_signup_acceptance()`,
   a BEFORE INSERT trigger on `bookings`, `quote_requests`, `quote_offers`,
   `reviews`, `reports` and `providers`; `signup_acceptance_required`,
   23514). Why the database and not only the app: each of these is
   reachable through PostgREST with the anon key and the user's own token,
   and each one commits the account towards someone else (a supplier's
   calendar, a quote a supplier will spend time on, a public review, an
   administrator's queue, a public listing). Without it the screen could be
   skipped with curl. Why only these, and only INSERT:
   - a state change to something that exists stays possible, so nothing
     in flight is stranded (a supplier who has not yet stated their age can
     still answer a request made before 0065; the app sends them to the
     screen first anyway);
   - writes that only concern the account itself (its projects, its
     profile, its sessions) or follow from a guarded row are left to the
     app: photos and documents of a business (`media`,
     `provider_documents`, `resources`, which need a `providers` row), and
     `payments`, `payment_documents` and `refund_attestations`, which need
     an existing booking. Through PostgREST a pending account can still
     submit these for a booking it already has, and cancel; the app refuses
     them (`currentProfile()` is null), and the booking they follow from
     was itself guarded (or predates 0065);
   - the account acting is `auth.uid()`, also inside a SECURITY DEFINER
     function such as `file_report()`. Visitors, the server
     (`service_role`), migrations and administrators pass.
8. **What a signed-in user can learn.** `signup_requirements_missing()` is
   SECURITY INVOKER: as a user it sees only that user's rows, so asked
   about someone else it answers «everything», never a fact about them.
   Visitors cannot call it. `age_confirmations` is readable by the account
   itself and administrators only; no session role inserts, updates or
   deletes a row (`tests/sql/20_table_grants.sql` lists it as server-only).
9. **Return path.** `acceptanceNext()` keeps the page, its query and its
   fragment (`/fornecedor/<slug>?mes=…&data=…&espaco=…#reservar`: the
   supplier page's sign-in links now carry the picked day and space),
   never another site, never the screen itself or an `/api/` route; a
   sign-in page (`/entrar?next=…`) is skipped for the page it was taking
   them to.
10. **Cases the owner named:**
    - *Existing Google accounts:* nothing recorded, so the screen on the next
      visit (any page; decision 6).
    - *Signed up by email, then linked Google:* Supabase links the identity
      to the same user, so the same profile and the same records: no screen
      (an email account from before 0065 is asked only for the 18+
      statement, once, whichever way it signs in).
    - *Administrator:* exempt (decision 2).
    - *Acceptance recorded, 18+ missing:* asked only «Tenho 18 anos ou
      mais.»; nothing recorded again.
    - *Sign-out from the screen:* «Não aceito, sair desta conta» posts to
      `/sair`.

## Accepted trade-offs

- **A page reached by client-side navigation** does not re-run the root
  layout's redirect. It does not need to: that page's own
  `currentProfile()` is null, so it sends the person to `/entrar`, which
  sends a pending account to the screen.
- **The fragment** of a URL never reaches the server, so the layout's
  redirect cannot keep it. Sign-in paths carry the whole destination, and
  the supplier page's own links put the picked day in the query.
- **A user may insert their own terms or privacy acceptance through the
  API** (`legal_acceptances_own_insert`, 0042, versions in force only).
  That is still the person accepting; the 18+ statement has no such policy
  and goes only through `accept_signup_terms()`.

## Rollout

**Deploy first, then apply 0065.** The other order is not safe.

- Once 0065 is applied, the database refuses bookings, quote requests and
  offers, reviews, reports and business registration from every account
  without the 18+ statement, which is every non-admin account until it
  passes the screen. The build deployed today has no screen, so its people
  would meet an error page. `tests/migration-0065.sh` shows it.
- The slice-41c build works on a database without 0065:
  `acceptanceSchemaReady()` (`lib/legal.ts`) finds no
  `signup_requirements_missing()`, so nobody is asked and the email sign-up
  records no 18+ statement, exactly as today. From the first request after
  0065 is applied, each account is sent to the screen.
- **Known cost of this order: keep the window short.** An email sign-up
  made between the deploy and 0065 ticks «Tenho 18 anos ou mais.», but
  there is no table to record it in yet. Once 0065 is applied it is asked
  that one checkbox again, once, like every email account from before
  (decision 3: nothing is backfilled). Also, until 0065 is applied each
  signed-in request makes one extra catalogue query
  (`acceptanceSchemaReady()` caches only a yes; see "Not fixed").
- **Reverting the deploy after 0065 is applied is not safe on its own.** The
  build that comes back has no screen, and the database would refuse the
  bookings, quotes, reviews, reports and business registrations of every
  non-admin account that has not yet passed the screen. If the deploy must
  be reverted, **first** apply a new migration that drops the six
  `*_require_signup_acceptance` triggers, then revert.
  `tests/migration-0065.sh` checks that dropping exactly those six is enough
  for the build deployed today to book again.

1. Merge and let the deploy finish.
2. `./scripts/live-migration-status.sh` shows `0065  EM FALTA` and counts,
   read-only, how many active non-admin accounts will see the screen and
   how many of them have no terms accepted (created with Google).
3. `./scripts/apply-migrations-from.sh 0065 0065`, then the status shows
   `0065  aplicada` (the table, both functions, all six triggers).

Nothing in an existing row changes. To reverse: drop the six triggers in a
new migration (the screen keeps working and keeps recording); do not drop
`age_confirmations`, which holds what people stated.

## Not fixed (deliberately)

- **`acceptanceSchemaReady()` does not cache a «no».** Before 0065 each
  signed-in request runs one `to_regprocedure`/`to_regclass` query on a
  connection it already holds. Caching «no» for, say, 60 seconds would
  save that, but would leave, for up to a minute per server process after
  0065 is applied, pending accounts that are not sent to the screen while
  the database already refuses their bookings, and email sign-ups that are
  not recorded as 18+: exactly what the rollout order exists to avoid. The
  window between deploy and apply is meant to be short; the query is cheap.

## What the owner/lawyer must add (not written here)

No legal text was written or changed. The screen reuses the email form's own
words and the published documents' titles and links (`LEGAL_DOC`). The
owner, with counsel, should consider:

- **Política de Privacidade:** that NGUEZA records, for every account, the
  versions of the Termos and the Política it accepted and when, and that the
  person stated they are 18 or over and when (`age_confirmations`), whichever
  way the account was created (email or Google).
- **Termos de Utilização:** that the 18+ requirement and acceptance apply to
  accounts created with Google too, at the first sign-in.

## Acceptance

- [x] `age_confirmations`: RLS on; the account reads its own row, an
      administrator all; visitors nothing; no session role inserts,
      updates or deletes (`22_signup_acceptance.sql`, `20_table_grants.sql`,
      integration).
- [x] `signup_requirements_missing()`: everything for a Google account,
      only `age` for an email account from before 0065, nothing after the
      email sign-up; «everything» when a user asks about someone else; not
      callable by visitors.
- [x] `accept_signup_terms()`: records terms and privacy at the versions
      shown (`context = 'signup'`) and the 18+ statement; refuses a stale
      version and a missing statement, recording nothing; records once when
      pressed twice (concurrently, integration); refuses visitors and a
      suspended account; asks an older account only for the statement.
- [x] The database refuses, before acceptance, a booking, a quote request,
      a quote offer, a review, a report through `file_report()` and a
      business registration, through the app's own `lib/` functions and
      straight through SQL as the user; lets them through afterwards; lets
      an administrator and the server through.
- [x] The email sign-up records the 18+ statement (integration).
- [x] Pure rules (unit): who sees the screen (admin never), which pages a
      pending account may open, the return path (query and fragment kept,
      no other site, no loop, no API route, sign-in pages skipped), what
      the checkbox says for what is missing.
- [x] `tests/migration-0065.sh`: on a database built as live is, with an
      email account, a Google account, a supplier with a request waiting
      and an administrator, 0065 changes no row and invents no record; the
      build deployed today would be refused (hence deploy first); the
      supplier still answers; the administrator is not stopped; after the
      screen both accounts book; dropping exactly the six
      `*_require_signup_acceptance` triggers (the reverse step, needed
      before any revert of the deploy) lets the build deployed today book
      again.
- [x] `scripts/live-migration-status.sh` knows 0065 and counts who will
      see the screen.
- [x] Integration fixtures record sign-up acceptance for the accounts they
      create (`tests/integration/signup-fixtures.ts`), and the booking
      tests' TRUNCATE ... CASCADE no longer empties `legal_acceptances`.
- [x] Every gate: typecheck, lint, unit, integration, db:test.

## Hand check at 390px

Against a local database (reference + demo seed, 0065 applied), a mock
JWKS and `next dev`, no live service. Accounts: one created with Google
(nothing recorded), one email account from before 0065 (terms and privacy,
no 18+), the demo client João (everything), the demo administrator with
nothing recorded.

- **Google account**, opening `/fornecedor/salao-horizonte-talatona?mes=2027-03&data=2027-03-15`:
  sent to «Antes de continuar» with that page as `next`. One checkbox:
  «Tenho 18 anos ou mais. Li e aceito os Termos de Utilização e a Política
  de Privacidade.», both links to the documents; «Entrou como
  ana.google@gmail.com.»; «Não aceito, sair desta conta»; «Precisa de
  ajuda?». No header button on the screen itself. The browser will not
  submit without the box. Ticked and «Aceitar e continuar»: back on the
  supplier page, booking form shown with the date 2027-03-15 already in it;
  the database then lacks nothing for the account.
- `/`, `/conta`, `/reservas`, `/painel`, `/entrar?next=/reservas`,
  `/criar-conta`: each redirects to the screen with its destination;
  `/termos`, `/privacidade`, `/ajuda` open, with «Concluir registo» in the
  header, which leads back to the screen.
- **Email account from before 0065**, opening `/reservas`: the screen says
  «Falta só uma confirmação…» and asks only «Tenho 18 anos ou mais.».
  With `erro=alterado`, the notice shows above the box. Accepted: lands on
  `/reservas`, the dashboard shell signed in (the header was re-rendered:
  no stale «Concluir registo»).
- **Sign-out:** the Google account, reset to nothing recorded, pressed
  «Não aceito, sair desta conta»: back on `/`, session cookie gone.
- **Administrator** with nothing recorded: `/` and `/admin` open; the
  screen redirects to `/conta`. **João**: nothing changes; the screen
  redirects to `/conta`.
- The screen is server-rendered, with no client component: it adds no
  JavaScript to the route. The Google callback's change is a few lines in
  an existing client component.

Not checked by hand: the real Google redirect (no live Supabase here); the
callback route's 200/204 answer is covered by reading the code and the
integration test of `needsSignupAcceptance`.
