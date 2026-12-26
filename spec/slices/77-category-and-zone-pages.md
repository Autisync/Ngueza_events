# Slice 77 — category and zone landing pages (V6)

**Status:** in review.
**Migration:** none. Every fact the pages show is a count of rows a visitor may already read
under RLS, so no new function was needed (0072 stays free).
**Source:** the visitor UX plan, `spec/ux/visitors.md` §4.4 and §5 V6 (the "landing pages" part
of slice 60). Built on slice 74 (V2, design tokens and the shared components), which it does
not change, and on slice 43c (V1): the date question still goes to `/procurar`, whose truthful
empty state V1 built.
**Effort:** L.

**Changes for people:** every category with parceiros has its own page, and so does each
category in each município with parceiros: `/categorias/saloes-de-festas`,
`/categorias/saloes-de-festas/talatona`. A page says what it is (breadcrumbs, a heading, how
many parceiros, «a partir de» when the sample allows), invites a date, links to its
sub-categories and municípios, and lists the parceiros with the same card and the same
«Ver mais» as the search. The home page's category tiles open these pages. Nothing changes for
parceiros or administrators: a category or município an administrator opens gets its pages
with no code.

## The problem

- **Categories and zones existed only as query parameters.** `/procurar?categoria=<uuid>` is
  not a page anyone can link to, share or find from a search engine; the sitemap held the
  home page, the search, help and parceiro profiles, nothing in between. Someone typing
  «salão de festas Talatona» into Google could land on one profile at best.
- **No navigation by category.** The home rail sent every tile into the search form with a
  uuid; there was no place that said «these are the salões de festas we have, here is where
  they are».
- **A landing page is the easy place to lie.** «12 parceiros», «a partir de 350 000 Kz» and
  «disponível» are exactly the numbers a page could compute from what RLS happens to show, or
  from examples, or across units that cannot be compared (plan §2, principle 2; CLAUDE.md, "an
  empty result is not the same as no constraint").

## Decisions

1. **Routes: `app/categorias/[slug]/page.tsx` and `app/categorias/[slug]/[zona]/page.tsx`**,
   as the plan names them. No existing route moved. `[slug]` is `categories.slug` (unique).
   `[zona]` is a município (`level = 'municipality'`, the level `/procurar` filters by), keyed
   by `zoneKeys()` in `lib/landing-rules.ts`: the município created first keeps the bare slug
   («talatona»), and every later município with the same slug (location slugs are unique only
   under one parent, slice 55) is told apart by its province («talatona-benguela»); ties on
   `created_at` go to the lower id. So a URL already shared or indexed keeps answering for the
   same place when another province opens, and an earlier município never loses its key. A
   newcomer whose composite is taken too, or that has no province, gets no page rather than
   answer for the wrong place. Known limit: only active municípios are read (a visitor cannot
   read the others), so if the first «talatona» is closed, the next one inherits the bare
   slug; the old page had answered 404 since it closed. Provinces are not zone pages: the
   category page already covers all of them.
2. **Which pages exist.** An open category (`category_paths`, so a closed vertical stays
   invisible) or município that the visitor cannot see is a 404. An open one with nobody to
   list is a 307 to `/procurar?categoria=…[&zona=…]`, whose truthful empty state (V1) offers
   the quote request, the wider zone and the waitlist. So every active category with supply,
   headings (verticals) included, has a page, and no page is ever empty.
3. **One supply rule, search's, written as a set: `supplyCounts()` in `lib/landing.ts`.** A
   parceiro is under a category when its own category or the category of one of its active
   services is in `category_scope` (subtree plus cross-listed, 0049). It is in a município
   when it is located under it or one of its service areas (0051) is under or above it. Like
   `search()`, which inner-joins the listing's own category and location (a visitor reads only
   active ones), a listing whose own category is retired or whose own município or bairro is
   closed is not counted, and its price does not reach «a partir de». That is `search()`'s
   WHERE clause, as one pass over every category and município instead of one query per pair.
   The integration test asserts, for every open category, anywhere and in every município a
   visitor can reach (empty ones included), that the count equals what `search()` lists, in
   both directions, and again after closing a listing's bairro and retiring its category.
4. **Counts come from what a visitor may read.** Every query runs in `asVisitor`: RLS limits
   providers to `provider_is_public` (published, verified, owner active, not hidden by
   moderation), services to those of public listings, locations and categories to active
   ones. No booking row is read, and the page makes no claim about dates. A SECURITY DEFINER
   function would only have been needed to reveal something visitors cannot read; nothing
   here needs that. The test hides a listing through `content_hides` and shows it leaves the
   counts.
5. **Two numbers: `shown` and `real`.** `shown` counts what the listing shows, examples
   (0041, labelled «Exemplo» on the card) included, and decides whether the page and a zone
   or sub-category link exist. `real` leaves examples out and is the only number the page
   states («5 parceiros»), and the one that decides indexing and the sitemap. A page whose
   parceiros are all examples shows them and states no count.
6. **«a partir de» only from a real sample: `priceFloor()`.** The lowest stated price
   (`exact`, `from` or the low end of `range`; «sob consulta» is not a price) among active
   services in the category's scope, of real parceiros in the município, grouped by
   `price_units` row; the unit most parceiros use wins, and the line appears only when at
   least `PRICE_MIN_SAMPLE` (3) parceiros price in it. Prices in different units are never
   compared, and a unit without a label never shows. Rendered with `Price` (slice 74), so it
   reads «a partir de **950 000 Kz** / evento» like every other price. No average is shown at
   all (the plan allows one from a sample of 5; nothing asked for it yet).
7. **Indexing: `noindex, follow` below 3 real parceiros** (`INDEX_MIN_PARCEIROS`, plan V6
   "Risk"), and on every «Ver mais» page (`?depois=`), whose canonical is the first page. The
   first page is its own canonical.
8. **The sitemap lists exactly the indexable pages** (`landingSitemap()`): every category and
   (category, município) with at least 3 real parceiros. Empty combinations are never listed,
   which is the plan's rule; thin ones (1–2) are left out too, because a sitemap URL that
   answers `noindex` is a Search Console error and a wasted crawl. The sitemap is already
   rendered per request, so a page joins it the day its third parceiro is verified.
9. **Breadcrumbs with `BreadcrumbList` JSON-LD.** «NGUEZA › Eventos › Salões de festas ›
   Talatona»: the category's ancestry (`categoryAncestry()`, from `category_paths.parent_id`,
   now carried on `CategoryOption.parentId`), then the município. Every crumb links to its page;
   ancestors always have one, because a parent's scope holds its children's parceiros. The
   JSON-LD uses absolute URLs from `siteUrl()` and goes through `jsonForScript`, since crumb
   names are rows an administrator types. Structured data stays as slice 55 gates it: the
   landing page publishes only the breadcrumb, never a street or a parceiro's details; those
   remain the profile's, which already leaves examples out.
10. **The same results and pagination as the search.** The listing is `search({ categoryId,
    locationId, cursor })` and `SupplierCard` exactly as on V2's branch, keyset-paginated by
    the same cursor. `encodeCursor()`/`decodeCursor()` moved from `app/procurar/page.tsx` into
    `lib/search.ts` so both pages share them; a malformed cursor is a first page, never an
    error.
11. **No date on the landing page; it invites one.** «Escolha a data para ver quem está
    livre.» with a date field and «Ver quem está livre», a plain GET form to `/procurar` with
    the category and município as hidden fields. Who is free on a day is the search's
    question, answered by `resource_is_free` and, when nobody is, by V1's nearest free days.
    Keeping the date off these pages keeps them one stable URL per category and place.
12. **Links in.** The home page's category tiles open `/categorias/<slug>` when the category
    has parceiros (`categoryHref()`), and keep landing on the search's empty state when it has
    none, so every vertical stays marketed. Each landing page links to its sub-categories and
    municípios with parceiros (chips, one sideways row each, 44 px). The footer's «Categorias»
    and «Zonas» groups (plan §4.1) belong to V5's footer rebuild and are not here: a footer
    query would run on every page of the site, signed-in ones included.
13. **Zero client JavaScript.** Server components only (`Breadcrumbs`, `Chip`, `ChipRow`,
    `Price`, `Button`, `SupplierCard`). Both routes load exactly the chunk set of `/termos`,
    the shared base (181,528 bytes gzipped, measured). `scripts/check-js-budget.sh` now
    measures `/categorias/eventos` and `/categorias/saloes-de-festas/talatona` too. The new
    module (`app/categorias/landing.module.css`) and the pages are on the design-token guard's
    lists.
14. **Copy.** pt-PT (Angola), «parceiro» throughout. The meta description states the count
    without «verificados» (`landingDescription()`): the count is of listed parceiros, and
    «Verificado» is the badge's word, shown only with `verified_badge` (slice 54a). Titles are the row names («Salões de
    festas em Talatona · NGUEZA»); no category or place is named in code. The pure rules
    (`lib/landing-rules.ts`) are browser-safe and hold no secret, so they join the CI
    `pure=` list; `lib/landing.ts` imports `server-only`.

## Accepted trade-offs and what is not here

- **«O que perguntar» tips are not shown.** The plan shows them only where `category_tips`
  rows exist (slice 54). That table does not exist; `lib/event-tips.ts` is a code lookup by
  slug, which is not rows. When the table lands, the page reads it.
- **No province pages.** `/procurar` filters by município; a province-level page would
  duplicate the category page while NGUEZA is in one province.
- **A page view runs one set query over the category and its children** (supply counts),
  plus the price floor and the search page. The sitemap runs the same set query over every
  open category. Both are bounded by the number of public listings and walk the trees with
  the functions search already uses (`category_scope`, `location_ancestors`), but they have
  not been timed on a 100k fixture; none exists yet. If it is ever slow, cache the sitemap (it is crawled, not browsed).
- **Thin pages serve visitors but are not indexed**, so a category with two parceiros has a
  shareable URL that search engines are asked to skip until the third.
- **No footer links** (decision 12) and no search-page link to the landing page: the plan
  asks for neither in V6.
- **The LCP gate is noisy on a loaded host and CI's run decides.** Measured locally after the
  review fixes (production build, seeded database, Chrome for Testing, load average 5–18 from
  parallel agents), three runs of `check-lcp-budget.sh` on this branch each put a different
  page a little over or under 2,500 ms: `/` 1,971 / 1,960 / 2,547 ms, `/procurar` 2,483 /
  2,390 / 2,280 ms, `/fornecedor/salao-horizonte-talatona` 2,566 / 2,579 / 2,456 ms. The base
  branch (slice 74), built and measured in between, gave `/` 2,476, `/procurar` 2,252 and the
  profile 2,455 ms. This slice does not touch the profile page, its route JS is unchanged
  (177 KB on every measured route), and `/` changed only in its tiles' `href`; the swings
  are the host. The landing pages' LCP is a text heading or the first card's photo (eager,
  `fetchpriority=high`, as on `/procurar`).

## Rollout

- No migration, no environment variable, no secret. Deploy any time after slice 74.
- On deploy, the sitemap gains the indexable landing pages; nothing else is announced.
- No legal text, DNS or money is touched.

## What the owner must decide later

- Whether thin pages (1–2 parceiros) should be indexed after all, once real supply exists:
  one constant, `INDEX_MIN_PARCEIROS`.
- Whether a category description (`categories.description`, shown under the heading when an
  administrator writes one) should be written for each launch category, for search engines.

## Acceptance

- [x] Every active category with supply has a page at `/categorias/<slug>`, verticals included;
      an open category or município with nobody to list redirects to the search's empty state,
      and one a visitor cannot see is a 404.
- [x] Every (category, município) with supply has a page at `/categorias/<slug>/<zona>`;
      a município whose slug another province already holds gets «slug-província», the first
      one keeps its URL, and no key ever answers for the wrong place.
- [x] Pages are generated from rows: names, ancestry, sub-categories and municípios come from
      `categories` and `locations`; nothing is named in code.
- [x] Breadcrumbs «NGUEZA › vertical › category › município» link each level, and carry
      `BreadcrumbList` JSON-LD with absolute URLs, escaped for a `<script>`.
- [x] The fact line counts only real parceiros a visitor may read (RLS), never examples, and
      shows «a partir de» only from 3 priced parceiros in one unit, through `Price`.
- [x] The listing is the search's (`search()`, `SupplierCard` as on V2), keyset-paginated with
      «Ver mais» (`?depois=`), no OFFSET.
- [x] The page renders without a date and invites one; the form opens `/procurar` with the
      category, município and day.
- [x] `noindex, follow` below 3 real parceiros and on «Ver mais» pages; canonical is the
      first page.
- [x] The sitemap lists only pages with at least 3 real parceiros; empty combinations never.
- [x] The home page's category tiles with parceiros open their category page.
- [x] Route JS is the shared base only: both routes load the same chunks as `/termos`
      (181,528 bytes gzipped); `check-js-budget.sh` measures them.
- [x] Tests: unit (`tests/unit/landing-rules.test.ts`, 16), integration as a visitor
      (`tests/integration/landing.test.ts`, 17: counts equal search for every open category
      and reachable município in both directions, a closed bairro and a retired category under
      a public listing, service areas, examples, a moderation hide, the price floor,
      redirects, 404s, keyset pages that start after the cursor, the sitemap).
- [x] Checked by hand at 390 × 844 and 1440 × 900 against the seeded database (below).

## Hand check (25 Dec 2026, local dev server, `WITH_REFERENCE=1 WITH_DEMO=1` seed)

- **`/categorias/eventos` at 390 × 844:** breadcrumbs «NGUEZA › Eventos»; H1 «Eventos»;
  «5 parceiros · a partir de 950 000 Kz / evento»; the date block with its 48 px field and
  full-width «Ver quem está livre»; «Categorias» chips (Salões de festas, Casas de festas,
  Casas de praia, Salas de conferência; DJs, with nobody, absent) scrolling sideways inside
  their row; «Zonas» chips (Belas, Ingombota, Talatona, Viana); then the cards.
  `scrollWidth` = 390, no horizontal scroll; no interactive element under 44 × 44 px in the
  header or main; `robots` «index, follow»; canonical the page; BreadcrumbList with two items.
- **`/categorias/saloes-de-festas/talatona` at 390 × 844:** «NGUEZA › Eventos › Salões de
  festas › Talatona», H1 «Salões de festas em Talatona» on two lines, «1 parceiro» and no
  price (sample of one), «Todas as zonas · Talatona (current) · Viana», the Salão Horizonte
  card. `robots` «noindex, follow»; JSON-LD with four items; no horizontal scroll; nothing
  in main under 44 px. Choosing 15 Dec 2037 and «Ver quem está livre» opened `/procurar` filtered by
  Salões de festas, Talatona and the day, which said Salão Horizonte is taken and offered
  16, 17 and 18 Dec.
- **`/categorias/eventos` at 1440 × 900:** the same order in a 1200 px column, the date field
  and button on one line, three cards per row.
- **Exits:** `/categorias/djs` and `/categorias/saloes-de-festas/cacuaco` → 307 to the
  search's empty state; `/categorias/nao-existe` and `/categorias/eventos/luanda` → 404;
  `/categorias/eventos?depois=xyz` → the first page. `/sitemap.xml` lists
  `/categorias/eventos` only (the one seeded page with 3+ real parceiros). Home tiles for the
  four supplied categories link to their pages; the others still to `/procurar`.

## Re-check after the review fixes (25 Dec 2026, `next start` on the production build, same seed)

- The fixes change no layout: only the meta description and which rows are counted. Seeded
  pages state the same counts as before (the seed has no closed bairro or retired category
  under a public listing).
- `/categorias/eventos` at 390 × 844: same order as above, `scrollWidth` = 390, no element in
  the header or main under 44 × 44 px. At 1440 × 900: same layout, three cards per row,
  `scrollWidth` = 1440. Centro Kianda's card shows no «Verificado» badge while the count
  includes it, which is why the description no longer says «verificados».
- `/categorias/saloes-de-festas/talatona` at 390 × 844: `scrollWidth` = 390, nothing under
  44 px, BreadcrumbList with four items, `robots` «noindex, follow».
- `<meta name="description">`: «Eventos: 5 parceiros na NGUEZA. …» and «Salões de festas em
  Talatona: 1 parceiro na NGUEZA. …».
- Exits unchanged: `/categorias/djs` 307 to `/procurar?categoria=…`, `/categorias/nao-existe`
  and `/categorias/eventos/luanda` 404, `/categorias/eventos?depois=xyz` 200 (first page);
  the sitemap lists `/categorias/eventos` only.

## Review record

A code review (by reading only; its machine had no disk to run anything) raised six points.
Each was checked here against a seeded database; each fix has a test that fails without it
(shown by reverting the fix, or mutating the code, and running the test).

1. **Nothing was run by the review** (note). Re-run here: the whole gate set, the build, the
   route JS budget with the dynamic routes, the LCP budget (see trade-offs) and the hand check
   above.
2. **«1 parceiro verificados»** (minor, accepted). The description is now
   `landingDescription()`, which uses `parceirosLabel` and no adjective. Unit test: singular,
   plural and zero. Failed before (`landingDescription` did not exist; the old string read «1
   parceiro verificados»).
3. **«verificados» claimed for parceiros without the badge** (minor, accepted). The count is
   of listed parceiros (`verification_status = 'verified'`), and since slice 54a the
   «Verificado» word belongs to `verified_badge`. Rather than count a second number, the
   description drops the word; the fact line on the page never used it. Unit test: no
   «verificad» in any description. Seen on the page: Centro Kianda is counted and unbadged.
4. **Counts and «a partir de» included listings search cannot list** (minor, accepted).
   `supplyCounts`' `pub` and `priceFloor` now join the listing's own category and location as
   active, as search's inner joins do under RLS. Two integration tests move a public listing
   under a closed bairro, and another under a retired category that keeps an active service
   in an open one; both assert counts equal search in both directions, and the first that
   «a partir de» drops below its sample. Without the joins both fail («eventos / anywhere:
   expected 5 to be 4», and a floor of 950 000 Kz where none should show).
5. **A bare município URL stopped answering when a second province brought the same slug**
   (minor, accepted; the comment and decision 1 said the opposite of the code). `zoneKeys`
   now assigns keys in `created_at` order (ties by id): the first município keeps the bare
   slug, later ones get «slug-província», and an earlier key is never taken away. Unit tests
   for both input orders, the tie, a colliding composite and «never takes an earlier key»;
   all failed on the old code («expected 'talatona-luanda' to be 'talatona'»). Decision 1
   rewritten, with the one known limit (a closed first município's slug passes to the next).
6. **Two tests could not fail** (minor, accepted). The keyset test now asserts the cursor page
   is exactly search's page after the cursor and shares no card with the first page: with
   `cursor` dropped from `landingPage` it fails (5 cards where 3 were expected); the old test
   passed against that mutant. The count test now walks every open category, anywhere and in
   every reachable município, empty ones included, and fails if the counts leave a
   combination out: with Viana dropped from the zone counts it fails («expected 0 to be 1»);
   the old test passed against that mutant.

