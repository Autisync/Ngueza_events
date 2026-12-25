# Slice 76 — home and shell (V5)

**Status:** in review.
**Migration:** none. Every fact the slice shows is already exposed by the schema:
`resource_is_free()` (0014) for the Saturday rail, `booking_hold_window()` (0006) for the
hours to answer, `providers.verified_badge` (0068) for the verified count, the
`newsletter_subscribers` flow (slice 33) for the footer form. 0074 was reserved and is unused.
**Source:** `ux-visitors.md` §4.1 (header and footer), §4.2 (home), §3.8 (`SupplierCard` v2),
§5 V5. Builds on slice 74 (V2, design tokens) and slice 43c (V1, entry fixes).
**Owner decisions applied:** all service verticals are marketed at launch (17 Dec 2026), so
nothing on the home page or in the footer names a vertical; no commission on bookings, ever,
so «Sem comissão sobre as reservas» stays; the umbrella word is «parceiro».
**Copy:** the H1 is unchanged («Encontre e reserve serviços em Luanda»). The plan's proposal
(«O que precisa, onde e quando.») is the owner's call and was not decided, so the slice ships
with the current one, as §5 V5 says.

## The problem

1. **The home page was long and events-shaped.** 5,185 px at 390 px. The rail showed every
   open category, including ones with no supply, so a tap could land on an empty search.
2. **The rails could show cards without a photo**, and the six «featured» cards were just the
   first six search results, with no answer for any date.
3. **The trust row said things a client cannot check** («Sem comissão», a bare «48h» that was
   a literal in the copy, not the database's hold window).
4. **The footer links were 17 px tall**, the groups were not rows, and there was no way to
   subscribe to the newsletter outside `/lista-de-espera`.
5. **The header scrolled away**, and anchors (`#reservar`, `#calendario`) each carried their
   own scroll margin.
6. **`SupplierCard` had no place for a date state**, which V3 needs on every dated result.

## Decisions

### Home (`app/page.tsx`, `app/page.module.css`)

Six sections, in this order. 3,223 px at 390 px with the seeded catalogue, 3,335 px with every
vertical open and a parceiro cross-listed in eight categories, 3,426 px on the newsletter's way
back in that case (budget 3,500).

1. **A text-led hero, no photo at any width.** The mobile LCP element is text (the lead
   paragraph at 390, the H1 at 1440). The plan allows one static photo on desktop; it was
   left out because there is no real, permissioned parceiro photo to use yet (`[RD O4]`) and
   a stock or generated one is forbidden (§8). Adding one later is a CSS and markup change.
2. **The search card in the first screen**, the same four fields as `/procurar`. «O quê» is
   `searchPicker()` (categories with supply, slice 43c). «Pessoas» is always shown, marked
   «(opcional)», because deciding it per category needs JavaScript. The reassurance line
   «O seu contacto só é partilhado quando o parceiro aceitar o pedido.» is true since 0034;
   the comment beside it says to re-check it if that rule moves.
   **Vertical pills** above the card come from the root rows that have supply
   (`suppliedVerticals()`), and only appear once there are two or more: with one vertical a
   single pill is noise. They are links to `/procurar?categoria=<root slug>`, not tabs.
3. **«Explore por categoria»**: `railCategories()`, the picker's own categories without the
   «Tudo em …» headings, at most 12. Slice 43c kept every open category in the rail «so
   every vertical stays marketed»; §4.2 item 3 asks for the same list as the picker, and a
   tile that opens an empty search is the dead end V1 removed from the picker. The vertical
   pills now carry the «every vertical» role, from rows. Tile photos are a real verified
   parceiro's cover, as before; otherwise the category's icon.
4. **One parceiro rail.** Which rail, and which cards, is `pickHomeRail()` in
   `lib/home-rail.ts` (pure, under unit test); the page only draws what it returns.
   - **«Com datas livres neste sábado»** when the database finds at least
     `SATURDAY_RAIL_MIN` (4) real venues with a photo free on the coming Saturday
     (`comingSaturday(todayInLuanda())`, today when today is a Saturday). The answer is
     `resource_is_free()` inside `search()`, as anon; the page computes nothing.
     `freeVenuesOn()` asks `search()` for `supplierType: 'venue'` (which also requires an
     active space, so a venue with no space is never «free»), `withPhoto` and `realOnly`
     (example profiles are never bookable), keyset-limited to `RAIL_CARDS` (8). Each card
     says «Livre a sáb., 26 dez» and opens the profile on that day (`?mes=&data=`).
   - Otherwise **«Descubra parceiros»**: parceiros with a photo, same limit.
   - Otherwise an `EmptyState` with one action. A card without a drawable photo is filtered
     out in both rails (`coverImageUrl()` must return a URL), never drawn.
5. **«Como funciona» and the facts, one band.** Procure · Peça · Pague directamente ao
   parceiro. Step 2 reads the hours from `booking_hold_window('requested')`, the interval the
   expiry itself uses, so the promise moves with it; a unit test forbids a literal
   «N horas» in the page. The facts are «Disponibilidade confirmada», «Parceiros verificados
   por pessoas» and «Paga directamente ao parceiro»; the verified count is shown only from
   `VERIFIED_COUNT_FLOOR` (50) up, counted from `verified_badge` as the visitor, never a
   count-up.
6. **The parceiro pitch** on `--cor-banda`: «Tem um negócio? Registe-o na NGUEZA.» →
   `/registar-negocio`, with «Sem comissão sobre as reservas» (owner, 17 Dec 2026). The
   «Sem comissão» trust tile is gone (§4.2 item 5); the guard in
   `tests/unit/subscription-labels.test.ts` now checks the promise in the pitch.

Removed: the «Parceiros verificados» grid of the first six results, the waitlist footnote
(the footer form replaces it), the trust tiles.

**Caching.** `lib/memo.ts`: a per-instance memo, at most five minutes (`MAX_TTL_MS`), for
what every visitor sees alike, read as the visitor role. The Saturday's date is in the key,
a failed read is not kept, and concurrent misses share one read. A stale «Livre» books
nothing: the profile asks `resource_is_free()` again, and the booking insert is refused by
`bookings_no_double_booking` regardless. This took the home page's four reads off the time
to first byte on a warm instance (`/` LCP 1,668 ms median vs 1,810–1,885 ms on the base).

### Header and footer (`app/SiteHeader.tsx`, `app/site.module.css`)

- **Header:** `position: sticky`, opaque white, no blur, `--altura-cabecalho` (64 px, a new token
  in `globals.css`) tall. Anything else sticky near the top of a public page sits at
  `calc(var(--altura-cabecalho) + gap)`; a unit test scans every public CSS module for a
  sticky `top` that does not. The phone menu sheet has a `max-height` of the screen below the
  header and scrolls inside itself, because a sheet hanging from a sticky header moves with the
  page. Once scrolled it gains `--elev-1`
  through a scroll-driven animation (`animation-timeline: scroll(root)`), CSS only; browsers
  without it keep the hairline. `html:has(.bar) { scroll-padding-top }` places every anchor
  below it, so the profile's own `scroll-margin-top`s were removed (they would add up). The
  V1 rules (Entrar at every width, each auth page hiding its own link, 44 px targets) are
  untouched.
- **Footer** on `--cor-banda`, every link a 44 px row, four groups:
  1. **Categorias**: `footerCategories()`: the verticals with supply once there are two,
     otherwise that vertical's categories with supply, at most 5, in administrator order.
  2. **Zonas**: municipalities where a listing a visitor can open is located, most supplied
     first, at most 5. Both link to `/procurar` until V6's category and zone pages exist.
  3. **NGUEZA**: Ajuda, Pedir orçamento, Registar negócio, As minhas reservas, O meu negócio.
  4. **Legal**: links only, labels as the documents are titled.
  The two row groups are read through the five-minute memo and awaited in `SiteFooter`, not
  streamed behind a `Suspense` boundary: React sends a streamed boundary as hidden HTML that
  only an inline script reveals, so without JavaScript they never appeared. On a phone the groups sit two by two; the intro
  paragraph shows from 860 px.
- **Newsletter in the footer, no JavaScript.** A plain `<form method="post"
  action="/api/novidades">`, not a Server Action: after a Server Action React keeps the
  layout, so a footer in the root layout could never show the outcome. The route handler is
  the waitlist's flow unchanged: `subscribeSchema`, `subscribe()`, the stored
  `CONSENT_TEXT` (shown and recorded verbatim), the waitlist's per-IP limit, the
  confirmation email. The consent trail's `source_url` is the first path segment of the page
  (`newsletterSource()`), never the full path: `/cancelar/<token>` and `/confirmar/<token>`
  draw the footer too, and their token must not land in a permanent table. It answers `303` to the same page with
  `?novidades=ok|email|consentimento|limite#novidades`, and the footer reads the outcome off
  the request URL (`x-url`, set by `proxy.ts`). Duplicates: `subscribe()` already catches
  the unique violation instead of reading back (anon has no SELECT policy on
  `newsletter_subscribers`), so a known address gets the same «Falta um passo» answer, no
  second row and no second consent event, and the page never reveals that an address was on
  the list. The handler checks the Origin (a route handler gets no Server Action origin
  check), and `from` goes through `safeNext`, so the redirect can only land on this site.
  `lib/newsletter-return.ts` is pure and browser-safe, so it joins the `pure=` list in CI.
- **The round trip counts nothing twice.** `/procurar` skips `recordSearch()` and the
  profile skips `recordProviderView()` when the URL carries a newsletter outcome: that render
  is the same visit. `novidades` is classified as a public query parameter for telemetry.

### `SupplierCard` v2 (`app/SupplierCard.tsx`)

- Props stay backward compatible: `<SupplierCard hit priority />` renders as before (an h2).
- New optional props: `dateState?: { state: 'free' | 'busy'; date: 'YYYY-MM-DD' } | null`
  (the `DateState` component under the price; the link then opens the profile on that day)
  and `headingLevel?: 2 | 3` (h3 inside a rail that has its own h2). V3 fills `dateState` on
  every dated result; V7 adds a compact no-photo variant as a new prop beside these. The
  type comment says the state must come from the database.
- Place and capacity on one meta line; categories as a list of at most two (`CARD_TAGS`) plus
  a count («+6», read as «e mais 6 categorias»), on one row, a long name cut with an ellipsis
  (full name in `title`), so a cross-listed parceiro cannot make its rail taller; price and date state pinned to
  the bottom so cards in a row or rail line up; the `<img>` has `width`/`height` (no
  reflow) and a `--cor-fundo-suave` ground while loading.

## Accepted trade-offs

- **On a memo miss the footer's row read is on the critical path** of a page that reads
  nothing else (`/termos`, the 404): one small query, once per instance every five minutes,
  run alongside the page's own reads. That is the price of the groups working without
  JavaScript; streaming them hid them from no-JS browsers entirely.
- **Card tags are cut to two and a count.** The profile lists every category.
- **The memo is per instance**, so two serverless instances may disagree for up to five
  minutes. Only public, visitor-level facts are memoised; nothing a person sees about
  themselves is.
- **No desktop hero photo** until real, permissioned photos exist (see Home 1).
- **The verified count floor (50)** means the count will not show at launch. That is the
  point of §2.2: no weak numbers.
- **«Condições para Fornecedores»** in the Legal group is the legal document's own title;
  renaming it is the owner's (legal text), so the label follows the document.
- **The consent sentence says «fornecedores»**: it is the stored `CONSENT_TEXT`, which is
  consent evidence and was reused unchanged on purpose.

## Rollout

No migration, no new environment variable, no new third-party script. Deploy as a normal
release. `/api/novidades` is a new public POST endpoint, rate-limited by the existing
waitlist bucket. After deploy: subscribe once from the footer of `/` and of a profile, and
check that the confirmation email arrives and the page comes back with «Falta um passo».

## Acceptance

- [x] Home is at most 3,500 px tall at 390 px (3,223 px with the Saturday rail, 3,150 px
      with the fallback rail, seeded catalogue with photos; 3,335 px, and 3,426 px on the
      newsletter return, with all eight verticals open and one venue in eight categories).
- [x] The LCP element on mobile is text (the hero's lead paragraph at 390; the H1 at 1440).
- [x] «Com datas livres neste sábado» is hidden with fewer than 4 results; free dates come
      from `resource_is_free()` in the database, never computed in the page
      (`tests/unit/home-rail.test.ts` for the threshold, `tests/integration/home.test.ts` for
      the database's answer; hand check with 3 photos left shows the fallback).
- [x] No card without a photo appears in rails (query filter plus `pickHomeRail`'s drawable
      filter, both under test; integration test removes a photo and the venue leaves the rail).
- [x] Every footer link is 44 px tall (19 links, minimum 44 px, at 390 and 1440), with or
      without JavaScript.
- [x] The newsletter works without JavaScript and handles duplicates gracefully (integration
      tests and a hand check with `curl`: new, duplicate, no consent, bad address,
      cross-origin, off-site `from`).
- [x] Categories, zones and verticals are read from rows with supply; no vertical,
      category or zone name in a component.
- [x] `SupplierCard` keeps its old props and has an optional date-state slot.
- [x] 0 KB client JavaScript: no new client component; every visitor route stays at 177 KB
      gzipped (`check-js-budget.sh`, 2 KB headroom), as on the base.
- [x] LCP on `/` passes with headroom: median 1,668 ms (832 ms headroom), measured
      alternately against the base build on the same machine (base 1,810–1,885 ms). After the
      review fixes: 1,809 and 1,813 ms in two runs of the CI script (687–691 ms headroom).
      `/procurar` and the profile are unchanged within noise (branch 2,382–2,386 /
      2,415–2,453 ms, base 2,239–2,376 / 2,396–2,438 ms; both bimodal, as recorded in
      slice 74 finding 6).
- [x] `npm run gates` green; CI greps (OFFSET, enums, float money, server-only, design
      tokens, «parceiro», «projecto») pass.

## Hand check (25 Dec 2026)

Production build (`next start`) against a local database seeded with
`WITH_REFERENCE=1 WITH_DEMO=1`, six demo venues given a photo row, images from a local
imgproxy stand-in; Chromium at 390 × 844 and 1440 × 900, with and without JavaScript.

| Screen | 390 × 844 | 1440 × 900 |
|---|---|---|
| `/` (Saturday rail) | 3,223 px tall, no horizontal scroll, LCP = lead text, 0 interactive elements under 44 px, axe: no serious or critical | 2,611 px, LCP = H1, 0 under 44 px, axe clean |
| `/` (fallback rail, 3 photos) | 3,150 px, «Descubra parceiros», 3 cards, all with photos | — |
| `/` without JS | renders, search form submits (GET), newsletter form posts and comes back with the message | — |
| `/procurar` | no horizontal scroll, 0 under 44 px, axe clean, footer links 44 px | no horizontal scroll, axe clean |
| `/fornecedor/salao-horizonte-talatona` | no horizontal scroll, axe clean; `#reservar` and `#calendario` land 12 px below the sticky header (76 px vs 64 px) | same, no horizontal scroll, axe clean |
| `/entrar`, `/termos` | footer two by two, links 44 px, no horizontal scroll | — |

Corrected after review: the sub-44 px elements are not only the seal. On
`/fornecedor/salao-horizonte-talatona`, at 390 and 1440: «✓ Parceiro verificado ⓘ» 184 × 32,
«Entre na sua conta» 135 × 18, «Criar conta» 80 × 18, «Denunciar este parceiro» 154 × 17; on
`/entrar`, the in-text «Criar conta» 75 × 17. All predate this slice; the profile's belong to
V4 (slice 75, which gives its three text links a full target), `/entrar`'s is an inline link in
a sentence. `/`, `/procurar`, `/termos` and `/cancelar/<token>` have none.

## Review (25 Dec 2026)

Seven findings; each was reproduced on a production build against a seeded local database
before the fix, and each fix has a test or a measured check that failed before it.

| # | Finding | Verdict | Fix and proof |
|---|---|---|---|
| 1 | The phone menu hangs from the now-sticky header and cannot scroll: at 667 × 375 «As minhas reservas», «O meu negócio», «A minha conta» unreachable (WCAG 1.4.10) | Real | `.sheet` gets `max-height: calc(100dvh - var(--altura-cabecalho) - 16px)`, `overflow-y: auto`, `overscroll-behavior: contain`. Measured: last link bottom 495 px in a 375 px screen before, 349 px after (667 × 375; 844 × 390 likewise). Unit test on the rule. |
| 2 | Slice 75's sticky booking panel (`top: 24px`) merges with no conflict and sticks 40 px under the opaque header | Real, latent until both merge | New token `--altura-cabecalho`; a unit test fails on any public CSS module whose sticky `top` does not use it. Run against `git merge-tree` of slice 75 and this branch, it fails naming `provider.module.css .panel { top: var(--espaco-5) }`. Whichever slice lands second sets `top: calc(var(--altura-cabecalho) + var(--espaco-5))` and shortens the panel's `max-height` by the same. |
| 3 | Without JavaScript the footer's Categorias and Zonas never appear, warm memo or not | Real | The groups are awaited in `SiteFooter` (memoised), no `Suspense`. Measured with JavaScript off at 390: `/` and `/procurar` showed 11 footer links before, 19 after. Unit test forbids a `Suspense` in the footer. |
| 4 | A footer sign-up on `/cancelar/<token>` or `/confirmar/<token>` writes the token into `newsletter_consent_events.source_url` | Real | `newsletterSource()` keeps the first path segment. Unit tests, and an integration test posting from `/cancelar/<token>` that reads back `source_url = '/cancelar'`. |
| 5 | The «fewer than 4» and «no card without a photo» rules lived only in untested page code | Real | `pickHomeRail()` in `lib/home-rail.ts` (pure, on CI's `pure=` list) with unit tests for 0–4 cards, undrawable cards in both rails and the empty case; a source test checks the page draws only what it returns. |
| 6 | With every vertical open and one parceiro cross-listed in eight categories the home is 3,432 px, 3,523 px on the newsletter return | Real | Card tags: at most two plus a count, on one row. Same data: 3,335 / 3,426 px (cards 520 → 422 px). With deliberately long category names: 3,371 / 3,462 px. Unit test on the card. |
| 7 | The hand check listed only the seal as under 44 px | Real (record) | Corrected above; the elements predate this slice and were not changed here. |

Also seen, not changed: without JavaScript the phone menu's own «Entrar» / «Criar conta» (slice
43c, `MenuSignIn` in a `Suspense`) stay hidden for the same reason as finding 3. The bar's
«Entrar» shows at every width and «Criar conta» from 350 px, so a no-JS visitor can still sign
in; below 350 px «Criar conta» is only in the menu. Left for a follow-up, because the fix
touches the signed-in header path.

### Re-check after the fixes

Production build, seeded local database with cover rows for the five demo venues, Chromium:

| Screen | 390 × 844 | 1440 × 900 |
|---|---|---|
| `/` | 3,223 px (3,314 on `?novidades=ok`), no horizontal scroll, 0 under 44 px, 19 footer links with JS off | 0 under 44 px |
| `/` with all 8 verticals and a cross-listed venue | 3,335 px (3,426 on the return), pills scroll sideways, cards 422 px, «+6» on the cross-listed card | — |
| `/procurar` | no horizontal scroll, 0 under 44 px, menu sheet scrolls (also 667 × 375 and 844 × 390) | 0 under 44 px |
| `/termos`, `/cancelar/<token>` | no horizontal scroll, 0 under 44 px | same |

Budgets: every visitor route 177 KB gzipped (2 KB headroom, unchanged). LCP (CI script,
median of 3): `/` 1,809 and 1,813 ms; `/procurar` 1,958 and 1,961 ms; profile 2,402 and
2,397 ms (the profile is unchanged by this slice and sits where slice 74 left it).
