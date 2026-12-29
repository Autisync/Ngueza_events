# Slice 78 — truthful search (V3)

**Status:** reviewed; findings fixed (see the review record).
**Migration:** `0083_nearest_free_days.sql` (first written as 0075; renumbered in review, see below): one new SECURITY DEFINER function,
`nearest_free_days(uuid[], date)`. No table, no column.
**Source:** `spec/ux/visitors.md` §4.3 (search) and §5 V3. This is the visitor half of pivot
slice 60, Search v2 (`spec/pivot/plan.md`, row 60: truthful «livres», zero-result help). The
rest of slice 60 is still open: `?q=` full text and trigram, unit-aware price, category facets,
`search_documents`, and the 390 px Playwright run. Slice 77 already shipped the landing pages.
Builds on slice 74 (V2: tokens, `Sheet`, `ChipRow`, `DateState`), slice 76 (V5:
`SupplierCard` v2) and slice 43c (V1: the empty state's first form, «Toda a Luanda»).

## The problem

1. **The answer was below the fold.** At 390 px the filter panel took about 550 px before the
   first result. The page had no H1 that repeated the question, and the title said «Procurar
   espaços», which is wrong for a DJ.
2. **A dated result said nothing about the date.** A venue was listed when *some* space was
   free, but the card did not say so, nor which space. A venue with a free 80-person room and
   a booked 400-person garden looked the same as one with both free.
3. **The empty state cost two queries**, and its «next free days» function (0071's
   `next_free_days`) was bounded by a count but not by a window. A fully booked calendar
   made it scan forward without limit.
4. **«Pessoas» showed «200» as a placeholder**, which reads as a value already filled in.
5. **There was no way to see only verified parceiros**, though slice 54a made the badge
   truthful.

## Decisions

### Database: `nearest_free_days(p_resource_ids uuid[], p_day date)` (0083)

- **It returns days only.** No booking, block or client row. It is SECURITY DEFINER because
  `anon` sees no bookings (CLAUDE.md, «an empty result is not the same as no constraint»).
  `tests/sql/78` asserts that anon, a signed-in client and the owner get the same answer.
- **It is bounded in the scan itself:** days after `p_day`, never before today in Luanda, at
  most `p_day + 60`, at most 3 results, at most the first 50 ids. The bound is also the cost
  bound. The test fails if the window is widened to 120 days or the limit is raised to 7
  (both mutations were tried).
- **A day is free when any of the spaces is free**, by `resource_is_free()` (0014) for the
  whole Luanda day. Only active spaces of venues that `provider_is_public()` allows count.
  A hidden listing, an inactive space or a suspended owner gets nothing.
- **Only days after the date asked**, as decided in slice 43c: a client asking for the 15th
  who sees the 12th has been offered a day they did not ask about.
- **`next_free_days` (0071) is kept.** The build before this one calls it, and migrations run
  before the deploy. It can be dropped after the deploy (owner actions).
- **`search_path = public, pg_temp`**, as #105 requires of every migration from 0072.

### `lib/search.ts`

- **Every matching space is answered for the date.** `search()` returns `spaces` (id, name,
  capacity, `free`) and `freeOnDate` (any space free). Spaces are in the profile's order
  (`sort_order`, then name). The answer is `resource_is_free()` for the whole day, never
  computed in TypeScript.
- **A dated search still lists a venue only when one of its matching spaces is free.** The
  date filter is kept, not turned into a label on every venue, because the product sentence
  asks who is *available*. The filter now sits after the per-space answers, so the card can say
  which space is free.
- **A venue with no active space is not listed in a dated search.** It cannot be free.
  Before, it slipped through the old `exists` filter only when it had none of the matching
  rows. The integration test deactivates Casa da Baía's space and checks it disappears.
- **The other filters narrow the spaces.** With «200 pessoas», a 30-person room is not listed
  under the venue.
- **«Verificados» is a filter** on `providers.verified_badge` (0068), not a sort, because the
  badge is a yes or no fact.
- **The cover, the other categories and the rating are read for the page's rows only**, after
  the sort and the limit. The rating is read before the limit only when it is the sort.
  This removed a subquery per space of every candidate (details under trade-offs).
- **The empty state is one statement.** `takenThatDay` wraps the undated search (at most 12
  rows) and `nearest_free_days` over those rows' spaces in one `with ... select`. The
  integration test spies on the pg client and asserts exactly one query that calls
  `nearest_free_days(`.

### `/procurar` (`app/procurar/page.tsx`, `search.module.css`)

- **The H1 repeats the question:** «Salões de festas em Talatona para 15 dez», «Parceiros em
  Belas» with no category, «Todos os parceiros» with neither. The year is shown only when it
  is not this year. The `<title>` leaves out the date, so a shared or indexed URL does not age.
  The names come from rows (`lib/search-copy.ts` has no category or zone name; a unit test
  checks this).
- **On a phone, one summary line plus «Alterar»** («Salões de festas · Talatona · 15 dez ·
  200 pessoas») replace the panel. The form is in a `popover` `Sheet` with one «Ver
  resultados» button, so Escape and the backdrop close it natively. It is a plain GET form,
  so it submits without JavaScript. **From 980 px the same form sits inline** as a white card
  on the blue band (`Sheet inlineWide`). There is no summary line there, because the form
  itself is the summary.
- **Sort chips are links:** Recomendados, Mais avaliados, Preço, and a «Verificados» toggle.
  All are 44 px and scroll horizontally in a `ChipRow`. The chosen sort is carried by a hidden
  input when the form is submitted.
- **«Pessoas» and «Orçamento» lose their placeholders** and gain hints («ex.: 200»,
  «ex.: 500.000») tied with `aria-describedby`. «Mais filtros» is a 44 px `<details>`
  summary, open when a budget or an amenity is in use.
- **Every dated card has a `DateState`.** A venue card says «Livre a dom., 20 dez» (or
  «Ocupado»). When the venue has two or more spaces that answer, each is listed with its
  capacity and its own «Livre» or «Ocupado», free first, at most 3 plus «e mais N espaços».
  With one space, the card's line already says it all. A service card says **«Por
  confirmar»** (new `ask` kind, neutral grey): service availability is a time window with a
  concurrency limit, which the parceiro confirms when answering the request.
- **The count tells what was counted:** «3 espaços livres» when every result is a dated
  venue, «12+ parceiros» otherwise. «Every result» is read from the hits, not from the
  category's default type (review finding 1).
- **The empty state when only the date excludes results:** «Ocupado a ter., 15 dez», the
  venues that are taken (at most 3 names, never demo listings), the nearest free days as
  buttons that rerun the search for that day, then «Alargar a toda a Luanda» and «Pedir
  orçamento», all buttons. With no free day within 60 days it says «Nenhum dia livre nos 60
  dias seguintes.» and «Pedir orçamento» becomes the primary action. The «nothing matches
  at all» state is unchanged from slice 43c.
- **«Ver mais» is unchanged:** keyset `?depois=`, never OFFSET. The cursor now goes through
  slice 77's `encodeCursor` / `decodeCursor` in `lib/search.ts`. It also carries
  `verificados`.
- **No client JavaScript.** `popover`, `<details>` and links only. The `/procurar` route sends
  181,498 gzipped bytes against 181,496 on the base build (2 bytes, the RSC payload), and the
  budget script reports 177 KB for both.

## Accepted trade-offs

- **Scale.** There is no 100k fixture. On a local 5,000-venue fixture (2 spaces each, every
  third blocked in mid-December 2037), measured with EXPLAIN ANALYZE:

  | Statement | Base | This slice, first cut | This slice, shipped |
  |---|---|---|---|
  | Undated | 503 / 489 / 619 ms | 508 / 503 / 913 ms | 418 / 386 ms |
  | Dated | 528 / 539 / 546 ms | 691 / 680 ms | 492 / 473 ms |

  The first cut added about 150 ms to a dated search (the window sort and the per-space JSON
  over every candidate). Moving the cover, categories and rating after the limit more than
  paid for it. The remaining cost is the existing search's: every candidate is read and
  filtered before the limit. That belongs to slice 60 (`search_documents`).
  On the seeded database, the empty-state lookup went from 2 queries (p50 8.4 ms, p95 13.7 ms)
  to 1 query (p50 8.0 ms, p95 8.9 ms), n = 40, on a loaded laptop.
- **Example listings can hide the «taken» message.** When a real venue is taken and a
  demo venue is free, the page lists the demo venue and does not say the real one is taken.
  The empty state only appears when nothing is listed. This is open question 2.
- **`next_free_days` stays in the schema** until it is dropped after the deploy.
- **A dated venue card with one space** shows no space list, only its line.

## Rollout

1. Apply `0083` on the live database **before** the deploy
   (`./scripts/apply-migrations-from.sh 0083 0083`). The build already live does not call
   the new function, so applying early is safe. `scripts/live-migration-status.sh` reports it (the function exists, is SECURITY DEFINER
   with pg_temp in its search_path, and `anon` may execute it).
2. Deploy.
3. After the deploy, a later migration may `drop function next_free_days(uuid[], date, int)`.
   Nothing in this build calls it.

## Acceptance

- [x] At 390 px the first result card starts above 844 px (313.6 px with a date, 457 px at
      1440).
- [x] With a date set, every venue card shows «Livre» or «Ocupado» from the database. The
      integration test checks every hit and every space against `resource_is_free()` on three
      dates, including a block that runs into the next day.
- [x] Without JavaScript, the filters submit: the HTML has `<form action="/procurar"
      method="get">`, `popover`, and `popovertarget` controls, and a submit adds `pessoas=200`
      to the URL.
- [x] The empty state offers 3 days that are actually free, proven by `tests/sql/78`, which
      checks every day offered against the bookings, as the system.
- [x] Anon sees only the public fact: no booking rows, the same days as a client and the
      owner (`tests/sql/78`, `06_function_grants` allowlist).
- [x] Bounded to 60 days and 3 results, in the database.
- [x] 0 KB client JavaScript; route budget 177 KB of 180 KB, unchanged.
- [x] At most one extra query per search, timed (above).
- [x] Keyset «Ver mais» only; the OFFSET grep is clean. The dated keyset paging is tested.
- [x] Copy in pt-PT with «parceiro»; no category or zone name in code.
- [x] LCP `/procurar` 1,863 ms median (budget 2,500), against 1,823 to 2,387 ms on the base
      build on the same machine.

## Hand check (25–26 Dec 2026)

Production build (`next start`) against a local database with the reference catalogue, the
demo listings and photo rows. Images came from a local stand-in, which the browser pane
blocked, so the 3:2 frames show empty. That is cosmetic.

| Width | URL | Checked |
|---|---|---|
| 390×844 | `/procurar?data=2037-12-20` | H1 «Todos os parceiros para 20 dez 2037»; summary and «Alterar»; 4 chips at 44 px; first card at 313.6 px; no horizontal scroll; Centro Kianda lists Sala A · até 80 Livre and Sala B · até 30 Livre |
| 390×844 | same, «Alterar» | sheet opens (`:popover-open`), all fields, «ex.: 200» hint, «Mais filtros», «Ver resultados»; submitting 200 people gives `pessoas=200` and «200 pessoas» in the summary |
| 390×844 | `?zona=belas&data=2037-12-20` | Quinta das Palmeiras: «Livre a dom., 20 dez 2037», Área Coberta · até 180 Livre, Jardim · até 400 Ocupado (danger colour); a service card «Por confirmar»; no interactive element under 44 px in `main`; re-checked after merging main |
| 390×844 | `?categoria=saloes-de-festas&zona=talatona&data=2037-12-15&verificados=1` | «Ocupado a ter., 15 dez 2037», «Sem disponibilidade nesse dia: Salão Horizonte.», qua. 16 / qui. 17 / sex. 18 dez, «Alargar a toda a Luanda», «Pedir orçamento» |
| 1440×900 | `?categoria=saloes-de-festas&data=2037-12-20` | inline white filter card on the band, no «Alterar»; H1 «Salões de festas para 20 dez 2037»; 3-column grid; first card at 457 px; no horizontal scroll; re-checked after merging main |
| 1440×900 | the empty state above | same content, filter card inline |

The ChipCheck amenity checkboxes measure 13 px, but their labels, which take the tap, are 44 px.

## Review record (29 Dec 2026)

Adversarial review against this spec and CLAUDE.md, after merging `origin/main` (slice 73's
browser suite, #106). Checked: search results and availability (only `resource_is_free` and
`nearest_free_days` decide; no OFFSET; categories and zones are rows), RLS and grants, pt-PT
copy, tokens, 44 px targets and accessibility, and the route budget from the imports (no build).

| # | Severity | Finding | Fix | Test that failed before |
|---|---|---|---|---|
| 1 | Medium | The count read «N espaços livres» from the category's default type, not from the hits. A venue category also lists services cross-listed under it (`category_scope`, 0049), whose cards say «Por confirmar»; the count still called them free spaces, against this spec's «when every result is a dated venue». | `resultCount` takes each hit's supplier type; «espaços»/«livres» only when every hit is a venue in a venue category. | `tests/unit/search-copy.test.ts` «never counts a service as a free space, even in a venue category» |
| 2 | Low | The migration was numbered 0075, below 0081 and 0082, already applied live. An out-of-order file is easy to miss with `apply-migrations-from.sh`, and the repo rule numbers every new migration above the last. | Renamed to `0083_nearest_free_days.sql` (0083 is free on main and on every open PR); the probe in `live-migration-status.sh` moved after 0082 and now also checks SECURITY DEFINER, pg_temp in the search_path and anon's EXECUTE. `spec/schema.sql` regenerated. | Process finding; the pg_temp CI step and `tests/sql/78` pass on the renamed file. |
| 3 | Low | The empty state said «… e outros» whenever the undated lookup had a 13th row, though that row may be an example listing or a venue with no space, neither of which is «taken». | `takenNames` (pure, `lib/search-copy.ts`): «e outros» from the extra row only when it is a real venue with a space. | `tests/unit/search-copy.test.ts` «says «e outros» for the extra row only when it is a taken venue too» |

Looked at and not changed:

- **Example listings show «Livre» on a dated card and count in «N espaços livres».** The card
  carries the «Exemplo» pill, and the profile calendar of an example also reads «livre»
  without a link, so this is the same rule. Whether examples should be in a dated search at all
  is open question 2.
- **`role="dialog"` stays on the filter panel from 980 px**, where it is an inline card. Without
  JavaScript the role cannot follow the media query, and a popover named by `aria-labelledby`
  needs a role. Screen readers announce «diálogo» once; nothing is trapped.
- **«Ver mais espaços» and the empty state's noun** still follow the category's type, as before
  this slice.
- **A «Ver mais» page that comes back empty** shows the «Ainda não temos parceiros aqui» state.
  This was so before this slice.
- Availability: every per-space answer and every free day comes from `resource_is_free` /
  `nearest_free_days`; nothing is computed in TypeScript. `nearest_free_days` is bounded in the
  scan (60 days, 3 days, 50 ids), returns days only, and is granted to anon and authenticated
  with EXECUTE revoked from public.
- No OFFSET; the keyset cursor carries `verificados`. No category or zone name in code.
- No `use client` in any changed file; the page imports only server modules and the pure
  `lib/search-copy.ts` / `lib/date-state.ts`, so the route budget is unchanged (no build run).
- Tokens: `node scripts/check-design-tokens.mjs` clean; `.ask` uses `--cor-fundo-alt` and
  `--cor-texto-2`, no new hue.
- `tests/e2e/visitors.e2e.ts` (#92): its /procurar expectations («Salão Horizonte», «Sem
  disponibilidade nesse dia: Salão Horizonte», «Ainda não temos parceiros aqui») match the
  merged markup; no selector needed changing. The suite was not run here (no build).
