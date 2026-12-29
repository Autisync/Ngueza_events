# NGUEZA UX plan: visitors (signed-out)

Scope: every screen a person sees before signing in. That is the home page, search, category and zone pages, parceiro profiles, quote entry, sign-in and sign-up, help, waitlist, legal and 404. This file also defines the **shared design-system changes**, which `ux-signed-in.md` reuses.

The plan is based on the hands-on audit of `main` at c4fbcaa, the reference study of weddings.ao, Thumbtack, Airbnb Services and casamentos.pt (11 Dec 2026), and the constraints in `CLAUDE.md` and the owner's pivot decisions.

**How to read the source tags.** Every recommendation carries one or more:

| Tag | Source |
|---|---|
| `[A-n]` | Audit top-10 problem *n* |
| `[A:screen]` | Audit per-screen finding |
| `[A:meas]` | Audit measurements |
| `[A:ds]` | Audit design-system findings |
| `[R-wao:x]` | weddings.ao observation (section *x*) |
| `[R-tt]` | Thumbtack |
| `[R-ab]` | Airbnb Services |
| `[R-cp]` | casamentos.pt |
| `[R-§4.n]` | Reference "How NGUEZA should differ", item *n* |
| `[C:x]` | Constraint from CLAUDE.md or an owner decision |
| `[RD]` | Readiness audit |

---

## 1. Design direction

**Goal: a calm, confident, blue-and-white shop window that tells the truth fast.**

**What makes it NGUEZA, not another directory.** The identity comes from what only NGUEZA's database can say, repeated on every screen:

1. **The search is the product sentence.** «O quê · Onde · Quando · Quantos» is the same four-part form on home, search, landing pages and projectos, and the H1 of a results page reads it back («Salões de festas em Talatona, 15 dez»).
2. **`DateState` is the signature mark.** A date answer («Livre a ter., 15 dez») appears on cards, profiles, sticky bars and the calendar. No other site in the market can show it.
3. **Every price has a unit**, set in tabular figures.
4. **Plain-language trust facts** from behaviour (verified by a person, response time, bookings completed), never popularity.
5. **One blue, everywhere.** No category gets its own colour; verticals are told apart by icon and words.

The reference study informs what to avoid more than what to copy. The patterns borrowed below are common web patterns (Airbnb and Thumbtack use them too), not weddings.ao's layouts. No screen is to be modelled section by section on a weddings.ao page.

Common patterns worth using, also seen on weddings.ao:

- a search-first hero `[R-wao:hero]`;
- generous, well-cropped photography `[R-wao:imagery]`;
- tight, confident heading typography `[R-wao:typography]`;
- horizontal rails with snap `[R-wao:cards]`;
- a sticky action bar on detail pages `[R-wao:CTAs]`;
- a compact price format that is easy to scan `[R-wao:cards]`.

Where NGUEZA is deliberately different. Each difference is a gap in weddings.ao that NGUEZA's database can fill.

| weddings.ao | NGUEZA |
|---|---|
| A wedding directory with event-photo bento as the motif | A marketplace for every service (products later). Verticals come from category rows, and events are the first entry, not the identity `[R-§4.1][C:pivot]`. |
| No date and no availability. "Ask on WhatsApp" | The headline feature is the **answer for your date**: «Livre a 15 dez» / «Ocupado a 15 dez». The database decides through `resource_is_free` `[R-§4.2][C:availability]`. |
| Unitless prices («25 mil Kz») | Every price carries a unit and a basis: «450 000 Kz / evento», «15 000 Kz / pessoa · mín. 50» `[R-§4.3][R-ab][R-cp][C:money]`. |
| Paid «Gold» framed as merit; follower counts | Trust comes from behaviour: «Verificado» (a human decision), reviews tied to bookings, response time. Any sponsored slot says «Patrocinado» `[R-§4.4]`. |
| Generated hero imagery; WhatsApp-first CTAs; phone numbers in free-text descriptions | Real parceiro photos only. On-platform requests come first. Contact details are shared when the parceiro accepts `[R-§4.4][R-§4.5][R-tt]`. |
| ~0.8–1 MB compressed JS, 126 requests, slideshow hero, count-ups | Server-rendered pages within the 180 KB route budget, LCP ≤ 2.5 s under mobile throttling, and no client JS for any new pattern `[R-wao:perf][C:mobile]`. |
| Pink, copper, green and a gradient logo | One blue scale plus white. Semantic colours appear only for state `[R-§4.7][C:colour]`. |
| 16 mobile screens on home, with the AI pitch three times | 5–6 home sections, one search paradigm everywhere `[R-wao:clutter][R-§4.9]`. |

## 2. Design principles

1. **The answer before the pitch.** The first screen of every visitor route holds the search, or the answer to it: date state, price with unit, one action. `[A-3][R-§4.2]`
2. **Truth is shown, never computed in the page.** Availability, counts, price ranges and "abaixo da média" style badges come from server queries on real rows. Below a minimum sample (for example fewer than 3 reviews or bookings), show nothing rather than a weak number. `[C:availability][R-wao:trust][R-§4.4]`
3. **Zero new client JavaScript on visitor routes.** The shared base is already at 176.7–179.2 KB gzipped (1–3 KB headroom, counting the 39 KB `noModule` polyfill chunk the gate also counts) `[A:meas]`. New interactions use HTML and CSS only:
   - `<details>` for disclosure;
   - the `popover` attribute with `popovertarget` for sheets (Escape and light-dismiss are built in);
   - CSS scroll-snap for rails;
   - `position: sticky` for panels and bars;
   - cross-document View Transitions in CSS (`@view-transition { navigation: auto }`). Browsers without support simply do a normal page load.
   - Forms keep working without JS. `[C:mobile]`
4. **Every price has a unit; every date has a state; every count is real.** `[R-§4.3][R-wao:truth]`
5. **One blue scale and white.** Green, amber and red appear only to carry state (free/booked, warning, error), never as a primary action fill. `[C:colour][A:ds]`
6. **Context survives every gate.** Whatever a visitor chose (date, space, category, zone) is still there after signing in. `[A-2]`
7. **Tap targets of at least 44 × 44 px; contrast of at least 4.5:1 for text.** weddings.ao fails the latter on its main CTA, and NGUEZA's own audit lists 11 sub-44 px controls. `[A:meas][R-wao:a11y]`
8. **Calm motion that never hides content.** No reveal-on-scroll, count-ups or opacity-0 LCP elements. Motion respects `prefers-reduced-motion` (already global). `[A:screen waitlist][R-wao:motion]`

---

## 3. Design-system changes (shared with signed-in)

All of this lives in `app/globals.css` and the CSS modules. It costs CSS bytes only, no JS.

**Naming.** The existing token names are Portuguese (`--azul-*`, `--tinta`, `--linha`, `--raio`). New tokens follow the same scheme to avoid churn. CLAUDE.md asks for English identifiers, so the reviewer of the first design-system slice should confirm this exception explicitly.

### 3.1 Blue ramp and colour roles

The palette is kept and completed. `--azul-400` is moved into order, and `--azul-950` is added for dark bands, replacing weddings.ao's near-black `[R-§4.7]`.

| Token | Value | Use |
|---|---|---|
| `--azul-950` | `#031d36` (new) | Dark bands (footer, parceiro pitch). White text on it is about 17:1. |
| `--azul-900` | `#062b4d` | Headings on tinted surfaces, dark band alternative |
| `--azul-800` | `#093a66` | Pressed state of actions |
| `--azul-700` | `#0b4f8f` | Action hover; link hover |
| `--azul-600` | `#1266b5` | **Primary action fill and links.** White text on it is ≈5.8:1. |
| `--azul-500` | `#1877d2` | Focus ring, selected chips. White text on it is only ≈4.6:1, so it is no longer used as a button fill. |
| `--azul-400` | `#4a95dc` | Decorative strokes, chart lines |
| `--azul-300` | `#7fb5e8` | Borders of selected items |
| `--azul-200` | `#cfe3f6` | Chip and tag backgrounds |
| `--azul-100` | `#e3eef9` | Card hover; no-photo tile ground |
| `--azul-050` | `#f2f7fc` | Alternate section band (the cool counterpart of weddings.ao's warm off-white `[R-wao:layout]`) |

New **role tokens** point at the ramp, so components never name a hue:

- `--cor-accao` (600), `--cor-accao-hover` (700), `--cor-accao-pressao` (800);
- `--cor-fundo` (branco), `--cor-fundo-alt` (050), `--cor-banda` (950);
- `--cor-texto` (`--tinta`), `--cor-texto-2` (`--tinta-2`), `--cor-texto-3` (`--tinta-3`), `--cor-linha` (`--linha`);
- `--cor-livre`/`--cor-livre-fundo` (= `--bom` pair);
- `--cor-ocupado`/`--cor-ocupado-fundo` (= `--erro` pair);
- `--cor-aviso`/`--cor-aviso-fundo`.

**Rule:** `--bom` appears only in availability and success messages. «Guardar espaço» and «Aceitar» move to `--cor-accao` `[A:ds colour drift]`.

**Guard:** add a CI grep that fails on a hex colour literal in any `*.module.css` outside an allowlist. This is the same style as the existing forbidden-pattern checks `[A:ds]`.

### 3.2 Type scale

The fonts stay the system stack, so no webfont is loaded `[C:mobile]`. Today there are about 40 sizes, and the H2s (16.3–18.4 px) barely beat the 16 px body `[A:ds]`. Replace them with 8 steps:

| Token | Size | Line-height / weight | Use |
|---|---|---|---|
| `--texto-xs` | 0.75rem (12 px) | 1.4 / 500 | Meta only: timestamps, «Exemplo» badge |
| `--texto-sm` | 0.875rem (14 px) | 1.5 / 400 | Card meta, hints, chips |
| `--texto-base` | 1rem (16 px) | 1.6 / 400 | Body, inputs (≥16 px avoids iOS zoom) |
| `--texto-lg` | 1.125rem (18 px) | 1.55 / 400 | Lead paragraphs, card titles (600) |
| `--texto-xl` | 1.25rem (20 px) | 1.3 / 650 | H3, price on profile |
| `--texto-2xl` | clamp(1.5rem, 1.25rem + 1vw, 2rem) | 1.15 / 700 | H2 (24 → 32 px) |
| `--texto-3xl` | clamp(2rem, 1.5rem + 2.4vw, 3.25rem) | 1.05 / 700 | H1 (32 → 52 px) |
| `--texto-num` | `font-variant-numeric: tabular-nums` | — | Prices, dates, counters |

- Headings at `--texto-2xl` and above get `letter-spacing: -0.02em` (the confident tight tracking from `[R-wao:typography]`).
- The eyebrow is `--texto-sm`, uppercase, `letter-spacing: .06em`, in `--azul-700`. That clears 4.5:1, unlike weddings.ao's pink eyebrow at 3.33:1 `[R-wao:a11y]`.
- Monospace is removed from the booking history and audit lists (`reservas.module.css:51`, `painel.module.css:104`, `admin.module.css:156`). It is kept only for references and codes `[A:ds]`.

### 3.3 Spacing

The scale is a 4 px base, replacing the one-off 4/6/8/10/12/14/18 px gaps `[A:ds]`:

- `--espaco-1` 4 px
- `--espaco-2` 8 px
- `--espaco-3` 12 px
- `--espaco-4` 16 px
- `--espaco-5` 24 px
- `--espaco-6` 32 px
- `--espaco-7` 48 px
- `--espaco-8` 64 px
- `--espaco-9` 80 px

Layout rules:

- Section padding is `--espaco-7` on mobile and `--espaco-9` on desktop (weddings.ao uses 80 px on mobile; NGUEZA uses less, to keep pages short on paid data) `[R-wao:layout][A-9]`.
- Page gutter is `--espaco-4` on mobile and `--espaco-6` on desktop.
- The container max-width is 1200 px.

### 3.4 Radius and elevation

Today there are 17 radii `[A:ds]`. They collapse to four:

| Token | Value | Use |
|---|---|---|
| `--raio-sm` | 8 px | Inputs, small buttons, calendar cells |
| `--raio-md` | 12 px | Cards, buttons, sheets' inner blocks |
| `--raio-lg` | 20 px | Photos in cards, category tiles, hero search card |
| `--raio-pill` | 999 px | Chips, badges, tab bar indicator |

`--raio` (6 px, barely used) is retired.

Elevation goes from 2 tokens plus about 12 one-off shadows `[A:ds]` to three levels. Cards use a hairline border and no shadow, as weddings.ao and Airbnb do `[R-wao:cards][R-ab]`.

| Token | Use |
|---|---|
| `--elev-0` | `0 0 0 1px var(--cor-linha)`: cards, inputs |
| `--elev-1` | Today's `--dash-sombra`: sticky bars, hover on cards, the sticky booking panel |
| `--elev-2` | Today's `--sombra` deepened: sheets (popover), menus |

### 3.5 Photo treatment

The variants already exist in `lib/media.ts`: thumb 160×120, card 640×427, heroSm 828×466, hero 1280×720, full 2048 `[A:meas]`. The pipeline stays browser → signed URL → Cloudflare `[C:images]`.

- **Ratios are fixed per role**, so nothing reflows:

  | Role | Ratio | Variant |
  |---|---|---|
  | Cards | 3:2 | card |
  | Profile hero | 16:9 | heroSm / hero |
  | Category tiles | 4:5 | The category row's cover image (`coverImageId`, set in `/admin/categorias`) |

  Corners are `--raio-lg` on all of them. Today `app/CategoryIcon.tsx:47` falls back to 13 static WebP files in `public/categories/` for a hard-coded set of event slugs. Those stay only as a legacy fallback. A new vertical (Casa, Beleza, Aulas) gets its tile from an uploaded cover or shows its icon tile, never a file added to the repo `[C:categories]`. The existing variants are 4:3 (`thumb`) and 3:2 (`card`). A 4:5 tile needs a new Cloudflare variant defined in `lib/media.ts`; the app server still never resizes.
- **Text over photos** sits on a bottom gradient from transparent to `rgb(3 29 54 / .72)` (azul-950), never on raw photos, and never at 75% opacity `[R-wao:a11y]`.
- **Placeholder colour while loading.** The browser already resizes and strips EXIF in `app/painel/[providerId]/fotos/PhotoUpload.tsx` `[A:screen photo manager]`. At upload it also computes one dominant colour and stores it as a column on the media row (one migration, with RLS following the media row). Pages paint it as the `<img>` background, so galleries never show empty boxes `[R-§4.8]`. The server still never touches pixels.
- **No-photo parceiros get a compact card**, not a 260 px gradient tile. The card has a 72 px `--azul-100` square with the category icon, the name, and the facts. The category name is not repeated. No-photo parceiros are left out of home rails `[A-9]`.
- **Marketing imagery is real parceiro work**, used with permission. No generated photos `[R-wao:imagery][R-§4.4]`.

### 3.6 Iconography

Keep inline SVG (no library, good for bytes `[A:ds]`), but merge the `Icon` switch (`app/SiteHeader.tsx:25`) and `CategoryIcon` into one `app/icons.tsx`:

- a 24 px grid and 1.75 px stroke, using `currentColor`;
- 20 px inline with text, 24 px in navigation.

Category icons are chosen by the icon key on the category row from slice 52, never by a code switch on category names `[C:categories]`.

### 3.7 Motion (CSS only)

- Interactive transitions are 150–220 ms on `--ease-out` (the token exists). Presses use `transform: scale(.98)`. There are no layout-animating transitions.
- Cross-document View Transitions (`@view-transition { navigation: auto; }`) soften the full-page reload on calendar day taps and month navigation `[A:screen venue profile]`. Supported browsers animate; the rest load normally. Zero JS.
- The `popover` sheet slides up with `@starting-style` where supported, and appears instantly elsewhere.
- **Never:** animate the LCP element from `opacity: 0` (today's waitlist H1 does `[A:screen waitlist]`), count-ups `[R-wao:motion]`, staggered card fade-ins, or autoplaying carousels.

### 3.8 Shared components to (re)build

All of these are server components with no client JS:

- `Button`: primary, secondary, quiet and destructive variants; min-height 48 px. Destructive uses `--erro`.
- `Chip` (44 px tall) and `ChipRow`: one horizontal row with snap, never wrapped `[R-wao:mobile]`.
- `Price`: `lib/money` cêntimos → «450 000 Kz» plus the unit label from the `price_units` row plus «mín.» and «a partir de». One formatter for the whole app, so the painel's «1 800 000,00 Kz» goes away `[A-4][C:money]`.
- `DateState`: an icon plus text in the semantic colour, for example «Livre a ter., 15 dez». Never a bare dot `[R-§4.2]`.
- `Sheet`: a popover-based bottom sheet. Unsupported browsers render it inline, which is today's behaviour.
- `Rail`: scroll-snap, the next card peeking at 15%, an edge mask as the scroll cue, and a 44 px «Ver todos» link `[A:screen home]`.
- `SupplierCard` v2 (see §4.2) and `EmptyState` v2 (actions rendered as buttons).
- `Breadcrumbs` `[R-tt]`.

---

## 4. Screen by screen

### 4.1 Site header and footer (`app/SiteHeader.tsx`, `app/site.module.css`)

- **«Entrar» visible at every width.** Remove `hideSm` from line 77, and add «Entrar» and «Criar conta» to the `<details>` menu (lines 126–135) `[A-1]`.
- **Logo tap area 44 px tall** (today 22 px). The menu and bell are 44 × 44 (today 42) `[A:meas]`.
- **Hide «Criar conta» on `/criar-conta`, and «Entrar» on `/entrar`** `[A:screen auth]`.
- **Header stays opaque white**, with an `--elev-1` hairline once scrolled (`position: sticky`). weddings.ao's blur has no budget cost, but it lowers text contrast over photos `[R-wao:nav]`.
- **Footer on an `--azul-950` band**, with links at 44 px row height (today 17 px with 7 px gaps) `[A:screen home]`, and in four groups:
  1. Categorias: the active roots, from rows.
  2. Zonas: links to category × zone pages, once V6 ships `[R-§4.9]`.
  3. NGUEZA: Ajuda, Registar negócio, Denunciar (with #81).
  4. Legal: links only; the content is the owner's.
- **Newsletter form moves into the footer**, server action, no JS. It catches the unique violation instead of reading back, because `anon` has no SELECT policy on `newsletter_subscribers` `[A:screen waitlist][C:write-that-reads]`.
- **«A NGUEZA nunca recebe o seu dinheiro»** is already in the footer (`app/SiteHeader.tsx:185`, beside «Pagamentos feitos directamente ao fornecedor»). Keep it, with «parceiro» for «fornecedor», unless the owner changes it `[RD O2]`.
- **«Parceiro», not «fornecedor», in every label** (readiness E13): «Para fornecedores» becomes «Registar negócio», «Painel do fornecedor» becomes «O meu negócio». Routes keep their names (§8) `[C:pivot]`.

### 4.2 Home (`app/page.tsx`, `app/page.module.css`, `app/SupplierCard.tsx`)

Target: at most 3,500 px tall at 390 px (today 5,185 px) and 5–6 sections `[A-9][R-§4.9]`.

1. **Hero, text-led on mobile.**
   - No hero photo below 860 px, so the LCP element is the H1 text and the 2.5 s budget is safe `[R-wao:perf][C:mobile]`.
   - On desktop, one static real photo is allowed: hero variant, `srcset` heroSm/hero, `fetchpriority=high`, no slideshow.
   - The H1 framing is the owner's call (the title is still events-only, `app/page.tsx:25` `[RD O4]`). A proposal for the owner, as user copy:
     - H1: «O que precisa, onde e quando.»
     - Lead: «Espaços, serviços e profissionais em Luanda, com datas livres confirmadas e preços claros.»
2. **Search card in the first screen.** There is one search paradigm, the same fields as `/procurar` `[R-wao:clutter]`:
   - **O quê:** a grouped picker from the same query `/procurar` uses, so **only active categories with supply** appear. Today home offers 14 categories including DJs with zero supply, while `/procurar` offers 4 `[A-3]`.
   - **Onde:** the location tree.
   - **Quando:** native `<input type="date">`.
   - **Quantos:** shown only when the chosen category's fulfilment needs a capacity, decided on the server from the category row. With no JS, the field is always shown, marked «opcional».
   - Above the card, a row of vertical pills from the root category rows (Eventos · Casa · Beleza · Aulas). These are links to the category page, not JS tabs `[R-ab][R-§4.1]`.
   - Under the button, a reassurance line in the style of `[R-tt]`: «O seu contacto só é partilhado quando o parceiro aceitar o pedido.» This is true today, because client contact stays hidden until acceptance `[A:screen calendar and requests]`. The line must be re-checked if that rule changes.
3. **Categories rail.** From the table, with each row's cover image or icon tile (§3.5; today's static WebP tiles are 2.4–5 KB, already good `[A:screen home]`), using `Rail` (peek, mask, 44 px «Ver todos»). It must list the same categories as the picker; today «Material para festas» is in the picker but not the rail `[A:screen home]`.
4. **«Com datas livres neste sábado».** Up to 8 venues with photos that `resource_is_free` reports free on the coming Saturday, through a definer function that returns only that public fact `[R-§4.2][C:availability]`.
   - The query is keyset-limited, and the rail is hidden when it has fewer than 4 results.
   - The card says «Livre sáb., 19 dez». The profile re-checks live, so a stale cache can never book anything.
   - Cache for at most 5 minutes, and say so in the slice.
5. **Trust and how it works**, merged into one band:
   - three plain steps (Procure · Peça · Pague directamente ao parceiro);
   - three client-facing facts. Replace «0% comissão», which means nothing to a client `[A:screen home]`, with: «Disponibilidade confirmada», «Parceiros verificados por pessoas», «Paga directamente ao parceiro».
   - Counts only as text, and only above a threshold, for example «120 parceiros verificados». Never a count-up `[R-tt][R-wao:motion]`.
6. **For parceiros band** (`--azul-950`). «Tem um negócio? Registe-o na NGUEZA.» → `/registar-negocio`. Today's band (`app/page.tsx:193`) is events-only («É fornecedor em Luanda? Salões, casas de festas…»), and it and the trust row already promise «Sem comissão sobre nenhuma reserva» and «0%». Pricing claims stay only if the owner confirms the fee answer `[RD O2]`.

Removed from home: no-photo cards, and any duplicate CTA.

### 4.3 Search (`app/procurar/page.tsx`, `app/procurar/search.module.css`)

- **A real H1 built from the query**, for example «Salões de festas em Talatona». The page title follows the category, not «Procurar espaços», which is wrong for DJs `[A:screen search]`.
- **Results in the first screen at 390 px.** Replace the 550 px filter panel with a one-line summary bar, «Salões · Talatona · 15 dez · 200 pessoas», plus an «Alterar» button that opens the filter `Sheet` (popover). The sheet has a single «Ver resultados» button and closes on Escape natively. Browsers without popover render the panel inline as today `[A:screen search][R-wao:mobile]`.
- **One row of sort chips** (Recomendados · Mais avaliados · Preço · Verificados), horizontally scrolling and 44 px tall. «Mais filtros» grows from 33 px to 44 px `[R-tt][R-wao:mobile][A:meas]`.
- **Every card carries a `DateState`** when a date is set. Venues list each resource (salão) with its capacity `[R-§4.2]`.
- **«Pessoas»** loses the «200» placeholder, which reads as a filled-in value. Use a label plus the hint «ex.: 200» below the field `[A:screen search]`.
- **Truthful empty state** `[A-3]`. When results are excluded only by the date:
  - Say so: «O Salão Horizonte está ocupado a 15 dez.»
  - Offer the **3 nearest free dates** as buttons, from a new definer function that returns next free dates for the resources matching the filters. The database decides.
  - Then «Alargar a zona» and «Pedir orçamento», also as buttons, not inline links.
  - Only when nothing matches at all, show «Ainda não temos parceiros aqui», plus quote and waitlist actions.
- **Pagination** is keyset, with a «Ver mais» link (`?depois=`). Never OFFSET `[C:keyset]`.
- **No map.** A map library costs JS the budget doesn't have (see §8). Instead, the card shows the município line, and the profile shows an approximate area `[R-wao:trust]`.

### 4.4 Category and zone landing pages (new: `app/categorias/[slug]/page.tsx`, `[slug]/[zona]/page.tsx`)

Categories and zones only exist as query parameters today, so there are no landing pages for navigation or SEO `[A:screen category pages]`. This is part of slice 60 ("landing pages") `[RD]`.

- Breadcrumbs: NGUEZA › Eventos › Salões de festas › Talatona `[R-tt]`.
- H1, plus a fact line from real rows: «12 parceiros · a partir de 350 000 Kz / evento». No average shown until the sample is at least 5 `[R-wao:trust]`.
- The same results component as `/procurar`, keyset-paginated `[C:keyset]`.
- Category tips («O que perguntar») only when `category_tips` exist (slice 54) `[R-tt]`.
- The page must render without a date, and invite one: «Escolha a data para ver quem está livre.»
- Generated from rows, so new categories and zones appear without code `[C:categories]`.
- JSON-LD gated as slice 55 defines. The sitemap lists only combinations with at least one parceiro, so there are no 342-link hubs `[R-wao:perf]`.

### 4.5 Parceiro profile (`app/fornecedor/[slug]/page.tsx`, `app/fornecedor/[slug]/provider.module.css`)

- **Desktop: two columns.** Content sits on the left (max 720 px). On the right is a **sticky booking panel** (`position: sticky; top: 88px`) with price and unit, date and space pickers, the `DateState`, and one primary action. Today it is a single 780 px column with 102 px calendar cells, and the booking box sits far down the page `[A-9]`. Calendar cells shrink to 48 px.
- **Mobile sticky bar** (exists, keep): «450 000 Kz / evento · Livre ter. 15 dez · [Pedir reserva]». It shows price with unit, the date state, and one CTA `[R-§4.10][R-wao:CTAs]`.
- **The chosen date is acknowledged** in the booking section: «Escolheu terça, 15 dez — Salão Principal está livre.» `[A-2]`
- **The visitor booking area becomes a card.** «Para pedir esta reserva, entre na sua conta», with a primary «Entrar e continuar» and a secondary «Criar conta». Both carry `next=/fornecedor/<slug>?data=…&espaco=…#reservar`, so the choice survives (today only `#reservar` survives) `[A-2]`. Today it is two 19 px inline links `[A:meas]`.
- **Month navigation** grows to 44 × 44 (today 36 × 36). The three stat pills become one inline fact row («Até 300 pessoas · 8 anos (declarado) · Talatona») instead of wrapping one per row `[A:screen venue profile]`.
- **Day taps still reload the page.** That is correct with no JS, and it is softened by View Transitions plus the `#reservar` anchor `[A:screen venue profile]`.
- **Price always with its unit and minimum** via `Price` (slice 53 rows) `[R-§4.3]`.
- **Trust block:**
  - the existing verified pill with its explanation `[A:screen venue profile]`;
  - «Responde normalmente em X h» and «N reservas concluídas», each only with a sample of at least 3, computed in a definer function;
  - reviews tied to bookings.
  - Never followers or views `[R-wao:trust][R-tt]`.
  - «Denunciar», from #81.
- **Gallery:** fixed 16:9 frame, dominant-colour placeholder, counter «1 / 5» (exists). The first image is eager with `fetchpriority=high`; the rest are lazy (exists) `[A:meas]`.
- **The phone number shown to anonymous visitors is a decision for the owner** `[A:screen venue profile]`. Recommendation: show it after sign-in, or after the parceiro accepts. This keeps leads on-platform and matches the Thumbtack-style promise in §4.2 `[R-§4.5][R-tt]`.
- **Service profiles** (for example a DJ):
  - Replace the empty «Contactar» heading `[A:screen service profile]` with an honest availability line: «Este parceiro confirma a disponibilidade por pedido», plus «Pedir orçamento».
  - The real hours-based availability arrives with slice 59 `[RD]`.
- **«Perfil de exemplo» banner** stays (it is good) `[A:screen service profile]`.

### 4.6 Quote request entry (`app/pedir-orcamento`)

- Signed-out visitors get an explainer page instead of a silent redirect `[A-2]`:
  - «Como funciona: descreve o que precisa → enviamos a parceiros da categoria e zona → recebe propostas durante 14 dias.»
  - Then «Entrar para pedir orçamento», with `next` preserving the prefilled category, zone and date.
  - The 14-day figure must come from the same source the expiry uses, not from a literal.
- Optional later: let visitors fill the form first and keep it as a cookie draft, as slice 58 does for reports. This needs a Cookies text update first `[C:no-legal-text]`.

### 4.7 Sign in and sign up (`app/entrar/page.tsx`, `app/criar-conta`, `app/auth.module.css`)

- **Contextual heading from `next`**, using a small server-side map of known routes `[A-2][A:screen auth]`:
  - `/registar-negocio` → «Entre para registar o seu negócio»
  - `/pedir-orcamento` → «Entre para enviar o seu pedido de orçamento»
  - `/fornecedor/…` → «Entre para pedir a reserva de 15 dez»
  - default → «Aceda à sua conta». This replaces the reservas-only line.
- The Google path already carries `next` through `safeNext` (`app/auth/google/page.tsx:13`). The context is lost earlier: the profile's sign-in links pass only `#reservar` (`app/fornecedor/[slug]/page.tsx:423`). V1 fixes the links; a V0 test covers the Google round trip with the mock provider `[A-2]`.
- **No show-password toggle for now.** It needs client JS on a visitor route, which principle 3 rules out while the headroom is 1–3 KB `[A:screen auth][C:mobile]`.
- Keep what works: Google first, autocomplete, 54 px inputs, the full-label checkbox `[A:screen auth]`.

### 4.8 Waitlist (`app/lista-de-espera/page.tsx`)

- Remove the opacity-0 entry animation on the H1 (the probable LCP element) `[A:screen waitlist]`.
- Remove the duplicate wordmark.
- Point parceiros to `/registar-negocio`, not an email address.
- Replace the stale «Em breve poderá ver preços» copy.
- After launch, redirect the page to home, because the newsletter lives in the footer (§4.1).

### 4.9 Help, legal and 404

- **Help** (`app/ajuda/page.tsx`) is strong. Keep it.
  - A WhatsApp or phone channel is an owner decision that depends on staffing `[A:screen help][RD O7]`.
  - If adopted, use a plain `wa.me` link with no prefilled personal data.
- **Legal pages** (`app/LegalDocumentPage.tsx`): no agent writes or edits this content `[C:no-legal-text]`. The UX change is only typography: the type scale, a 68-character measure, and anchor links for headings. Publication is readiness O1.
- **404** (`app/not-found.tsx`): good. Apply the tokens only.

### 4.10 Products (future, slice 63)

Direction only, so slice 63 inherits the system:

- The product card uses the same `SupplierCard` v2 shell.
- It shows «12 000 Kz / unidade», «Entrega em Talatona · 1 500 Kz» or «Levantamento», and «Disponível (declarado pelo parceiro)».
- The CTA is «Pedir encomenda», an order request. It never says «Comprar», because NGUEZA never takes payment `[C:pivot][C:money]`.

---

## 5. Staged roadmap (implementable slices)

Ordered by impact over effort. Every slice keeps `npm run gates` green, adds no new client chunk on visitor routes unless stated, and is checked by hand at 390 px against a seeded database until V0 exists `[C:gates]`.

### V0. Visitor smoke suite (M)

- **Goal:** a safety net before the redesign `[RD E9]`.
- **Screens:** home, `/procurar` (with and without results), a venue profile, `/entrar?next=…`, `/ajuda`.
- **Acceptance:**
  - Playwright at 390 × 844 and 1440 × 900 against the seeded DB.
  - axe reports no serious or critical violations.
  - A check fails if any visible interactive element is under 44 × 44 px (with an allowlist).
  - No horizontal scroll at 390 (`documentElement.scrollWidth` ≤ 390 on these routes) `[A:meas overflow]`.
- **Budget:** devDependency only; 0 KB client.
- **Risk:** CI time. Run it in the existing database job.

### V1. Entry and context fixes (S): **launch must-fix**

- **Goal:** visitors can sign in from a phone and never lose what they chose `[A-1][A-2][A-3]`.
- **Screens:** `SiteHeader.tsx`, `entrar/page.tsx`, `fornecedor/[slug]/page.tsx` (sign-in links carry `?data=&espaco=`), `pedir-orcamento` explainer, home picker limited to categories with supply, search empty state stating «ocupado nessa data» (without nearest dates yet). The «ocupado» fact comes from `resource_is_free` or a definer function, because `anon` sees no booking rows `[C:empty-result]`.
- **Acceptance:**
  - «Entrar» is reachable at 390 px in at most one tap.
  - From a profile with a date selected, signing in returns to that date with the space preselected, and the booking card names it.
  - `/entrar?next=/registar-negocio` shows the parceiro heading.
  - The home and `/procurar` pickers list the same categories.
  - Searching Salões · Talatona on the date of the seeded confirmed booking says Salão Horizonte is occupied that day. The demo seed fixes that booking at 15 Dec 2026, which will soon be past; the test inserts its own booking relative to today instead of relying on it.
- **Budget:** 0 KB JS.
- **Risk:** low. `next` must stay restricted to same-origin paths (open-redirect check).

### V2. Design tokens foundation (M)

- **Goal:** one type scale, spacing, radius, elevation and role colours (§3); no green primary actions `[A:ds]`.
- **Screens:** `app/globals.css` and every `*.module.css`. Visible change everywhere, but layouts are unchanged.
- **Acceptance:**
  - At most 10 distinct `font-size` values outside `globals.css`.
  - At most 4 radii, at most 3 shadows.
  - No hex literal in modules (CI grep).
  - Primary buttons use `--cor-accao`; contrast of at least 4.5:1 on every text and fill pair (axe).
  - Monospace is gone from history and audit lists.
- **Budget:** 0 KB JS. CSS must not grow more than 5 KB gzipped in total.
- **Risk:** broad visual diff. Land it in two PRs (tokens plus visitor modules, then dashboard modules) and screenshot-compare in V0.

### V3. Truthful search (M–L; fold into slice 60 if 60 starts first)

- **Goal:** the answer to the product sentence is visible above the fold `[A-3][R-§4.2]`.
- **Screens:** `/procurar`: H1, summary bar plus popover `Sheet`, sort `ChipRow`, `DateState` per card and per resource, nearest-free-dates empty state (new definer function plus SQL tests per role), keyset «Ver mais».
- **Acceptance:**
  - At 390 the first result card starts above 844 px.
  - With a date set, every venue card shows «Livre» or «Ocupado» from the database.
  - Without JS, filters still submit.
  - The empty state offers 3 dates that are actually free, proven by a `tests/sql` case.
  - Anon sees only the public fact (definer function, no booking rows) `[C:empty-result]`.
- **Budget:** 0 KB JS. One extra query per search; time it at p95 on the seeded 100k fixture if one exists.
- **Risk:** query cost of nearest-dates. Bound it to 60 days and 3 results.

### V4. Profile that books (M; does not wait for V2, it uses today's tokens and V2 re-tokens it)

- **Goal:** price, date state and action together, on both mobile and desktop `[A-2][A-9][R-§4.10]`.
- **Screens:** `fornecedor/[slug]`: two-column desktop with sticky panel, date acknowledgement, visitor booking card, 44 px month nav, fact row, `Price` with unit and minimum, trust block with sample thresholds, View Transitions, service-profile availability line.
- **Acceptance:**
  - At 1440 the booking panel stays visible while scrolling the gallery and reviews.
  - At 390 the sticky bar shows price, unit and the date state.
  - The LCP gate still passes on the parceiro page.
  - No stat appears with a sample under 3.
- **Budget:** 0 KB JS.
- **Risk:** the LCP regression from a larger hero. Keep heroSm on mobile.

### V5. Home and shell (M; depends on V2, real photos `[RD O4]`)

- **Goal:** a short, confident, multi-vertical shop window (§4.1, §4.2).
- **Screens:** `page.tsx`, `page.module.css`, `SupplierCard.tsx` v2, footer with newsletter.
- **Acceptance:**
  - Home is at most 3,500 px at 390.
  - The LCP element on mobile is text.
  - The «Com datas livres neste sábado» rail is hidden when it has fewer than 4 results.
  - No card without a photo appears in rails.
  - Every footer link is 44 px tall.
  - The newsletter works without JS and handles duplicates gracefully.
- **Budget:** 0 KB JS. `/` is already in the LCP gate (`scripts/check-lcp-budget.sh:181`, with `/procurar` and the parceiro page); it must stay green with the new hero.
- **Risk:** the copy is the owner's call. Ship with the current H1 if undecided.

### V6. Category and zone pages (L; = slice 60 "landing pages")

- **Goal:** navigation and SEO entry points generated from rows (§4.4).
- **Acceptance:**
  - Every active category with supply has a page.
  - Breadcrumbs carry `BreadcrumbList` JSON-LD.
  - Pages are keyset-paginated.
  - The sitemap excludes empty combinations.
  - The route JS is the shared base only.
- **Risk:** thin pages while supply is low. Keep them `noindex` until at least 3 parceiros.

### V7. Photo quality (M)

- **Goal:** no empty boxes; honest fallback for no-photo parceiros `[A-9][R-§4.8]`.
- **Screens:** `PhotoUpload.tsx` (dominant colour at upload, in the browser), a media migration (column plus RLS unchanged), `SupplierCard` compact variant, profile gallery.
- **Acceptance:**
  - New uploads store a colour, and pages paint it before the image loads.
  - The no-photo card is at most 120 px tall at 390.
- **Budget:** about 0.3 KB added to the existing upload client chunk, on the painel photo route only.
- **Risk:** existing photos have no colour. Fall back to `--azul-100`.

---

## 6. Metrics

Collected with the existing event tracking (slice 13), admin metrics (slice 14) and SpeedInsights. No new third-party trackers.

| Metric | Today | Target |
|---|---|---|
| Mobile LCP, p75 real users (SpeedInsights) on `/`, `/procurar`, profile | Lab only | ≤ 2.5 s on all three |
| Route JS, gzipped (`check-js-budget.sh`) | 176.7–179.2 KB | No visitor slice adds more than 0.5 KB |
| Home height at 390 | 5,185 px | ≤ 3,500 px |
| First result above the fold at 390 | No (filters 550 px) | Yes |
| Zero-result searches, and the share recovered via a suggested date or zone | Not measured | Track; recovery ≥ 30% |
| Search → profile click-through | Not measured | Baseline at launch, +20% after V3 |
| Profile → booking request started (signed in, or via «Entrar e continuar») | Not measured | Baseline, +25% after V1 and V4 |
| Gated sign-in completion (arrived at `/entrar?next=` → reached `next`) | Not measured | ≥ 60% |
| Sub-44 px interactive elements on audited routes | 11 kinds | 0 (V0 check) |
| axe serious and critical violations on the 5 key routes | No test | 0 |
| Distinct font sizes / radii in CSS | ≈40 / 17 | ≤ 10 / 4 |

---

## 7. Sequencing with the readiness plan

- **V1 is a launch must-fix (readiness E8).** V0 is readiness E9.
- **V4 belongs in M5**, before soft launch: it is the page every recruited parceiro is shown and every client books from.
- **V2 and V5 belong in M7**, after soft launch and before any paid marketing, so the home page is built on real inventory and real photos. Until then, V1 keeps the current home truthful (pickers limited to categories with supply).
- **V3 and V6 fold into slice 60** after launch, unless more than events is marketed at launch. In that case, pull V3 forward.
- **V7 can run any time after V2.**

## 8. What not to do

- **No hero slideshow, generated imagery, count-ups, reveal-on-scroll or staggered fade-ins.** They cost bytes and LCP, hide content from crawlers and screen readers, and let marketing promise more than the inventory delivers `[R-wao:motion][R-wao:perf][R-wao:truth]`.
- **No AI prompt-style search box.** One structured search everywhere. The assistant is slice 68, ships paused, and needs privacy text `[R-wao:clutter][RD]`.
- **No pink, copper, green or gradient accents; no green primary buttons; no gradient text** `[C:colour][R-wao:colour]`.
- **No webfonts, Facebook pixel, heavy auth SDK on public routes, or map library.** The budget has 1–3 KB of headroom `[A:meas][R-wao:perf]`.
- **No unitless prices, and no "abaixo da média" or "mais popular" badges** unless computed on the server from real rows above a sample threshold `[R-§4.3][R-wao:truth]`.
- **No follower counts, view counters, or paid placement presented as merit.** Sponsored means «Patrocinado» `[R-wao:trust][R-§4.4]`.
- **No WhatsApp-first CTAs, and no phone numbers in free-text descriptions** `[R-§4.5]`.
- **No availability computed in the page.** No "free" shown from an anon query that RLS empties `[C:availability][C:empty-result]`.
- **No OFFSET pagination and no all-listings hub pages** `[C:keyset][R-wao:perf]`.
- **No floating support button over content; no community or reels feed** `[R-wao:a11y][R-wao:inspiration]`.
- **No legal copy written or "tidied" by an agent** `[C:no-legal-text]`.
- **No renaming of public routes (`/fornecedor`, `/painel`) inside a UX slice.** User copy says «parceiro»; URL changes need redirects and their own slice `[C:pivot]`.
- **No category or vertical names hard-coded in components.** Pills, rails, pickers and landing pages read rows `[C:categories]`.
