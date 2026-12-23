# Slice 43c — the UX launch must-fixes

**Status:** in review.
**Migration:** `supabase/migrations/0071_project_due_date_floor.sql` (reserved number 0071).
**Source:** `readiness.md` row E8; `ux-visitors.md` V1; `ux-signed-in.md` P1, C1 and S0.
**Owner decisions applied (17 Dec 2026):** all service verticals are marketed at launch, so
no copy touched here assumes events; the umbrella word is «parceiro».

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

- **Header (V1).** «Entrar» at every width, plus «Entrar» in the menu (static, no session
  lookup). Each auth page hides its own link. Brand, links, CTA and menu are 44 px tall. No
  client JS.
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
  and «Pedir orçamento». The days come from `next_free_days()` (0071): `SECURITY DEFINER`,
  days only, never bookings, only active spaces of published verified venues, at most 50
  spaces, 120 days ahead, 7 days out, never before today in Luanda. With no match at all:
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
  so nothing is overdue on day 0 or day 1. `project_type_lines` dates new lines through it,
  moving a projecto's date re-dates its open lines through the same function, and the
  migration re-dates open template lines of existing projectos from their creation day, only
  ever later. Lines brought forward read «Prioritário» while ahead and «Atrasado» once past.
  «Bom trabalho» and the ring need at least one line; `/conta/projectos/novo` lists only
  templates with something to book.
- **S0.** A pending listing with no document reads «Faltam documentos» and is told to send
  them; «em análise» needs a submitted document. Document rows already show by state (an
  accepted kind shows «Aceite», never «Enviar»). The parceiro top bar shows the business name
  instead of the search. `.go` buttons are `--azul-600`, never `--bom`. One `BackLink`
  (44 px, the parent page's name) replaces the four back-link variants.

## Accepted trade-offs and what is not here

- **The Playwright smoke suite of S0 is not in this slice.** It extends V0's visitor suite,
  which does not exist yet; adding a browser runner, CI job and seeded sign-in is V0's work.
  Until then the screens were checked by hand (below).
- Free days are offered after the date asked for, not before: an event date rarely moves
  earlier, and «a seguir» needs no explanation.
- `takenThatDay` names venues from the first 12 undated hits only, enough for the sentence.

## Rollout

- 0071 is append-only and safe on live data: new functions, a new column default with the
  same value, and open projecto lines re-dated later only (rehearsed by
  `tests/migration-0071.sh` on a database built to 0070). The owner applies it like any other
  (readiness M0); `scripts/live-migration-status.sh` reports 0071 applied when its three
  functions exist.
- No secrets, DNS or legal text. No client JS added.

## What the owner/lawyer must add

Nothing in the legal texts. The quote explainer says «Sem compromisso»; if the Termos ever
attach a commitment to receiving offers, that word must change with them.

## Acceptance

- [x] «Entrar» reachable at 390 px in one tap (header link, 44 px; also in the menu).
- [x] From a profile with a day picked, signing in returns to that day with the space
      preselected, and the booking card names it («O seu pedido: 16 dez 2037»).
- [x] `/entrar?next=/registar-negocio` shows «Entre para registar o seu negócio».
- [x] Home and `/procurar` pickers list the same categories (`searchPicker`; checked in the
      browser: identical option lists).
- [x] Salões · Talatona on 15 Dec 2037 (the seeded confirmed booking) says Salão Horizonte is
      occupied and offers 16, 17, 18 Dec (`tests/integration/search.test.ts`).
- [x] `next_free_days` as anon: skips taken and blocked days, either space suffices, nothing
      for hidden listings or inactive spaces, never before today, at most 7, no booking row
      readable (`tests/sql/71_next_free_days.sql`); on the anon definer allowlist.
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
      `tests/migration-0071.sh`).
- [x] No «Bom trabalho» or 0% ring for an empty projecto; `/conta/projectos/novo` lists only
      templates with supply.
- [x] A pending parceiro with 0 documents never sees «em análise»
      (`tests/unit/document-checklist.test.ts`).
- [x] The parceiro top bar has no search box; no green-filled primary button.
- [ ] Smoke suite in CI: deferred to V0 (see trade-offs).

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
