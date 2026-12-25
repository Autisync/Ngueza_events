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
token or file changes them, or where they import a visitor module this PR
converted (all listed below).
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
    tokens and a unit test that renders it to the HTML a phone receives.
    Rendered HTML alone cannot prove "no JavaScript", because
    `renderToStaticMarkup` drops event handlers without a trace. So the test
    first walks the element tree the component returns, calling each nested
    function component as the server would, and fails on any `on*` prop
    that holds a function. A source check per file also fails on a
    `'use client'` directive, a hook or an `on…={…}` prop.
13. **CI guard, scoped and growable: `scripts/check-design-tokens.mjs`.**
    It checks the converted modules (`MODULES`) and the pages that draw
    them (`PAGES`). A module may not hold:
    - a colour literal: hex, any colour function (`rgb()`, `hsl()`,
      `oklch()`, `color-mix()` and the rest), or a named colour such as
      `white` or `navy`. Strings, `url()` and mask images, which paint
      only alpha, are left out;
    - a ramp step or a retired name (`--azul-600`, `--tinta`, `--raio`,
      `--fonte-mono`): a module names a role;
    - a font size outside the scale, or the `font:` shorthand except
      `font: inherit` (it would carry a size and a family past the
      checks);
    - a radius outside the four tokens, on any radius property, logical
      ones included;
    - a shadow outside the elevations, a `text-shadow` or a
      `drop-shadow()` filter;
    - a non-system font, or its own custom property.

    Where one rule sets both a text colour and a ground, the pair must be
    one of `PAIRS`, so its contrast is computed. The primary actions
    (`PRIMARY_ACTIONS`, nine selectors) must be filled with
    `--cor-accao`. A page may not have any inline `style` or quoted hex.
    The guard counts the distinct sizes, radii and shadows across all
    modules against the limits (10 / 4 / 3). It also resolves every text
    and ground pair (`PAIRS`, 38 of them) through the ramp and fails under
    4.5:1. The second PR widens `MODULES`, `PAGES` and `PRIMARY_ACTIONS`;
    nothing else changes.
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
| `Price` | `app/ui/Price.tsx` | Takes a `Price` (the type in `lib/money.ts`; the component imports it as `PriceValue`) plus the unit label (from the `price_units` row) and an optional minimum. Renders «a partir de **950 000 Kz** / evento · mín. 50» in tabular figures, or «Sob consulta». Text comes from `priceParts()` / `priceText()` in `lib/money.ts`, one formatter for the whole app. The painel's «1 800 000,00 Kz» moves to it in the second PR. |
| `DateState` | `app/ui/DateState.tsx` | Icon plus words in the state colour: «Livre a ter., 15 dez» / «Ocupado a …». Never a bare dot. The year appears only when it is not this year in Luanda. The words come from `lib/date-state.ts` (browser-safe). The state itself must come from the database (`resource_is_free` and friends), never from application code. `compact` for cards. |
| `Sheet` | `app/ui/Sheet.tsx` | Bottom sheet on the HTML `popover` attribute: trigger, close button, Escape and tap outside, all native. It slides up with `@starting-style`. Where `popover` is unsupported, the content renders inline and the trigger hides, which is today's behaviour. For V3's filter summary. |
| `Rail` | `app/ui/Rail.tsx` | Section with a 2xl heading, an optional 44 px «Ver todos», and a scroll-snap track where the next card peeks at 15 %, with an edge mask as the scroll cue. `narrow` gives 96 px columns (category thumbnails). Each child becomes a list item. Used now by the home page's categories. |
| `Breadcrumbs` | `app/ui/Breadcrumbs.tsx` | `nav aria-label="Caminho"`, an ordered list; the last crumb is `aria-current="page"` and not a link. For V6's category and zone pages. |
| `EmptyState` v2 | `app/EmptyState.tsx` | `actions` is rows of `{ href, label, primary }`, drawn as `Button`s, a row per group. Only the first action marked `primary` is filled; every other one is outlined, so an empty state never shows two filled buttons. Search's empty states use it: the nearest free day filled, the next ones outlined, then «Alargar a toda a Luanda», «Pedir orçamento», the waitlist. |
| `Icon`, `CategoryIcon`, `CategoryThumb`, `ICON_*` | `app/icons.tsx` | One stroke, two sizes, the glyph set including `close` and `chevron`. |

Not built here, by the plan's stage order: `SupplierCard` v2 (§4.2, V5/V7),
the category 4:5 variant and the photo's dominant colour (V7), the
two-column profile (V4).

## What the signed-in screens get automatically (until the second PR)

The dashboard modules (`app/dash`, `/painel`, `/admin`, `/conta`, reservas,
projectos) were not edited. Signed-in screens still change in two ways:
through a shared token or file, and because some of them import a visitor
module this PR rewrote.

**Through shared tokens and files, everywhere:**

- **Links** are `--azul-600` (were `--azul-500`): a shade darker, and AA
  on the light-blue grounds.
- **Icons** come from `app/icons.tsx`, stroke 1.75: category icons were
  1.5, the dashboards' interface `Icon` (sidebar, cards) was 1.8.
- **The footer** (shared with signed-in pages) sits on `--azul-950` with
  44 px link rows.

**Because they import a converted visitor module** (each gets that module's
new look for the classes it uses):

| Screen | Module and classes | What changes |
|---|---|---|
| `/reservas/[id]` | `shared.module.css`: `.button` | The action fill is `--azul-600` (was 700), radius 12 px (was 9), at least 48 px tall (was 44). |
| `/admin/legal/[kind]` (preview, confirmation, opened version) | `shared.module.css`: `.doc`, `.title`, `.lead`, `.version`, `.tableWrap` | The public legal page's type: new h2/h3 sizes, h2 in body colour (was `--azul-900`), a wider measure. Headings carry anchors. |
| `/conta/seguranca` | `auth.module.css`: `.page`, `.title`, `.lede`, `.field`, `.label`, `.input`, `.hint`, `.submit`, `.alert`, `.ok` | The sign-in look: title up to 32 px (was 1.6 rem), 48 px inputs and button, the alert without its border. |
| `/conta/notificacoes` | `auth.module.css`: `.page`, `.title`, `.lede` | The same title and lede. |
| `/aceitar-termos` | `auth.module.css`: `.page`, `.title`, `.lede`, `.submit`, `.alert`, `.alt`, `.small` | As `/conta/seguranca`. |

The signed-out utility pages that share those modules (`/recuperar`,
`/nova-palavra-passe`, `/auth/google`, the error page, the confirmation and
cancellation pages) take the same look on purpose: they are visitor screens.

Inside the dashboard shell, sign-in and sign-up keep their
`:global(.ngz-dash)` override. Everything else (the dashboards' radii,
shadows and ground, monospace in reservas `.history`, painel and admin
`.audit`, the `<code>` on `/conta/seguranca`) is untouched and is the
second PR's work.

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

Measured on the same machine, built from the merge base with `origin/main`
(1893da6, slice 43b merged) and from this branch, against the same seeded
database, Lighthouse's mobile profile. (An earlier draft said c4adc4e; that
commit is older than 1893da6 on `main`, and the figures below are
1893da6's.)

- **JavaScript: 0 KB added.** Exact gzipped bytes per route went down
  slightly, by 29–66 bytes (`/` 181 526 → 181 497; profile 181 996 →
  181 967; waitlist 182 338 → 182 272). `check-js-budget.sh`: every route
  passes at 177 KB with 2 KB headroom, as before.
- **CSS: +820 bytes gzipped in total** (20 759 → 21 579, all `.css`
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
- [x] No colour literal in the converted modules (hex, any colour
      function, a named colour), and no inline style or quoted hex in the
      pages that draw them. CI step "Visitor modules stay on the design tokens", scoped to
      `MODULES` / `PAGES` in `scripts/check-design-tokens.mjs`, so it can
      widen.
- [x] Primary buttons use `--cor-accao` (`Button`, the header CTA, the
      search buttons, sign-in/up, waitlist, help, report, the confirmation
      pages' button, the profile's booking button, which is a `Button`).
      Enforced: the guard fails if any of the nine `PRIMARY_ACTIONS` is
      filled with anything else, and if a rule puts text on a ground that
      is not a checked pair (a green fill under white text is not one).
      An empty state fills one action only.
- [x] Contrast ≥ 4.5:1 on every text/fill pair: **computed** for 38 pairs
      by the guard (lowest 4.75:1, `--cor-erro` on `--cor-erro-fundo`);
      every rule in the converted modules that sets both a text colour and
      a ground uses one of them; and
      **checked with axe** (Lighthouse accessibility, mobile and desktop)
      on 17 visitor routes: score 100, no failing audit, on every one.
- [x] No monospace on visitor screens (the guard rejects any non-system
      `font-family`, `--fonte-mono`, and the `font:` shorthand other than
      `inherit` in the converted modules).
- [x] The §3.8 components as server components with no client JS:
      `Button`, `Chip`/`ChipRow`, `Price`, `DateState`, `Sheet`, `Rail`,
      `Breadcrumbs`, `EmptyState` v2. Named and documented above for
      V3–V7.
- [x] CSS grows by at most 5 KB gzipped in total: **+0.8 KB**.
- [x] 0 KB client JS added (per-route bytes measured, slightly smaller).
- [x] The plan copied verbatim to `spec/ux/visitors.md` and referenced
      here.
- [x] Dashboard modules not edited; the signed-in screens change only as
      listed above (shared tokens, and the five screens that import a
      converted visitor module). The second PR moves them.
- [x] Tests: unit for the pure helpers (`tests/unit/date-state.test.ts`,
      `priceParts` in `tests/unit/money.test.ts`, heading anchors, unique
      on the page, in `tests/unit/legal-markdown.test.ts`), the guard
      itself, every way off the tokens it must catch, and the real tree
      (`tests/unit/design-tokens.test.ts`), and every component's HTML,
      element tree and source (`tests/unit/ui-components.test.ts`). No new lib query and no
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
- **Taken date:** «Ocupado a 15 dez 2037», the nearest free day as the
  one filled button and the next two outlined (at 390 the third wraps to
  a second line), then «Alargar a toda a Luanda» and «Pedir orçamento» as
  outlined buttons on their own row. All 48 px. The only other filled
  button in `main` is the search band's own «Procurar». (Rechecked after
  the review on the production build at 390×844 and 1440×900; the first
  build filled all three free days.)
- **Report form** (`/denunciar?tipo=fornecedor&id=…`, after the review):
  the «Tem conta?» hint keeps its 16 px gap to the next field through the
  `.hintAfter` class, no inline style left; `scrollWidth` 390 and 1440, no
  control under 44 px.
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

## Review record

One review of the first draft, nine findings, all minor. Each was checked
here before it was acted on. For every fix the new test was run against the
pre-fix sources first and failed there (20 failing tests), then passed with
the fix.

| # | Finding | Verdict | What changed |
|---|---|---|---|
| 1 | The "no JavaScript" test could not fail: `renderToStaticMarkup` drops handler props, and nothing looked for `'use client'`. | Real. | `tests/unit/ui-components.test.ts` walks the element tree each component returns (nested function components called as the server would) and fails on any `on*` prop holding a function; a test proves the walk finds a handler the HTML hides. A source check per component file fails on `'use client'`, a hook or an `on…={…}` prop. Decision 12 rewritten. |
| 2 | The guard missed the `font:` shorthand, `text-shadow`, `drop-shadow()`, logical radius properties, named colours, `oklch()` and `color-mix()`. | Real; all six reproduced. | `scripts/check-design-tokens.mjs` rejects each of them, plus ramp steps and retired names (`--azul-600`, `--raio`, `--fonte-mono`) in a module. Strings, `url()` and mask images (alpha only) are left out, with a test that they are. One `it.each` case per hole. |
| 3 | Nothing enforced "primary buttons use `--cor-accao`". | Real. | `PRIMARY_ACTIONS` (nine selectors) must be filled with `--cor-accao`, and any rule that sets both a text colour and a ground must use a pair in `PAIRS`. The review's own case (`.submit` filled `--cor-livre`) fails both checks in a test. Three pairs the modules already drew were added to `PAIRS` (10.77:1, 16.16:1 and 10.77:1). |
| 4 | The spec's list of what signed-in screens inherit left out `/reservas/[id]`, `/admin/legal/[kind]`, `/conta/seguranca`, `/conta/notificacoes` and the interface icon stroke. | Real (and `/aceitar-termos` too). | "What the signed-in screens get automatically" now lists every importer of `shared.module.css` and `auth.module.css` with the classes it uses and what changes. |
| 5 | The taken-date empty state filled every free day: four filled buttons on one screen. | Real. | `EmptyState` fills only the first action marked `primary`; `/procurar` marks only the nearest free day. Unit test with three primaries in a row and one in the next asserts one filled, three outlined. Rechecked by hand (above): two filled buttons remain in `main`, the search band's «Procurar» and the nearest free day, each the primary action of its own block. |
| 6 | Simulated LCP on `/procurar` lost headroom (reviewer: base 1 811 → branch 2 196 ms median). | Not a defect; kept as a disclosed risk. | The gate passes, observed LCP is unchanged, and the cause was already traced (Performance: a race between first-frame presentation and async chunk evaluation that Lantern counts, not added work; removing the view transition, shadows or radii did not move it). Re-measured on the final build: `/` 1 846 / 2 416 / 2 420 (median 2 416), `/procurar` 2 185 / 2 210 / 2 189 (median 2 189, 311 ms headroom), profile 2 343 / 2 349 / 2 358 (median 2 349). No change in this round. V3, which adds content to `/procurar`, must run the gate and watch it; the owner should know `/` and the profile sit within about 150 ms of the budget on a laptop. |
| 7 | The spec named a `PublicPrice` type that does not exist, and the wrong baseline commit. | Real. | Catalogue: `Price` (imported as `PriceValue`). Performance: the baseline is the merge base 1893da6. |
| 8 | `/denunciar` kept an inline `style` and was not in `PAGES`. | Real. | The style became `.hintAfter` on the tokens; the page joined `PAGES`; the page rule now rejects any inline `style`, not only typography. |
| 9 | Legal heading ids could collide with the page's own ids (`versoes`, `versao`) or with a real heading via the repeat suffix. | Real. | `headingIds` reserves `RESERVED_PAGE_IDS` and skips any id already taken. A test reads `LegalDocumentPage.tsx`, the admin legal page and the layout and fails if a fixed id there is missing from the reserved list. |

Gates after the fixes (local Postgres, databases `ngz_v2_f*`): typecheck
clean; lint 0 errors, 34 warnings, all `no-html-link-for-pages` on plain `<a>` links that were there before (no file gained an `<a>`); unit
32 files / 473 tests; integration 40 files / 532 tests; `db:test` all SQL
assertions and the concurrency script pass; build; `check-js-budget.sh` 9
routes at 177 KB; `check-lcp-budget.sh` as in finding 6; the design guard
18 modules and 22 pages clean, 38 pairs ≥ 4.5:1 (lowest 4.75:1).
