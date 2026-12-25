# Slice 74 — design tokens and the visitor screens on them (V2, first PR of two)

**Status:** in review.
**Migration:** none.
**Source:** the visitor UX plan, copied verbatim to `spec/ux/visitors.md`
(§1 principles, §2 audit, §3 design system, §4 screens, §5 V2, §6 budgets,
§8 risks). Builds on slice 43c (V1, merged), which it does not undo.
**Second PR (not this one):** the signed-in and dashboard modules (`/conta`,
`/painel`, `/admin`, reservas, projectos, mensagens, notificações) move onto
the same tokens, the retired names are deleted, and the guard's module list
grows to cover them. Until then those screens change only where a shared
token changes them on its own (listed below).
**Effort:** M.

**Changes for people:** visitors see one calmer, consistent look. One type
scale, one set of corners and shadows, solid blue bands where gradients
were, primary buttons in one blue, links a shade darker so they read on the
light-blue blocks, and every tap target at least 44 px. Layouts are the
same. Prices on result cards read «a partir de 950 000 Kz / evento» where
they read «desde». Nothing changes for parceiros or administrators beyond
the small inherited changes listed under "What the signed-in screens get".

## The problem

- **No design system, only habits.** Before this slice, the modules it
  converts held 38 different `font-size` values, 12 radii (2, 4, 6, 8, 9,
  10, 12, 16, 18, 999 px, 50 % and `--raio`), 10 different shadows and 27
  hex or `rgba()` literals. The pages added inline `style={{}}` props on
  top. Each new screen added its own near-copy. The plan's §2 audit lists
  the drift.
- **Two primaries.** Some buttons were `--azul-700`, others `--azul-500`,
  the links `--azul-500`. `--azul-500` on `--azul-050` is 4.23:1, under AA,
  and links sit on that ground in the empty states and the help page.
- **Gradients everywhere.** Header strip, hero, parceiro pitch, avatar,
  no-photo tile and card ground were gradients. The brand is blue and
  white. Gradients made the bands look busier than the content and cost
  raster time on cheap phones.
- **Targets under 44 px** on visitor routes: footer links (17 px rows),
  the calendar month arrows (36 px), «Ver todos» and the legal nav links
  (a line of text each).
- **The shared components V3–V7 need do not exist.** Each slice would
  build its own button, chip, price line and date state. The plan (§3.8)
  names them once so they are built once.
- **Nothing stops the drift returning.** No CI check looks at CSS.

## Decisions

1. **Tokens are CSS custom properties in `app/globals.css`, named in
   Portuguese** (`--azul-*`, `--cor-*`, `--texto-*`, `--espaco-*`,
   `--raio-*`, `--elev-*`, `--duracao-*`). The existing names (`--azul-700`,
   `--tinta`, `--linha`, `--bom`) are Portuguese. Mixing languages inside
   one stylesheet would be worse than the exception to "identifiers in
   English". The plan (§3, "Naming") asks the reviewer to confirm it.
2. **Two layers: a ramp, then roles.** Modules never name a ramp step
   (`--azul-600`). They name a role (`--cor-accao`, `--cor-faixa`,
   `--cor-texto-3`), so a role can move along the ramp in one place. The
   ramp gains `--azul-950` (`#031d36`) for the darkest band and puts
   `--azul-400` back in order.
3. **One action colour: `--cor-accao` = `--azul-600`**, white text 5.84:1.
   It also turns `--azul-700` on hover and `--azul-800` when pressed.
   Links use it too (was `--azul-500`): 5.84:1 on white, 5.42:1 on
   `--azul-050`. Green (`--bom`) is never an action fill; it is a state
   colour only, as are amber and red.
4. **Two band roles.** `--cor-banda` (950) is the footer, the parceiro
   pitch and the trust band. `--cor-faixa` (800) is the head of a page:
   the hero, the search bar, the profile header, help, the waitlist. A
   page-head band under the white header reads as the page's own; the
   darker band closes the page.
5. **Translucent roles are composited before their contrast is computed.**
   `--cor-veu` (`rgb(3 29 54 / .72)`, text over a photo) is checked over a
   white photo, the worst case. `--cor-fundo-inv` (seals on a band) is
   checked over `--cor-faixa`.
6. **Type: eight steps, system fonts only.** `--texto-xs` .75 rem to
   `--texto-3xl` `clamp(2rem, 1.5rem + 2.4vw, 3.25rem)`, each with its line
   height. Pages with a page-head band (home, profile, help, waitlist) take
   a 3xl title. Utility pages (sign-in, sign-up, 404, legal, confirmations,
   report) take 2xl. Section headings are 2xl. Numbers that line up
   (prices, dates, counters) use `font-variant-numeric: var(--texto-num)`
   (tabular). Monospace is a token, `--fonte-mono`, for codes and
   references only. No visitor module uses it.
7. **Spacing on a 4 px base**, nine steps. `--margem` is the page gutter
   (16 px, 24 px from 860 px). `--largura-max` is 1200 px. The container
   was 1080 px, so wide screens gain 120 px of content width; the plan's
   layouts assume 1200.
8. **Three radii plus pill** (8 / 12 / 20 / 999) **and three elevations**:
   `--elev-0`, a hairline ring; `--elev-1`, cards on hover and the sticky
   bar; `--elev-2`, the floating search card and the menu. Rings that were
   drawn with `box-shadow` (picked calendar day, focus inside inputs)
   become `outline` or `border`. A shadow is not a border, and the guard
   then allows only real elevations.
9. **No decorative gradient.** Bands, the hero, the no-photo tile, the
   avatar and the card ground are solid. Two gradients stay, both
   functional: the veil under a photo caption (plan §3.5) and the Rail's
   edge mask (the scroll cue).
10. **Icons in one file, `app/icons.tsx`** (merging `CategoryIcon.tsx` and
    the `Icon` that lived in `SiteHeader.tsx`). One stroke, 1.75, and two
    named sizes: `ICON_INLINE` 20 and `ICON_NAV` 24. `Icon`'s default stays
    18 so the dashboards do not shift before their PR.
11. **Motion is CSS only.** `--duracao-1` 150 ms and `--duracao-2` 220 ms,
    one ease-out. Buttons press to 0.98. Cross-document View Transitions
    (`@view-transition { navigation: auto }`) cross-fade a calendar month or
    a search refinement in supporting browsers, with no JavaScript. All of
    it is off under `prefers-reduced-motion`. The waitlist no longer fades
    its heading in from opacity 0: that held its LCP text back.
12. **The shared components are server components with no client
    JavaScript** (catalogue below). Each comes with its module on the
    tokens and a unit test that renders it to the HTML a phone receives and
    asserts there is no event-handler attribute.
13. **CI guard, scoped and growable: `scripts/check-design-tokens.mjs`.**
    It checks the converted modules (`MODULES`) and the pages that draw
    them (`PAGES`). A module may not hold a colour literal, a font size
    outside the scale, a radius or shadow outside the tokens, a non-system
    font, or its own custom property. A page may not use an inline
    `fontSize`, `borderRadius`, `boxShadow`, `fontFamily` or quoted hex.
    The guard counts the distinct sizes, radii and shadows across all
    modules against the limits (10 / 4 / 3). It also resolves every text
    and ground pair the tokens define (`PAIRS`, 35 of them) through the
    ramp and fails under 4.5:1. The second PR widens `MODULES` and
    `PAGES`; nothing else changes.
14. **The second PR moves the dashboards.** Their modules still read the
    retired names (`--raio`, `--sombra`, `--dash-fundo`, `--dash-linha`,
    `--dash-sombra`), kept at the bottom of `:root` under a comment that
    says so. `--dash-sombra` is now `var(--elev-1)`, the same value.
15. **Copy is left alone except where the design changes it.** The visible
    copy change is «desde» → «a partir de» on result cards, which the
    plan's `Price` specifies. PR #87 (the «parceiro» copy, slice 43b) merged
    while this branch was open. It is merged in, and where both rewrote a
    line, 43b's wording is kept on this branch's markup.

## The component catalogue (V3–V7 build on these)

All live in `app/ui/` unless noted. None has `'use client'`. Import them
rather than restyling a `<button>`.

| Component | File | Use |
|---|---|---|
| `Button`, `buttonClass()` | `app/ui/Button.tsx` | Variants `primary` (action fill), `secondary` (outline), `quiet` (text), `destructive` (`--cor-perigo`), `onBand` (white on a dark band). An `<a>` when given `href`, otherwise `<button type="submit">`. `block` is full width. Min height 48 px. `buttonClass()` gives the same classes to an element that must stay itself (a `tel:` link, a WhatsApp link). |
| `Chip`, `ChipCheck`, `ChipRow` | `app/ui/Chip.tsx` | 44 px. `Chip` is a link chip (`selected` sets `aria-current`). `ChipCheck` is a real checkbox that submits with its form. `ChipRow` is one horizontal row with scroll snap, never wrapped, named by `label` (`role="group"`). For V3's sort row and filters. |
| `Price` | `app/ui/Price.tsx` | Takes the `PublicPrice` from `lib/money.ts` plus the unit label (from the `price_units` row) and an optional minimum. Renders «a partir de **950 000 Kz** / evento · mín. 50» in tabular figures, or «Sob consulta». Text comes from `priceParts()` / `priceText()` in `lib/money.ts`, one formatter for the whole app. The painel's «1 800 000,00 Kz» moves to it in the second PR. |
| `DateState` | `app/ui/DateState.tsx` | Icon plus words in the state colour: «Livre a ter., 15 dez» / «Ocupado a …». Never a bare dot. The year appears only when it is not this year in Luanda. The words come from `lib/date-state.ts` (browser-safe). The state itself must come from the database (`resource_is_free` and friends), never from application code. `compact` for cards. |
| `Sheet` | `app/ui/Sheet.tsx` | Bottom sheet on the HTML `popover` attribute: trigger, close button, Escape and tap outside, all native. It slides up with `@starting-style`. Where `popover` is unsupported, the content renders inline and the trigger hides, which is today's behaviour. For V3's filter summary. |
| `Rail` | `app/ui/Rail.tsx` | Section with a 2xl heading, an optional 44 px «Ver todos», and a scroll-snap track where the next card peeks at 15 %, with an edge mask as the scroll cue. `narrow` gives 96 px columns (category thumbnails). Each child becomes a list item. Used now by the home page's categories. |
| `Breadcrumbs` | `app/ui/Breadcrumbs.tsx` | `nav aria-label="Caminho"`, an ordered list; the last crumb is `aria-current="page"` and not a link. For V6's category and zone pages. |
| `EmptyState` v2 | `app/EmptyState.tsx` | `actions` is rows of `{ href, label, primary }`, drawn as `Button`s, a row per group. Search's empty states use it: free days first, then «Alargar a toda a Luanda», «Pedir orçamento», the waitlist. |
| `Icon`, `CategoryIcon`, `CategoryThumb`, `ICON_*` | `app/icons.tsx` | One stroke, two sizes, the glyph set including `close` and `chevron`. |

Not built here, by the plan's stage order: `SupplierCard` v2 (§4.2, V5/V7),
the category 4:5 variant and the photo's dominant colour (V7), the
two-column profile (V4).

## What the signed-in screens get automatically (until the second PR)

The dashboard modules were not edited. They change only where a shared
token or shared file changes them:

- **Links** everywhere are `--azul-600` (were `--azul-500`): a shade
  darker, and AA on the light-blue grounds.
- **Category icons** in the admin, the painel and the projectos are drawn
  at stroke 1.75 (was 1.5), from `app/icons.tsx`.
- **The footer** (shared with signed-in pages) sits on `--azul-950` with
  44 px link rows.
- **Sign-in and sign-up inside the dashboard shell** keep their
  `:global(.ngz-dash)` override.
- Everything else (radii, shadows, the dashboard ground, monospace in
  reservas `.history`, painel and admin `.audit`, the `<code>` on
  `/conta/seguranca`) is untouched and is the second PR's work.

## Accepted trade-offs

- **The token names are Portuguese**, an exception to "identifiers in
  English", for consistency with the names already in use (decision 1).
  Needs the reviewer's yes.
- **A small step ahead of V5:** footer rows at 44 px on the darkest band,
  and the container at 1200 px. Both come straight from the plan. They
  are here because the hand check's 44 px rule would otherwise fail on
  every page's footer.
- **The profile's sticky bar still reads «Desde 1 800 000 Kz»** and its
  booking copy is 43b's. V4 rebuilds that panel on `Price`. Changing it
  here would collide with V4 for nothing.
- **`Icon` keeps an 18 px default** for the dashboards, so the shared file
  carries one off-scale size until the second PR.
- **The guard reads CSS with regular expressions**, not a parser. It is
  strict on purpose (it rejects a radius it cannot prove is a token), and
  it strips comments first. A false positive is fixed by using the token,
  never by an exemption list.
- **Simulated LCP on `/procurar` and the profile is higher, observed LCP
  is not** (see "Performance"). The gate passes on every page with
  headroom, but less than before on the profile.

## Performance

Measured on the same machine, built from `origin/main` (c4adc4e) and from
this branch, against the same seeded database, Lighthouse's mobile profile.

- **JavaScript: 0 KB added.** Exact gzipped bytes per route went down
  slightly, by 29–66 bytes (`/` 181 526 → 181 497; profile 181 996 →
  181 967; waitlist 182 338 → 182 272). `check-js-budget.sh`: every route
  passes at 177 KB with 2 KB headroom, as before.
- **CSS: +810 bytes gzipped in total** (20 759 → 21 569, all `.css`
  chunks; budget +5 KB). **Per route it is smaller:** `/`, `/procurar`,
  the profile, `/entrar`, `/criar-conta` and the 404 each load 8 248
  bytes of CSS (were 10 623–15 048), help 9 302 (was 11 419), the
  waitlist 9 716 (was 12 236). Only the legal pages load more, 18 036 (was
  12 979). The legal shell now shares its chunk with the other visitor
  modules.
- **LCP:** observed LCP and FCP are the same or better. Five alternating
  runs per page gave these medians, base against this branch: `/` 158 ms
  vs 152 ms; the profile 317 ms vs 173 ms. On `/procurar` it is
  inconclusive: base 136–192 ms, this branch 183–520 ms over four runs
  each. The document's time to first byte varied from 35 to 600 ms on
  both builds in the same session (measured with curl, same seeded
  database), and the branch's two slow runs had late documents. Main-thread
  work before the first frame was the same in the traces: parse 24/25 ms,
  style 12.4/12.9 ms, layout 5.0/5.2 ms. LCP is a text element on every
  page. The simulated figure the gate reads moved:
  `/` 1 821 → 1 882 ms, `/procurar` 1 815 → 2 235–2 371 ms, the profile
  1 959 → 2 387–2 395 ms. The branch's gate run on its final build passed
  all three: 1 808, 2 252, 2 386 ms against 2 500.

  **Why:** traces show the first frame's layout is cheaper on this branch
  (the profile's layout 37.5 → 25.5 ms). So the main thread is free sooner,
  and Next's async chunks start evaluating before the compositor presents
  that frame. Lighthouse's simulation (Lantern) then counts that script
  evaluation, ×4 for the CPU throttle, as work before LCP: about +420 ms.
  In base the frame was presented a few milliseconds before the large chunk
  started, so it was not counted (base's profile also hit 2 555 and
  2 664 ms on some runs). Removing the view transition, every shadow or
  every radius from the built CSS left it unchanged. It is a race between
  frame presentation and async script start, not added work. Owner and
  reviewer should know the profile's simulated headroom is now about
  100 ms. V4, which rebuilds the profile, should watch it.

## Rollout

No migration, no data change, no new environment variable, no new
third-party script, no new client chunk. Deploying is the usual build. A
revert is a plain revert of the PR. Merging #87 first (done) left this
branch's conflicts trivial. The second design PR depends on this one.

## Acceptance

- [x] Tokens in `app/globals.css`: the blue ramp and colour roles (§3.1),
      type scale (§3.2), spacing (§3.3), radius and elevation (§3.4),
      photo veil (§3.5), icon sizes and stroke (§3.6), CSS-only motion
      (§3.7).
- [x] Every visitor module on the tokens: `site.module.css` (header and
      footer), home `page.module.css`, `supplier-card.module.css`,
      `empty-state.module.css`, `procurar/search.module.css`,
      `fornecedor/[slug]/provider.module.css`, `auth.module.css`
      (entrar, criar-conta, 404), `lista-de-espera/page.module.css`,
      `ajuda/ajuda.module.css`, `shared.module.css` (legal shell,
      confirmations), `denunciar/denunciar.module.css`, and the seven
      `app/ui/*.module.css`.
- [x] Layouts unchanged (V4/V5 change layout).
- [x] At most 10 distinct `font-size` values outside `globals.css` in the
      converted modules: **7**. At most 4 radii: **4**. At most 3
      shadows: **2**.
- [x] No hex (or `rgb()`/`hsl()`) literal in the converted modules, and no
      inline font size, radius, shadow, font or hex in the pages that draw
      them. CI step "Visitor modules stay on the design tokens", scoped to
      `MODULES` / `PAGES` in `scripts/check-design-tokens.mjs`, so it can
      widen.
- [x] Primary buttons use `--cor-accao` (`Button`, the search buttons,
      sign-in/up, waitlist, help, report, the profile's booking button);
      the unit test asserts the action role is blue, not `--bom`.
- [x] Contrast ≥ 4.5:1 on every text/fill pair: **computed** for 35 pairs
      by the guard (lowest 4.75:1, `--cor-erro` on `--cor-erro-fundo`), and
      **checked with axe** (Lighthouse accessibility, mobile and desktop)
      on 17 visitor routes: score 100, no failing audit, on every one.
- [x] No monospace on visitor screens (the guard rejects any non-system
      `font-family` in the converted modules).
- [x] The §3.8 components as server components with no client JS:
      `Button`, `Chip`/`ChipRow`, `Price`, `DateState`, `Sheet`, `Rail`,
      `Breadcrumbs`, `EmptyState` v2. Named and documented above for
      V3–V7.
- [x] CSS grows by at most 5 KB gzipped in total: **+0.8 KB**.
- [x] 0 KB client JS added (per-route bytes measured, slightly smaller).
- [x] The plan copied verbatim to `spec/ux/visitors.md` and referenced
      here.
- [x] Dashboard modules: only the inherited changes listed above; the
      second PR moves them.
- [x] Tests: unit for the pure helpers (`tests/unit/date-state.test.ts`,
      `priceParts` in `tests/unit/money.test.ts`, heading anchors in
      `tests/unit/legal-markdown.test.ts`), the guard itself and the real
      tree (`tests/unit/design-tokens.test.ts`), and every component's
      HTML (`tests/unit/ui-components.test.ts`). No new lib query and no
      SQL, so no new integration or SQL test; both suites pass unchanged.

## Hand check at 390px (and 1440)

25 December 2026, on a production build (`next start`) against a fresh
local database with migrations, reference and demo data. At 390×844 and
1440×900 in the browser pane. A script measured `scrollWidth` against the
viewport and every visible link, button, input, select and summary under
44 px. It skips links inside running text, checkboxes and radios, whose
labels are the target.

- **No horizontal scroll at 390** on `/`, `/procurar` (results),
  `/procurar?categoria=saloes-de-festas&zona=talatona&data=2037-12-15`
  (a taken date), `/procurar?categoria=djs&zona=viana` (no match),
  `/fornecedor/salao-horizonte-talatona` (with and without a picked
  December 2037 day), `/entrar?next=/registar-negocio`, `/criar-conta`,
  `/lista-de-espera`, `/ajuda`, `/termos` and the 404: `scrollWidth` 390
  on each.
- **Targets ≥ 44 px** on all of them. Found and fixed during the check:
  the search form's date and number inputs were 52–54 px against 48 px
  selects, now all 48. «Voltar ao início» on the 404 was a 17 px line,
  now a 44 px row. The «Parceiro verificado» seal on the profile draws
  32 px and takes 44 px taps through a `::after` hit area; the script
  reports its drawn box.
- **Home at 390:** solid page-head band, 3xl title, the search card
  (48 px fields, the «Procurar» action fill), categories in a `Rail` with
  the next thumbnail peeking, the parceiro pitch on the dark band with a
  white `onBand` button, the footer's 44 px rows.
- **Taken date:** «Ocupado a 15 dez 2037», the three next free days as
  primary buttons, then «Alargar a toda a Luanda» and «Pedir orçamento»
  as outlined buttons, each on its own row.
- **Profile at 390:** solid no-photo tile, band header with the 3xl name
  and seals, the calendar with 44 px month arrows and free days in the
  state colour, the sticky bar's action button.
- **1440:** the same pages fill the 1200 px container, the search band
  lays out in one row, result cards three across, the profile one column
  as today. Nothing overflows.
- **axe** (Lighthouse accessibility, mobile and desktop presets): 100 on
  `/`, `/procurar` (three states), both profile states,
  `/entrar?next=…`, `/criar-conta`, `/ajuda`, `/lista-de-espera`,
  `/termos`, `/privacidade`, the 404 and the report form.

There is still no end-to-end browser suite (slice 73 builds it). These
screens were checked by hand as above.
