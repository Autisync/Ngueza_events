# Slice 43c — the UX launch must-fixes

**Status:** in review.
**Migration:** `supabase/migrations/0071_project_due_date_floor.sql` (reserved number 0071).
**Source:** `readiness.md` row E8; `ux-visitors.md` V1; `ux-signed-in.md` P1, C1 and S0.
**Owner decisions applied (17 Dec 2026):** all service verticals are marketed at launch, so
no copy touched here assumes events; the umbrella word is «parceiro».
**Owner decisions on this slice (24 Dec 2026):**
1. **The S0 browser smoke suite moves to its own slice**, slice 73
   (`spec/slices/73-browser-smoke-and-accessibility.md`), together with V0 (the Playwright
   runner, the CI job and seeded sign-in) and the axe accessibility checks. This slice does
   not wait for it.
2. **Projectos created before 0071 are re-dated from their creation day**, as built, not from
   today, so lines that are genuinely late keep reading «Atrasado».

No open questions remain for the owner on this slice.

## The problem

1. **No way to sign in on a phone.** `app/SiteHeader.tsx` hid «Entrar» below 860 px, and the
   `<details>` menu had no sign-in link either.
2. **What a visitor chose was lost or not said.** The profile's sign-in links already carried
   the day and space (slice 41c), but the sign-in page said «Aceda à sua conta para gerir
   reservas» whatever the visitor was doing, the email-confirmation page dropped `next`, a
   visitor asking for a quote was bounced to a bare sign-in form, and the home picker listed
   categories nobody can be found under, unlike `/procurar`.
3. **The search lied by omission.** A dated search emptied only because the one matching
   venue is booked that day said «Ainda não temos nada aqui».
4. **Requests could be missed.** The parceiro's booking page showed no response deadline at
   all, and Aceitar/Rejeitar sat below Pagamento. A request read «Pedido enviado» (the
   client's words) on parceiro pages, «Total acordado» showed before anything was agreed, and
   whole Kwanzas showed «,00». `/painel` made a single-business owner tap again.
5. **A new projecto started overdue.** 0056 dated a line `date - weeks_before * 7`, so a
   wedding created 39 days ahead showed 10 of 12 lines «Atrasado» on day 0.
6. **Signed-in trust bugs (S0).** A pending listing with no document read «Em análise»; the
   parceiro top bar offered the client search; primary buttons were filled with the green
   state colour; back links came in four spellings and sizes.

## Decisions

- **Header (V1).** «Entrar» at every width. The phone menu offers «Entrar» and «Criar conta»
  to signed-out visitors only (the header's own cached `currentUser()`, no second lookup).
  Each auth page hides its own link. Brand, links, CTA and menu are 44 px tall and stay on
  one line at 390 and 360 px (tighter brand and button below 380 px); below 350 px «Criar
  conta» leaves the bar for the menu rather than wrap. No client JS.
- **Context through sign-in (V1).** `lib/auth-context.ts` maps `next` (already through
  `safeNext`) to a heading: registration, quote request, a profile with the picked day
  («Entre para pedir a reserva de 16 dez 2037»), painel, bookings; anything else is the plain
  page. Email sign-up keeps `next` on `/criar-conta/confirmar`, whose «Já confirmei — entrar»
  link carries it. The profile names the picked day and space before and after sign-in.
- **Quote explainer (V1).** A signed-out visitor on `/pedir-orcamento` reads three steps and
  «Entrar para pedir orçamento», with category, zone, day and party size carried in `next` and
  prefilled in the form. The «14 dias» figure is `quote_request_days()` (0071), which the
  column default of `quote_requests.expires_at` now reads too: one source.
- **One picker (V1).** `searchPicker()` in `lib/categories.ts` is what both the home page and
  `/procurar` offer: categories with supply. The home rail still shows every open category, so
  every vertical stays marketed; a rail tile without supply lands on the truthful empty state.
- **Truthful empty search (V1).** When a dated search is empty, the same search without the
  date is run; whatever it finds is exactly what is taken that day (the date only ever
  excludes venues whose every matching space is booked). The page names up to three of them,
  offers the three nearest free days after the date as buttons, then «Alargar a toda a Luanda»
  and «Pedir orçamento». The sentence is «Sem disponibilidade nesse dia: Salão Horizonte.»,
  which needs no gender agreement with the names. The days come from `next_free_days()`
  (0071): `SECURITY DEFINER`, days only, never bookings, only active spaces of venues
  `provider_is_public()` allows (published, verified, owner active, and not hidden by
  moderation since 0066), at most 50 spaces, 120 days ahead, 7 days out, never
  before today in Luanda. With no match at all:
  «Ainda não temos parceiros aqui» with quote, wider zone and waitlist buttons.
- **Requests first (P1).** `PROVIDER_STATUS_LABEL` («Por responder», «Cancelada por si») on
  every parceiro page; `responseDeadline()` formats `expires_at` in Africa/Luanda with what is
  left (hours under 48 h, urgent under 24 h). The booking page puts the deadline under the
  status pill and «Responder ao pedido» (Aceitar/Rejeitar) right after the details, above the
  client and Pagamento. Before acceptance a price reads «Preço indicado no pedido» and no
  «Declarado»/«Por pagar» row shows. Amounts use `formatMinor(…, { compact: true })`.
  `/painel` redirects a single, non-suspended business to its page (`?todos=1` keeps the list,
  used by the business page's own «Os meus negócios»); several businesses show their pending
  count and nearest deadline (`pendingRequestsByProvider`). The business page opens with the
  requests to answer when any are pending; the reservas list puts them first, nearest deadline
  on top.
- **Due dates (C1).** `project_due_date(date, weeks, longest, today)`: the plain lead time
  when the longest lead fits; otherwise every lead is compressed in proportion into
  [tomorrow, date], keeping order. The longest lead falls due **tomorrow (day 1), not day 0**,
  so nothing is overdue on day 0 or day 1. While the date is ahead nothing ever falls due
  before tomorrow, including an optional idea whose lead is longer than every required line.
  `project_type_lines` dates new lines through it, and moving a projecto's date re-dates its
  open lines through the same function.
- **Dates set by hand (C1).** `project_items.due_date_by_hand` (0071) is set when the owner
  changes a line's date on its own form. Moving the projecto's date re-dates only the rule's
  lines; a hand-dated line, like a treated line or one the owner added, keeps its distance to
  the date (the pre-0071 behaviour). «Prioritário» means the rule brought the date forward,
  so a hand-dated line never reads it. The detail form's note says this.
- **Existing projectos (C1).** The migration marks as hand-dated every template line whose
  date is not the old rule's `target_date - weeks_before * 7` (a date change kept that
  equality, so only an edit, or an administrator changing a lead since, breaks it; both are
  left alone). Open lines still on the old rule are re-dated from each projecto's creation
  day, only ever later. Lines read «Prioritário» while ahead and «Atrasado» once past.
  «Bom trabalho» and the ring need at least one line; `/conta/projectos/novo` lists only
  templates with something to book.
- **S0.** A pending listing with no document reads «Faltam documentos» and is told to send
  them; «em análise» needs a submitted document. Document rows already show by state (an
  accepted kind shows «Aceite», never «Enviar»). The parceiro top bar shows the business name
  instead of the search. `.go` buttons are `--azul-600`, never `--bom`. One `BackLink`
  (44 px, the parent page's name) replaces the four back-link variants.

## Accepted trade-offs and what is not here

- **The Playwright smoke suite of S0 is not in this slice** (owner, 24 Dec 2026). It extends
  V0's visitor suite, which does not exist yet; the browser runner, CI job and seeded sign-in
  are V0's work. Both move to slice 73 (`spec/slices/73-browser-smoke-and-accessibility.md`).
  Until it lands, screens are checked by hand at 390 px (below).
- Free days are offered after the date asked for, not before: an event date rarely moves
  earlier, and «a seguir» needs no explanation.
- `takenThatDay` names venues from the first 12 undated hits only, enough for the sentence.
- **Existing projectos are re-dated from their creation day, as the plan says, not from
  today** (owner, 24 Dec 2026). A projecto created ten days before 0071 with a short window still shows the lines
  whose compressed date has passed as «Atrasado»: they were due, and re-dating from today
  would also hide lines that became late because nothing was done. New and re-dated
  projectos are fixed; old ones are repaired only as far as their creation day allows.
- **The taken-day integration test uses the demo seed's 15 Dec 2037 booking** rather than a
  booking inserted relative to today: bookings cannot be deleted and the integration files
  share one database, so a test-made booking on a seeded venue would leak into other files.
  `tests/sql/71_next_free_days.sql` covers the same rule with bookings relative to today, in
  a transaction rolled back.
- **«fornecedor» left in client copy** (`app/reservas/[id]/page.tsx`, `app/fornecedor/[slug]`,
  `app/not-found.tsx`, `app/ajuda`) is slice 43b's sweep (PR #87), which already rewrites those
  files; repeating it here would only make the two branches conflict.

## Rollout

- 0071 is append-only and safe on live data: new functions, a new column with a default
  (`project_items.due_date_by_hand`), a new column default with the same value, and open
  projecto lines on the old rule re-dated later only, hand-dated lines untouched (rehearsed
  by `tests/migration-0071.sh` on a database built to 0070). `scripts/live-migration-status.sh`
  reports 0071 applied when its three functions, the new column and the `expires_at` default
  that reads `quote_request_days()` all exist.
- **Order: apply 0071 before the deploy of this branch.** The new build reads
  `due_date_by_hand` and calls `project_due_date`, `next_free_days` and `quote_request_days`;
  without 0071 the projecto, search and quote pages fail. The old build ignores everything
  0071 adds (its date-shift query still works; the new default gives the same 14 days), so
  applying first is safe.
- No secrets, DNS or legal text. No client JS added.

## What the owner/lawyer must add

Nothing in the legal texts. The quote explainer says «Sem compromisso»; if the Termos ever
attach a commitment to receiving offers, that word must change with them.

## Acceptance

- [x] «Entrar» reachable at 390 px in one tap (header link, 44 px; also in the menu for
      signed-out visitors only). Header on one line at 390, 360 and 320 px.
- [x] From a profile with a day picked, signing in returns to that day with the space
      preselected, and the booking card names it («O seu pedido: 16 dez 2037»).
- [x] `/entrar?next=/registar-negocio` shows «Entre para registar o seu negócio».
- [x] Home and `/procurar` pickers list the same categories (`searchPicker`; checked in the
      browser: identical option lists).
- [x] Salões · Talatona on 15 Dec 2037 (the seeded confirmed booking) says Salão Horizonte is
      occupied and offers 16, 17, 18 Dec (`tests/integration/search.test.ts`).
- [x] `next_free_days` as anon: skips taken and blocked days, either space suffices, nothing
      for hidden listings, listings whose owner is suspended, or inactive spaces, never before
      today, at most 7, no booking row readable (`tests/sql/71_next_free_days.sql`); on the
      anon definer allowlist.
- [x] The quote window has one source, read by the default and the page (SQL + integration).
- [x] The parceiro booking page shows the `expires_at` deadline in Luanda above Pagamento with
      Aceitar and Rejeitar in the first 844 px at 390.
- [x] Before acceptance no parceiro page says «Total acordado».
- [x] `requested` reads «Por responder» for the parceiro and «Pedido enviado» for the client;
      no label says «fornecedor» (`tests/unit/booking-labels.test.ts`).
- [x] Amounts on the parceiro booking page have no «,00» for whole Kwanzas.
- [x] One business: `/painel` lands on it; a suspended one shows the overview.
- [x] Pending counts and nearest deadline per business, owner only
      (`tests/integration/booking.test.ts`).
- [x] A wedding created 39 days ahead has 0 «Atrasado» on day 0 and day 1, order of due dates
      follows `weeks_before`, a line left undone becomes «Atrasado»
      (`tests/sql/71_project_due_dates.sql`, `tests/unit/project-math.test.ts`, across month,
      year and leap-day boundaries); moving the date re-dates through the same function and
      existing projectos are re-dated later only (`tests/integration/projects.test.ts`,
      `tests/migration-0071.sh`). No line ever falls due before tomorrow while the date is
      ahead, for any lead and longest lead (SQL grid and unit grid).
- [x] A date set by hand keeps its distance when the projecto's date moves and never reads
      «Prioritário»; ticking a line without changing its date does not make it hand-dated
      (`tests/integration/projects.test.ts`); the migration marks hand-dated lines (pushed
      back or brought forward) and leaves them untouched (`tests/migration-0071.sh`).
- [x] No «Bom trabalho» or 0% ring for an empty projecto; `/conta/projectos/novo` lists only
      templates with supply.
- [x] A pending parceiro with 0 documents never sees «em análise»
      (`tests/unit/document-checklist.test.ts`).
- [x] The parceiro top bar has no search box; no green-filled primary button.
- **Moved to slice 73** (owner, 24 Dec 2026): the S0 smoke suite in CI (Playwright at
      390 × 844 with axe and the 44 px check, signed-in routes in the JS budget). It is built
      with V0 in `spec/slices/73-browser-smoke-and-accessibility.md`.

## Hand check at 390px

Local dev server on a seeded local database (`ngz_uxfix_it`), mock JWKS with locally minted
tokens (owner Horizonte, client João), 390 × 844, 23 Dec 2026:

- `/` signed out: «Entrar» and «Criar conta» side by side in the header, «Entrar» 44 px tall,
  «Entrar» in the menu. Home and `/procurar` category options identical (5 each).
- `/entrar?next=/registar-negocio`: «Entre para registar o seu negócio»; the header hides its
  own «Entrar».
- `/procurar?categoria=saloes-de-festas&zona=talatona&data=2037-12-15`: «Ocupado a 15 dez
  2037 — Salão Horizonte está ocupado nesse dia», buttons 16/17/18 dez 2037, «Alargar a toda a
  Luanda», «Pedir orçamento». First pass showed the day buttons' text dark on blue (the empty
  state's link colour won); fixed and committed.
- Profile with 16 Dec 2037 picked, signed out: «Escolheu 16 dez 2037»; the sign-in link opens
  «Entre para pedir a reserva de 16 dez 2037»; after signing in (token cookie) the page
  returns with the day and Salão Principal preselected and «O seu pedido: 16 dez 2037».
- `/painel` as the owner: redirected to Salão Horizonte, «Pedidos por responder 1» first, with
  «responda até 24 de dezembro de 2026 às 18:42 (faltam 44 horas)» and «Responder»; top bar
  shows the business name.
- The request's page: «Por responder», the deadline box, the details, then «Responder ao
  pedido» with Aceitar (blue) and Rejeitar, all inside 844 px; Pagamento below reads «Preço
  indicado no pedido 1 800 000 Kz». First pass showed «Por pagar» and a pale BackLink; both
  fixed and committed.
- New «Casamento» projecto for 31 Jan 2027 (39 days ahead): 0 «Atrasado», 11 «Prioritário»,
  earliest due date 24 Dec 2026 (tomorrow), none in the past.

Second pass after review, same set-up (`ngz_uxfix_view`), 23 Dec 2026:

- Header signed out, measured in the browser: at 390 px brand, «Entrar», «Criar conta» and
  the menu on one line, each 44 px tall; at 360 px the same, one line (before the fix
  «Criar conta» wrapped onto two lines, 64 px tall); at 320 px «Criar conta» leaves the bar,
  no overflow (`scrollWidth` = viewport), and the menu lists «Entrar» and «Criar conta».
- Header signed in as João: bell and avatar in the bar; the menu has no «Entrar».
- `/procurar?categoria=saloes-de-festas&zona=talatona&data=2037-12-15`: «Ocupado a 15 dez
  2037 — Sem disponibilidade nesse dia: Salão Horizonte.», then 16/17 dez buttons.
- New «Casamento» for 31 Jan 2027: «Bolo» moved by hand to 29 Jan 2027 on its form
  (`due_date_by_hand` true in the database), then the projecto's date moved to 14 Feb 2027:
  «Bolo» reads «Tratar até 12 fev 2027» without «Prioritário»; the rule's lines are re-dated
  («Local da festa» still tomorrow, the others later) and read «Prioritário». The details
  note reads «Mudar a data recalcula as datas «reservar até» da lista; as que mudou à mão, as
  que acrescentou e as já tratadas mudam pelos mesmos dias.» (it used to say every date moved
  by the same days, which this slice made untrue).
