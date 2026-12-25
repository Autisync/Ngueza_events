# Slice 79 — photo quality (V7)

**Status:** in review.
**Migration:** 0076 (`media.dominant_colour`, a `#rrggbb` or nothing). RLS unchanged. Apply
**before** the deploy (see Rollout).
**Source:** `ux-visitors.md` §3.5 (photo treatment), §4.5 (gallery), §5 V7. Builds on slice 76
(V5, home and shell, which added `SupplierCard` v2 and promised the compact variant as a new
prop) and slice 43c (V1).
**Copy:** written in «parceiro» wording, so it merges cleanly beside PR #87.

## The problem

1. **Empty boxes while photos load.** Every photo frame showed the same pale blue ground
   until the image arrived. On a phone on mobile data, a gallery or a list of cards is a
   column of identical blue boxes for a second or two (plan §3.5, `[R-§4.8]`).
2. **A parceiro with no photo took a photo's space to show a drawing.** On `/procurar` its
   card was a 3:2 tile with the category's icon and name, about 260 px tall at 390 px, for no
   information a short row could not give (`[A-9]`).
3. **A profile with no photo opened on a 16:9 box holding the same drawing**, pushing the
   name about 220 px down a phone, and said nothing about why there was no photo.

## Decisions

### The colour is read in the browser, at upload (`PhotoUpload.tsx`, `lib/photo-colour.ts`)

- `PhotoUpload` already redraws every photo through a canvas (to strip EXIF and scale it to
  2,560 px). After drawing, it copies that canvas into a 32 × 32 canvas
  (`imageSmoothingQuality: 'high'`) and reads those 1,024 pixels. Reading the full-size canvas
  would cost a phone about 20 MB of pixel data for the same answer.
- **Dominant, not average.** `dominantColour()` counts pixels in 512 bins (3 bits per
  channel) and returns the average of the fullest bin. The average of a whole photo is the
  same muddy brown for most photos; the fullest bin is the wall, the sky, the tablecloth.
  Pixels under half opacity are skipped, ties go to the bin filled first (so one photo
  always gives one colour), and an empty buffer gives `null`.
- The colour goes to the server **beside the object key** in the existing record step
  (`POST /api/painel/foto`). The server receives seven characters and never a pixel. The
  upload is still browser → signed URL → storage (CLAUDE.md).
- No colour when the browser cannot decode the file (the original is sent as before) or has
  no `createImageBitmap`. Pages then show the pale blue ground.
- **A malformed colour is dropped, not refused.** By the time the record step runs, the
  photo is already in storage. Refusing it over a cosmetic field would leave an orphan
  object and a failed upload, so the route keeps only what `photoColour()` accepts and
  stores `null` otherwise.

### Stored as one checked column (`0076`)

- `media.dominant_colour text`, nullable, no default, with
  `check (dominant_colour ~ '^#[0-9a-f]{6}$')` (`media_dominant_colour_hex`).
- **The check is a wall.** The value is written into a `style` attribute on public pages, so
  nothing but a lowercase `#rrggbb` may be stored, whoever writes it. That includes the
  owner, an administrator and the superuser. `photoColour()` applies the same rule before the
  insert and again before every render, so a bad value would have to get past all three.
- **RLS unchanged.** The column follows its row: `media_owner_write` lets a parceiro write it
  on their own photos only, and `media_public_read` shows it exactly where the photo is shown
  (not for an unpublished listing, not for a hidden photo). `media` has table-level grants
  (0062), so the new column inherits them; anon still cannot update anything.
- The colour is not frozen by `media_guard_identity`. Nothing in the app updates it after
  insert, but a future backfill of older photos (see Open questions) would need to.

### Pages paint it before the image (`photoGround()`, `--foto-cor`)

- Server components set the colour as a CSS custom property through
  `photoGround(colour)`: `style="--foto-cor:#0b4f8f"`, or no attribute at all without a valid
  colour. The CSS modules decide where it is painted, with the old ground as the fallback:
  `background: var(--foto-cor, var(--cor-fundo-suave))`. Photos from before 0076 look exactly
  as they did (`--azul-100`).
- Painted on: the `SupplierCard` frame and image (`/procurar`, the home rails), each slide of
  the profile gallery, the home category tiles that use a parceiro's cover (the static
  legacy tiles keep their ground), and the painel photo grid, so a parceiro sees what clients
  will see while a photo loads.
- A solid background is not an LCP candidate, so this cannot move LCP. It costs no client
  JavaScript: the reads are server-side (`lib/search.ts` reads the cover's colour once per
  card shown, in the final select, not once per candidate row).
- **The design-token guard gets one exception, by name.** Visitor pages carry no inline
  style (slice 74). `style={photoGround(<identifier>)}` is now allowed and nothing else is:
  another helper, an object literal inside the call, or a second style on the same line still
  fail (`tests/unit/design-tokens.test.ts`). The colour is data from the media row, not a
  design choice, so no token can hold it.
- **Colours outside blue are photo content.** A brown or green ground appears only behind
  the photo it comes from, for the moment before that photo appears. It is a preview of the
  photo, not an interface colour, so the blue-and-white rule (which governs the interface) is
  not broken. Every text over a photo still sits on `--cor-veu`, whose contrast is computed
  against white (the worst case), so a dark ground only helps.

### The compact no-photo card (`SupplierCard`, `noPhoto="compact"`)

- **A new prop, opt-in.** `noPhoto?: 'tile' | 'compact'`, default `'tile'`, so
  `<SupplierCard hit priority />` and every other V5 call render byte for byte as before
  (unit test). `/procurar` passes `noPhoto="compact"`. A card with a drawable photo is the
  same whatever the prop says. The home rails never show a card without a photo (V5), so they
  need nothing. V6's category pages and V3's results should pass it when they merge (Open
  questions).
- **The row** (plan §3.5): a 72 px square on `--cor-fundo-suave` with the category's icon,
  then the name (one line, ellipsis), «✓ Verificado» or «Exemplo» beside it, where and how
  many plus the rating on one line, the price with its unit, and the date state when given.
  **No category tags:** the square already says what kind of parceiro it is, and the plan asks
  that the category not be repeated. Same link, same heading level, same date-state slot as
  the photo card.
- **At most 120 px at 390 px:** 98 px without a date state, 118 px with one and a long name
  (measured; see Hand check). The three fact lines use the tighter line-height, and the date
  line is a flex line, so the paragraph's own 16 px strut adds nothing. Without those two
  rules it was 126 px.
- In a multi-column grid (≥ 640 px) the compact card keeps its own height
  (`align-self: start`) instead of stretching to the photo card beside it.

### Honest fallbacks on the profile (`app/fornecedor/[slug]/page.tsx`)

- **No hero frame without a photo to put in it.** The 16:9 box with the category drawing is
  gone. A profile with no photo opens on its name, and the seals row says
  **«Ainda sem fotografias»**, as it already says «Ainda sem avaliações».
- The seal appears only when the parceiro truly has none. If photos exist but cannot be drawn
  (image delivery not configured, as in local development), the page shows no frame and makes
  no claim.
- Each slide is painted with its own colour while it loads; the counter («1 / 3») and the
  caption stay on the veil.
- The painel's no-photo note now says what that looks like: a small card with the category
  icon in search, and no place in the home page highlights. Both are true (the home rails
  require a photo since V5).

## Accepted trade-offs

- **Existing photos have no colour** and keep the pale blue ground until they are uploaded
  again. A backfill would need the pixels, and the server never touches pixels (Open
  questions).
- **The colour is chosen by the uploader's browser**, so a parceiro could send any valid
  colour for their own photo. The worst outcome is an odd ground behind their own photo for a
  moment; the check stops anything that is not a colour.
- **Compact cards leave white space in a desktop grid row** next to a photo card. Reordering
  the results to group them would change the keyset order; stretching them would draw a
  72 px square in a 400 px box.
- **About 0.3 KB more on the painel photo route only:** the upload chunk is 2,637 → 2,959
  bytes gzipped (+322). No visitor route gets any of it (unit test: the only client module
  importing `lib/photo-colour.ts` is `PhotoUpload.tsx`).

## Rollout

1. **Apply 0076 before deploying this build** (`scripts/apply-migrations-from.sh`, from a
   checkout of this branch; it runs `--single-transaction`). The new build writes and reads
   the column, so deploying first would fail every photo upload and every page that reads
   media.
2. The previous build keeps working with the column present: it names its columns on every
   media insert and select. `tests/migration-0076.sh` replays its statements after the
   migration. Adding a nullable column with no default rewrites nothing (the rehearsal checks
   that `media` keeps its relfilenode), and the check reads every row (all null) once.
3. `set local lock_timeout = '5s'`: behind a long transaction holding `media` the migration
   gives up and rolls back instead of queueing and stalling every read behind it. If that
   happens, run it again. The rehearsal holds a lock to prove it.
4. `scripts/live-migration-status.sh` reads 0076 as applied when the column exists and the
   check is validated.
5. After deploy: upload one photo from the painel and check that the row has a colour
   (`select dominant_colour from media order by created_at desc limit 1`, read-only), and that
   its card on `/procurar` shows that colour while the image loads.

No new environment variable, no new third-party script, no change to the upload path.

## Acceptance

- [x] New uploads store a colour, computed in the browser: an end-to-end upload on a local
      build stored `#1266b5` for a photo that is 70% `#1266b5` (hand check). Unit tests for
      `dominantColour()`. Integration tests for `recordPhoto` as the owner, and that a
      stranger cannot write one.
- [x] Pages paint the stored colour before the image loads: with image responses held back
      5 s, each slide's frame showed its own colour (`rgb(11, 79, 143)` and the others) while
      every image was still pending (hand check). Unit tests on the card's markup.
      Integration tests for the visitor's reads (search cover, profile gallery, home tile),
      only once the listing is public.
- [x] Existing photos fall back to `--azul-100`: no `style` attribute without a colour, and the
      frame computes to `rgb(227, 238, 249)` (hand check, `/fornecedor/casa-da-baia`).
- [x] The no-photo card is at most 120 px tall at 390 px: 98 px, and 118 px with a date state
      and a long name.
- [x] `SupplierCard`'s V5 API is unchanged: the compact card is the opt-in
      `noPhoto="compact"`, and the default output is identical (unit test).
- [x] Honest fallbacks on the profile: no empty frame, «Ainda sem fotografias» only when there
      are none.
- [x] No image is processed or stored on the app server; the upload path is unchanged.
- [x] 0076: only a lowercase `#rrggbb` is ever stored, per role (`tests/sql/76_media_colour.sql`:
      superuser, owner, other parceiro, visitor, administrator). RLS and policies are
      unchanged. Rehearsal: `tests/migration-0076.sh`. The status script has the 0076 line.
- [x] 0 KB on visitor routes: every visitor route stays at 177 KB gzipped
      (`check-js-budget.sh`, 2 KB headroom, as on the base). About 0.3 KB (+322 B) on the
      painel photo upload chunk only.
- [x] LCP no worse. Same LCP element as the base on both pages the slice changes, measured
      alternately against the base build on the same machine with CI's environment (no image
      delivery, seeded catalogue). Profile: the description paragraph, 192 px higher now that
      the empty frame is gone (base runs 2,516–2,684 ms, branch 2,514–2,554 ms). `/procurar`:
      the first card's text (base median 1,810 ms, branch 1,613 ms). `/`: 1,665 and 1,635 ms
      (base 1,624 ms). The machine was loaded by parallel agents during these runs, and the
      profile sat at the edge of the 2.5 s budget on the base build too; slice 74 finding 6
      records the same bimodal behaviour.
- [x] `npm run gates` green; CI greps (OFFSET, enums, float money, server-only with
      `lib/photo-colour.ts` on the `pure=` list, design tokens, «parceiro», «projecto») pass.

## Hand check (25 Dec 2026)

Production build (`next start`) against a local database seeded with
`WITH_REFERENCE=1 WITH_DEMO=1`. Three demo listings were given photo rows: two with colours,
one without (a photo from before 0076). Images came from a local imgproxy stand-in, and
uploads went to a local S3 stand-in that accepts presigned PUTs. The painel was signed in with
a locally minted token for the Horizonte owner, on a local test listing with a v4 id (the
demo ids fail zod's `uuid()` in the upload route, which predates this slice). Chromium at
390 × 844 and 1440 × 900; axe on every screen.

| Screen | 390 × 844 | 1440 × 900 |
|---|---|---|
| `/procurar` (2 no-photo, 3 photo parceiros) | compact cards 98 px, photo frames carry their colour, the one without a colour shows `--azul-100`; no horizontal scroll; axe: no serious or critical; same without JavaScript | compact cards 98 px, top-aligned in the grid; no horizontal scroll; axe clean |
| `/procurar`, compact card with a date state added | 118 px (126 px before the line-height fix) | 118 px |
| `/fornecedor/espaco-mirante-viana` (3 photos, coloured) | with images held 5 s: the frame shows `#0b4f8f`, all three images pending; no horizontal scroll; axe clean | slides coloured; axe clean |
| `/fornecedor/casa-da-baia` (photo without colour) | slide ground `rgb(227, 238, 249)`; no `style` attribute | — |
| `/fornecedor/salao-horizonte-talatona` (no photo) | no hero frame; seals: «✓ Parceiro verificado», «Ainda sem avaliações», «8 anos de actividade (declarado)», «Ainda sem fotografias»; 3,104 px; axe clean | no hero frame; axe clean |
| `/` | 3,175 px; category tiles and rail cards carry their cover colours; no horizontal scroll; no new element under 44 px; axe clean | 2,575 px; axe clean |
| `/painel/<id>/fotos` (signed in) | upload of a PNG that is 70% `#1266b5`: re-encoded to JPEG in the browser (1,585 B PUT to storage), row stored with `dominant_colour = '#1266b5'`, grid frame painted `rgb(18, 102, 181)`; no horizontal scroll; axe clean | grid frame painted; axe clean |

Interactive elements under 44 px on these screens all predate this slice and were not changed
here:

- the profile's «✓ Parceiro verificado ⓘ» 184 × 32, «Entre na sua conta» 135 × 18, «Criar
  conta» 80 × 18 and «Denunciar este parceiro» 154 × 17 (as slice 76 recorded; V4 owns them);
- the footer's newsletter consent checkbox (24 × 24) and its label (18 px tall);
- short footer links such as «Belas», 35 px wide but 44 px tall;
- the dashboard shell's 40–42 px controls on the painel (signed-in plan).

Also seen, not changed: at 320 px the V5 footer's newsletter form makes `/` and `/procurar`
345 px wide. 320 px is outside the 390 px check, and the form belongs to slice 76.
