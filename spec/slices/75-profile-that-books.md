# Slice 75 — the parceiro profile that books (V4)

**Status:** in review.
**Migration:** `0073_provider_trust_facts.sql` (one new `SECURITY DEFINER`
function, no table touched, no data change).
**Source:** the visitor UX plan, `spec/ux/visitors.md` §4.5 (the profile),
§5 V4 (scope and acceptance), §2 (principles), §3 (tokens) and §8 (what
not to do). Built on slice 74 (V2: tokens, `Price`, `DateState`, `Chip`,
`Button`) and slice 43c (V1: context through sign-in), neither undone.
**Stacked on** `slice/74-design-tokens`; retarget to `main` once it merges.
**Effort:** M.

**Changes for people:** on a phone a visitor sees the photo, the name, one
line of facts, then a booking card: the price with its unit, the answer for
the chosen day («Livre a sáb., 16 jan 2027» and «Escolheu sáb., 16 jan 2027
— Salão Principal está disponível.»), the day and space pickers, and one
action. Signed out, the card says why an account is needed and offers
«Entrar e continuar» and «Criar conta», both bringing the visitor back to
the same day and space. On a wide screen the card sits on the right and
stays in view down the gallery, the calendar and the reviews. A taken day
offers the three nearest free days. A service parceiro (a DJ) says
honestly that it confirms availability per request, and offers «Pedir
orçamento». The trust block says only what the platform knows from
behaviour, and only from 3 cases. Nothing changes for parceiros or
administrators.

## The problem

- The booking box sat far down a single 780 px column; price, date answer
  and action were never together (plan §4.5, audit A-9).
- The chosen day was not acknowledged where the visitor acts on it.
- The visitor booking area was two 19 px inline links.
- Month arrows were 36 px; three stat pills wrapped one per row.
- A service profile showed an empty «Contactar» heading.
- No response time or completed-bookings fact existed, and a visitor
  cannot count bookings at all (RLS hides them).

## Decisions

1. **Layout.** One column below 1024 px: photo, band, booking panel,
   content, sticky bar. From 1024 px a grid: the band across, photo and
   content on the left (at most 760 px), the panel on the right (360 px),
   `position: sticky; top: 24px` inside its grid area, so it stays in view
   until the content column ends. Taller than the window (an opened
   cancellation policy), it scrolls on its own. Calendar cells at most
   48 px; two spaces side by side where there is room.
2. **The panel.** Price with unit and minimum (`Price`); for a venue the
   `DateState` and the acknowledgement for the picked day, the free-day
   chips when it is taken, and a GET form (day, space) that reloads the
   page with `?data=&espaco=#reservar`: no JavaScript. For a service, one
   line: «Este parceiro confirma a disponibilidade por pedido», naming the
   day asked about when there is one, never answering it.
3. **The headline price** (`headlinePrice`, `lib/profile-labels.ts`).
   Amounts are compared only within one unit. The unit is the first priced
   one that does not count people, in the `price_units.sort_order`
   administrators set (evento, dia, hora…); a price per person leads only
   when nothing else is priced. «a partir de» when another service is
   priced in the same unit or the price is itself a «from» or a range.
   Every service «sob consulta» shows «Sob consulta»; no service at all
   shows «Este parceiro ainda não publicou preços.» (the same words as the
   prices section). bigint comparisons only.
4. **The date.** Availability comes only from `availability()` →
   `resource_is_free` for the picked day, and `next_free_days` (0071) for
   the three nearest free days. The acknowledgement says «disponível» /
   «não está disponível nesse dia», which needs no gender agreement with a
   space's name.
   **Which space** (`pickSpace`, `lib/profile-labels.ts`): the one asked
   for, else the first the database says is free that day, else the
   first. The panel's «Espaço» select starts on «Qualquer espaço livre»
   (sends `espaco=`) unless the visitor chose a space (a day tapped on a
   space's calendar, or the select). When the space asked for is taken,
   the panel says so and offers the venue's other spaces free that day
   («Livre nesse dia: Sala B»); when every space is taken it says «Nenhum
   dos espaços está disponível nesse dia.». The sticky bar names the
   space on a venue with more than one («Ocupado a qua., 10 fev 2027 ·
   Sala A»), except when the whole venue is taken.
5. **Context survives every gate** (plan §2.6, `profileLinks`).
   «Entrar e continuar» and «Criar conta» carry
   `next=/fornecedor/<slug>?mes=&data=&espaco=#reservar` on a venue and
   `?mes=&data=` on a service; «Pedir orçamento» carries the category, the
   zone and the day. 43c's `/entrar` heading then names the day.
6. **Sticky bar** (below 1024 px). Price with unit, then the date state
   («Livre a …», «Ocupado a …», «Escolha um dia no calendário», or for a
   service «ter., 15 dez 2037 · a confirmar» / «Disponibilidade por
   pedido»), and «Pedir reserva». Neither line is ever cut off: the price
   wraps between its parts («a partir de 15 000 Kz» / «/ pessoa · mín.
   50»), never inside one, through a small `StickyPrice` that uses the same
   `priceParts` formatter as `Price`.
7. **One filled action at a time.** A CSS scroll-driven animation hides
   the sticky bar while the panel's first button is wholly on screen
   (`view-timeline` on it, `timeline-scope` on `<main>`, range
   `contain 0% exit 100%`), and, signed in, while any of the booking form
   is on screen (`cover`). Browsers without scroll-driven animations keep
   the bar, as before. No JavaScript.
   From 1024 px, signed in, the panel's «Pedir reserva» (which jumps to
   the booking form in the left column) folds away (`display: none`, its
   row with it) while any of the form is on screen, by the same `cover`
   timeline, so the form's «Solicitar reserva» is the one filled action.
   Without scroll-driven animations that button is drawn as a secondary
   one from 1024 px instead.
8. **Fact row.** One line under the name: rating (from 3 reviews), «Até N
   pessoas», «N anos de actividade (declarado)», the place. N is the
   largest space's capacity; only when no space has one, the largest a
   service declares, so a venue's menu never overstates the room.
9. **Trust block** «O que sabemos deste parceiro». The «Verificado»
   explanation (only when `verified_badge` is true, slice 54a, unchanged);
   «Responde normalmente em cerca de N horas, com base nos pedidos dos
   últimos 12 meses.»; «N reservas concluídas na NGUEZA»; the reviews link.
   No followers, no views.
10. **`provider_trust_facts(uuid)` (0073).** `SECURITY DEFINER`, returns
    two numbers, never bookings, only for `provider_is_public()`.
    Completed bookings: status `completed` with a client. Response time:
    the median, in whole hours rounded up, over the last 365 days of
    requests that reached a decision about the parceiro's answer
    (accepted or rejected, timed from the request; lapsed counts as
    infinite). Not counted: still open, cancelled by the client,
    released as unavailable. **Each number is null below 3 cases, in the
    database**, and the response time is null when half or more lapsed.
    The page applies the same 3 to the review average (`TRUST_MIN_SAMPLE`).
    A build against a database without 0073 shows no facts (42883).
11. **Kept where they were.** The slice 47b cancellation tally stays low
    in the page foot, small and in counts (never first or second thing a
    client sees, never on a card). The «Perfil de exemplo» banner stays.
12. **View transitions.** The panel carries `view-transition-name`, so on
    a day tap the rest cross-fades and the panel stays put; CSS only
    (slice 74's `@view-transition`), off under reduced motion.
13. **Month navigation** 44 × 44 px, keeping the picked day and space.

## Accepted trade-offs

- **A short page ends the sticky panel early.** The panel cannot outlive
  its grid column: on a page with little content (a service with one price
  and no reviews) it scrolls off with the end of the column. With the
  seeded venue and four reviews it holds to the end of the reviews.
- **The sticky bar may take three lines** at 390 px for a long price
  («a partir de 15 000 Kz / pessoa · mín. 50»): 89 px tall, against 67 px
  for «1 800 000 Kz / evento». Cutting the unit or the minimum is not an
  option (plan §2.4).
- **Firefox keeps the sticky bar** beside the panel's button (no
  scroll-driven animations there yet). That is the previous behaviour.
- **The site header's «Criar conta»** is also a filled button; it belongs
  to the shared header (43c, 74), not this page, and is not changed here.
- **The phone number** still shows to visitors in «Contactar» as before;
  the plan leaves that to the owner (open question).
- **Browsers without scroll-driven animations** at 1024 px and wider,
  signed in, show the panel's «Pedir reserva» as a secondary button all
  the time, rather than folding it while the form is on screen.

## Performance

Measured on a production build (`next build` without a database, as CI).

- Route JS (`check-js-budget.sh`): `/fornecedor/salao-horizonte-talatona`
  177 KB gzipped, 2 KB headroom, the same as slice 74. No new client
  component; the page and its helpers are server code.
- LCP (`check-lcp-budget.sh`, median of 3, Lighthouse mobile, simulated
  throttling): profile **1 857 ms** (runs 1 822 / 1 857 / 2 412; slice 74
  recorded 2 349), `/procurar` 2 253 ms, `/` 2 492 ms. `/` is not touched
  by this slice and sat within about 150 ms of the budget before it (slice
  74 performance note); its margin is laptop noise.
- **The hero keeps `heroSm` (828 px) on every phone** (plan §5 V4, the
  one named risk). The first draft claimed this but did not do it: with
  `sizes="(max-width: 1023px) 100vw"` and an 828w/1280w `srcset`, a phone
  above about 2.1× density (every 3× iPhone, most mid-range Android) took
  the 1280 px `hero`. The photo is now a `<picture>` whose `<source
  media="(max-width: 1023px)">` has the 828 px version as its only
  candidate, whatever the density. From 1024 px the `<img>` keeps the
  828w/1280w `srcset` with `sizes="760px"` (the left column), so a 1×
  desktop takes 828 px and a 2× one 1 280 px; the earlier claim that a
  wide screen always takes 828 px was wrong too. Measured with
  `img.currentSrc`: 390 px at 3× took 1 280 before, 828 after; 390 at 2×
  828; 1440 at 1× 828; 1440 at 2× 1 280.
- **What the LCP gate does not see.** CI runs it with no image delivery
  configured, so the profile renders no photo and its LCP element is
  text; the gate cannot catch a photo regression. Run locally with the
  imgproxy variables pointing at a stand-in that serves a small image,
  the profile measured 2 033 ms (median; the stand-in's image is tiny,
  so this checks the page's own path to the photo, not real photo
  weight). Giving CI a photo to measure is left to slice 73 (open
  question below).

## Rollout

1. Merge after slice 74 (this PR is stacked on it; retarget to `main`
   first).
2. Apply `0073_provider_trust_facts.sql` on live through the usual
   migration process (owner). It only creates a function and grants
   execute; it is safe to apply before or after the deploy, because the
   page treats a missing function as "no facts" (42883).
   `scripts/live-migration-status.sh` reports it as `0073`.
3. Deploy. A revert is a plain revert of the PR; the function can stay.

0072 is left free (slice 77's spec notes the same).

## Open questions

- **Phone number for visitors** (plan §4.5): owner's decision; unchanged.
- **The LCP gate has no photo to measure.** CI builds and serves the
  profile with no image delivery configured, so a heavier hero would
  pass. Giving the gate a stand-in image service (as the local check
  above did) belongs with slice 73's browser suite or a CI change of its
  own.

## Acceptance

- [x] Two-column desktop with a sticky booking panel: price with unit,
      day and space pickers, `DateState`, one primary action.
- [x] At 1440 the booking panel stays visible while scrolling the gallery
      and the reviews (seeded venue, 4 photos, 4 reviews: panel top at
      24 px from the gallery to the end of the reviews).
- [x] At 390 the sticky bar shows price, unit and the date state, never
      truncated (`scrollWidth` = `clientWidth` on both lines, also for
      «a partir de 15 000 Kz / pessoa · mín. 50»).
- [x] The chosen date is acknowledged in the panel and in the booking form.
- [x] Visitor booking card: «Para pedir esta reserva, entre na sua conta»,
      «Entrar e continuar» (primary) and «Criar conta» (secondary), both
      with `next` keeping the day, and on a venue the space; also on a
      service profile.
- [x] Month navigation 44 × 44 px.
- [x] One fact row instead of pills; venue capacity from its spaces.
- [x] Price always with its unit and minimum (`Price`, `lib/money.ts`,
      `price_units` rows), never compared across units.
- [x] Trust block with sample thresholds: no stat with a sample under 3
      (completed bookings and response time decided in the database,
      review average on the page).
- [x] Service profile: «Este parceiro confirma a disponibilidade por
      pedido» and «Pedir orçamento» (with the day), no empty «Contactar».
- [x] View transitions CSS-only, 0 KB.
- [x] One filled action on screen at a time inside the page at 390
      (Chromium; measured at every 40 px of scroll), and at 1440 signed in
      with the booking form on screen.
- [x] On a venue with several spaces, a day typed in the panel answers
      for the first space free that day; a taken space offers the others
      free that day, and the sticky bar names the space.
- [x] The hero takes `heroSm` (828 px) on a phone at any pixel density.
- [x] The LCP gate still passes on the parceiro page (1 857 ms median).
- [x] 0 KB client JS added (route 177 KB, unchanged).
- [x] «Verificado» only from `verified_badge` (54a); cancellation tally
      where 47b put it.
- [x] RLS: no new table. The new function is `SECURITY DEFINER`, numbers
      only, public parceiros only; `tests/sql/06_function_grants.sql`
      lists it.
- [x] Tests: `tests/unit/profile-labels.test.ts` (headline price, units,
      «sob consulta» vs nothing, acknowledgement, sample rule, fact row,
      `profileLinks`); `tests/integration/trust-facts.test.ts` (as a
      visitor); `tests/sql/75_provider_trust_facts.sql` (per role, the
      median's edge cases, unpublished and hidden parceiros).

## Hand check at 390px (and 1440)

25 December 2026, on a production build (`next start`) against a fresh
local database (migrations, reference and demo data) with four photos,
four completed bookings and four reviews added to Salão Horizonte, a menu
per person (15 000 Kz, mín. 50, até 300) added to it, a service parceiro
with one «a partir de 15 000 Kz / pessoa · mín. 50» price and one with no
prices. Headless Chromium at 390×844 and 1440×900; a script read
`scrollWidth`, every visible link, button, input, select and summary in
`main` under 44 px, the sticky bar's lines, the panel's position and the
filled buttons on screen, at the top, at the panel, at the reviews and at
the bottom, and a second script swept the page in 40 px steps.

- **No horizontal scroll** at 390 or 1440 on the venue (no day, a free
  day, a taken day), the service with a day, the service with no prices,
  and the venue signed in: `scrollWidth` 390 / 1440 at every position.
- **Targets ≥ 44 px** everywhere. The only reading under 44 is the
  «Parceiro verificado» seal, drawn 32 px with a 44 px `::after` hit area
  (slice 74). A second pass (below) found three text links the first
  pass had missed, now fixed.
- **Sticky bar at 390:** «1 800 000 Kz / evento» over «Livre a sáb.,
  16 jan 2027» (67 px tall); over «Ocupado a ter., 15 dez 2037» (87 px);
  for the service «a partir de 15 000 Kz» / «/ pessoa · mín. 50» over
  «ter., 15 dez 2037 · a confirmar» (89 px). No line truncated.
- **One filled action:** in the sweeps (venue three states, service,
  reduced motion, signed in) the count of filled buttons on screen in
  `main` was never 2. The first screen of the service shows the panel's
  «Entrar e continuar» and no bar; the venue's first screen, where the
  panel's button is below the fold, keeps the bar.
- **1440:** panel on the right from the gallery down; top at 24 px from
  y = 600 to the end of the reviews; the gallery's first photo at 16:9 on
  the left.
- **Headline:** the venue leads with «1 800 000 Kz / evento» although it
  lists a 15 000 Kz menu per person; its fact row reads «Até 250 pessoas».
- **Gates:** the service profile's «Entrar e continuar» goes to
  `/entrar?next=/fornecedor/t-hp-service?mes=2037-12&data=2037-12-15#reservar`,
  whose heading reads «Entre para pedir a reserva de 15 dez 2037»; «Pedir
  orçamento» carries `data=2037-12-15`.

**Second pass, same day**, on a fresh production build against
`ngz_v4_it` (migrations, reference and demo data, plus the integration
run's fixtures, with `t-it75-service` published by hand on that local
database). A headless-Chromium script scrolled each page in 200 px steps
at 390×844 and 1440×900 and listed every visible link, button, input,
select and summary on the whole page under 44 px tall, and the largest
`scrollWidth`: the venue with no day, the venue with a free day, and the
service with a day.

- Found three text links 17–18 px tall: «O que quer dizer» at the end of
  the «Verificado» line in the trust block (new here), «Pedir orçamento»
  under the service panel's buttons (new here), and «Denunciar este
  parceiro» in the page foot (from slice 58). Each is now
  `inline-flex` with `min-height: var(--alvo)` (`.trustMore`,
  `.panelAlt a`, and `.reportLink` everywhere instead of only under a
  review). After: nothing under 44 px except the seal, on all three pages
  at both widths; `scrollWidth` 390 / 1440 throughout.
- 1440: the panel's top reads 24 px at every scroll position from the
  gallery down. 390: the sticky bar reads «1 800 000 Kz / evento | Livre
  a sáb., 16 jan 2027 | Pedir reserva» below the panel and is hidden
  while the panel's button is on screen.
- Gates rerun on the result: route JS 177 KB on all 9 measured routes;
  LCP median `/` 1 819 ms, `/procurar` 2 258 ms, profile 1 875 ms.

**Third pass, same day**, after the second review (below), on a
production build (`next start`) against `ngz_v4_f1` (migrations,
reference and demo data, plus four photos on Salão Horizonte and one
`blocked` booking on Centro Kianda's Sala A for 10 Feb 2027), signed out
and signed in as the seeded client (mock JWKS), headless Chromium at
390×844 and 1440×900: Horizonte with no day and with a free day, Kianda
with 10 Feb and no space, Kianda with 10 Feb and Sala A, Horizonte signed
in.

- **No horizontal scroll:** `scrollWidth` 390 / 1440 at every position on
  all of them.
- **Targets:** nothing under 44 px except the seal (unchanged). The three
  text links inside running text («O que quer dizer», «Pedir orçamento»,
  «Denunciar este parceiro») are now inline with a 44 px `::after` hit
  area (`.inlineTarget`), checked with `elementFromPoint` 20 px above and
  below each link's centre (both land on the link). The second pass's
  `inline-flex` fix had pushed their line lower: line spacing in the
  verified paragraph was 26 / 26 / **34** px, now 25 / 26 / 26; in the
  page foot 34, now 23. «Denunciar avaliação», alone on its line under a
  review, keeps its 44 px box.
- **Kianda, 10 Feb, panel form submitted with the space untouched:** URL
  `?data=2027-02-10&espaco=`, panel «Livre a qua., 10 fev 2027 — Sala B
  está disponível.» (before: `espaco=<Sala A>`, «Ocupado», only Sala A's
  next days). With Sala A asked: «Ocupado …», «Livre nesse dia: Sala B»,
  «Dias disponíveis a seguir em Sala A», and the sticky bar «Ocupado a
  qua., 10 fev 2027 · Sala A», no line cut off.
- **Signed in at 1440:** filled buttons on screen at the top «Pedir
  reserva» (the panel's); with the form's submit centred, and with the
  form's heading at the top, only «Solicitar reserva» (before: both). The
  panel folds to price, day state and the day picker, no empty slot.
- **Hero:** `currentSrc` 828 px at 390 for 2× and 3×, as under
  Performance.
- **Sticky panel at 1440** unchanged: top 24 px from the gallery to the
  end of the content column (this database has no reviews, so on these
  short pages the panel leaves with the end of the column, the accepted
  trade-off above).

There is still no end-to-end browser suite on this branch (slice 73
builds it). These screens were checked by hand as above.

## Review record

One review of the first draft, seven findings (two major, five minor).
Each was reproduced here before it was acted on: the five helper findings
by new unit tests run first against the pre-fix code (5 failing, then 22
passing), the two layout findings by a headless-browser measurement before
and after.

| # | Finding | Verdict | What changed |
|---|---|---|---|
| 1 | Service profiles dropped the visitor's date on the way through sign-in and on «Pedir orçamento» (a V2/V1 regression). | Real; reproduced: `next=%2Ffornecedor%2Ft-hp-service%23reservar`, quote link without `data`. | `profileLinks()` keeps `?data=` for any type (and `espaco` on a venue), and the quote link carries the day. The card says «com o dia já escolhido», the panel names the day. Test: a service with `askedDate` and no space. |
| 2 | The sticky bar cut «a partir de 15 000 Kz / pessoa · mín. 50» to «/ pesso…» at 390. | Real; measured `clientWidth` 209, `scrollWidth` 262. | `StickyPrice` (same `priceParts`) wraps only between the price's parts; ellipsis removed from both lines; the service's date line shortened. After: 209 / 209, unit and minimum visible. |
| 3 | The fact row took a venue's capacity from a service's `max_capacity` («Até 300» for a 250 room). | Real; rendered «Até 300 pessoas». | `factRow` takes spaces' capacities first, a service's only when no space has one. Test: spaces [250], services [250, 300] → «Até 250 pessoas». |
| 4 | The headline compared amounts across units, leading a venue with a per-person menu. | Real; panel began «a partir de 15 000 Kz / pessoa». | `headlinePrice` compares within one unit; whole-booking units first, in `price_units.sort_order` (now read by `getProvider`). Tests: hire before menu; evento before hora; per person only alone. |
| 5 | Two filled primaries at 390 signed out (panel's «Entrar e continuar» and the bar's «Pedir reserva», which jumps to what is in view). | Real; measured both visible. Also true signed in with the form's «Solicitar reserva». | CSS scroll-driven animation hides the bar while the panel's button is wholly on screen, and signed in while the form is on screen (decision 7). Sweep: 1 or 0 filled buttons at every position, never 2. |
| 6 | «Sob consulta» in the panel when the parceiro had published no prices, contradicting «ainda não publicou preços». | Real. | `headlinePrice` returns `'on_request'` when every service is «sob consulta» and null when none exists; the panel says «Este parceiro ainda não publicou preços.» for the latter. Test for both. |
| 7 | «pelos pedidos dos últimos 12 meses» reads unnaturally. | Real. | «…, com base nos pedidos dos últimos 12 meses.», now part of `responseTimeLabel`. Test asserts the wording and the absence of «pelos pedidos». |

Gates after the fixes (local Postgres, databases `ngz_v4_f*`): typecheck
clean; lint 0 errors, 34 warnings (all `no-html-link-for-pages` on plain
`<a>` links that were there before); unit 33 files / 495 tests;
integration 41 files / 540 tests; `db:test` 30 SQL files, all assertions
and the concurrency script pass; build; `check-js-budget.sh` 9 routes at
177 KB; `check-lcp-budget.sh` as above; the design guard 18 modules and 22
pages clean.

### Second review

Four findings, all minor. Each was reproduced first, on a production
build against `ngz_v4_f1`, by a headless-Chromium script that fails on
the pre-fix code and passes after (results under the third pass above).

| # | Finding | Verdict | What changed |
|---|---|---|---|
| 1 | On a two-space venue the panel's form always sent the first space, so a day where Sala A was taken read «Ocupado» although Sala B was free; the sticky bar named no space. | Real; reproduced on Centro Kianda: the submitted URL carried `espaco=<Sala A>`, panel «Ocupado». | The select starts on «Qualquer espaço livre» (`espaco=`) unless a space was chosen; `pickSpace` picks the first free one; a taken space offers the others free that day; «Nenhum dos espaços…» when all are taken; the sticky bar names the space. Unit tests for `pickSpace` (5). After: «Livre … Sala B». |
| 2 | The spec claimed the hero keeps `heroSm` on phones; with `sizes=100vw` a 3× phone took the 1 280 px `hero`. The LCP gate cannot see it (no photo in CI). | Real (the behaviour predates this slice; the claim was this slice's). Reproduced: `currentSrc` 1 280 at 390 / 3×. | `<picture>` with a phone-only `<source>` holding just the 828 px version; `sizes="760px"` from 1024 px. Spec corrected, including the wrong claim about wide screens. After: 828 at 390 / 3×. The gate gap is recorded as an open question. |
| 3 | Signed in from 1024 px, the sticky panel's filled «Pedir reserva» stayed beside the form's filled «Solicitar reserva». | Real; reproduced signed in at 1440: both on screen with the form in view. | The panel's button and its row fold away while the form is on screen (scroll-driven, `cover`, CSS only); secondary from 1024 px where scroll-driven animations are missing. After: only «Solicitar reserva». |
| 4 | The 44 px `inline-flex` box on «O que quer dizer» pushed its line lower than the paragraph's leading. | Real; measured 34 px against 26, and the same on «Denunciar este parceiro» in the page foot (34 against 23). «Pedir orçamento» under the service panel had the same rule. | All three are inline with a 44 px `::after` hit area (`.inlineTarget`), as the seal does. After: 26 / 23, and the tap area still reaches 20 px above and below. |

Gates after the second review's fixes (local Postgres, databases
`ngz_v4_f1`–`f3`): typecheck clean; lint 0 errors, 34 warnings (the same
`no-html-link-for-pages` ones); unit 33 files / 500 tests; integration
41 files / 540 tests; `db:test` 30 SQL files, all assertions and the
concurrency script pass; build (CI-style, no environment);
`check-js-budget.sh` 9 routes at 177 KB (2 KB headroom, unchanged);
`check-lcp-budget.sh` median `/` 1 814 ms, `/procurar` 2 245 ms, profile
1 958 ms; the design guard 18 modules and 22 pages clean.
