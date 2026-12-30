# Slice 80 — visitor polish and one motion system

**Status:** in review (branch `slice/80-visitor-polish-and-motion`).
**Migration:** none.
**Source:** three design audits of the signed-out pages (taste, impeccable, Emil Kowalski's
motion rules), merged into one plan; screenshots of 28 routes at 390 and 1280 px against a
seeded database.
**Effort:** M. CSS, one server component and about 300 bytes of inline script. No client
component, no dependency.

**Changes for people:** the home page is shorter and calmer, with one dark block (the footer)
and one filled button; a card's photo is only the photo; the rails run to the screen edge on a
phone; the phone menu, the filter sheet and a pressed button now answer the finger; nothing
loops for decoration; and a form takes one tap, not two.

## The problem

- **Motion had no system.** Two durations and one curve were tokens, but the card photo zoomed
  over a literal `0.5s`, the empty state looped for ever on a literal curve, the waitlist
  spinner used `0.7s`, and nothing checked any of it. The token checker covered colour, type,
  radii and shadows, not motion.
- **Hover motion fired on touch.** A tap on a phone triggered the card lift and the tile lift,
  and after Back the card stayed lifted. Keyboard focus lifted and zoomed cards too.
- **Overlays appeared from nowhere.** The phone menu (`<details>`) snapped open; the filter
  sheet's veil snapped on and off.
- **The focus ring vanished on the navy bands.** `--azul-500` on `--azul-800` is under 3:1.
- **The home page repeated itself.** «Paga directamente ao parceiro» was a step and a fact; the
  parceiro pitch was a second dark band; the hero named «ao canalizador», which no row offers.
- **Small things.** «✓ Verificado» and the rating were drawn over the photo; the no-photo card
  was a short tile in a grid of tall ones from 640 px; the rails stopped short of the screen
  edge at 390; the footer's uppercase tracked labels and two long link columns made it about
  1,000 px tall on a phone; a signed-out visitor's menu offered three account links that lead
  back to /entrar; an expired session was announced in red, like an error; a slow form could be
  sent twice.

## Decisions

1. **Direction.** A calm local marketplace: blue and white, mostly flat, the parceiro's photo,
   price and free dates doing the selling. Dials: variance 4, motion 3, density 4.
2. **Motion is functional only.** It confirms a press, shows where an overlay came from, keeps
   what does not change still, and never delays content or loops for decoration. No scroll
   reveals, no staggered results, no image fade-in, no entrance on the H1 or on anything
   visible at load (the H1 is the mobile LCP element).
3. **One vocabulary, in `app/globals.css`:**

   | Token | Value | Used for | Reduced motion |
   |---|---|---|---|
   | `--duracao-1` | 150ms | press, hover colour, every exit | cut by the blanket rule |
   | `--duracao-2` | 220ms | menu entering, page fade entering, sheet leaving | cut |
   | `--duracao-3` | 300ms | photo zoom, sheet entering, empty-state pulse | cut |
   | `--duracao-giro` | 700ms | the waitlist spinner, the one allowed loop | one iteration |
   | `--ease-out` | (0.16,1,0.3,1) | everything entering, press, hover | n/a |
   | `--ease-in-out` | (0.77,0,0.175,1) | view-transition groups, the loader | n/a |
   | `--ease-gaveta` | (0.32,0.72,0,1) | the bottom sheet | n/a |
   | `--pressao` | 0.97 | buttons, pills, chips, rail tiles | **1** |
   | `--pressao-cartao` | 0.985 | whole supplier cards | **1** |
   | `--elevacao` | -2px | hover lift, mouse only | **0px** |

   No transition or entrance runs longer than 300 ms. Exits are faster than entrances.
4. **Reduced motion** sets the three movement tokens to rest and keeps the existing blanket
   rule, so state changes still show, instantly. The blanket transition rule stays until
   `provider.module.css` and the signed-in modules use the tokens (after slice 59).
5. **Hover movement only under `(hover: hover) and (pointer: fine)`.** Focus gets the ring and
   the border change, never a lift or a zoom. A touch gets a press.
6. **The focus ring is a role, `--cor-anel`.** Dark bands (hero, /procurar head, waitlist,
   ajuda, denunciar, footer) set it to `--cor-foco-inv` (white, 11.6:1 on the faixa, 17:1 on
   the banda); the white cards inside them (search card, sheet, waitlist card) set it back.
   A module may set `--cor-anel` and no other custom property.
7. **The phone menu** grows from its button over 220 ms (a keyframe on `[open]`: a
   `<details>` panel gives a transition no starting style); it closes instantly, and on Escape.
8. **The filter sheet** enters over 300 ms on the drawer curve and leaves over 220 ms; its veil
   fades in over 220 ms and out over 150 ms.
9. **Page changes.** The old page fades out over 150 ms, the new one in over 220 ms. The
   header and the /procurar filters are named groups, so they stay still.
10. **The empty state's rings expand once** over 300 ms and rest.
11. **The no-photo card at 640 px and up** takes the same frame as its neighbours (the icon on
    the pale ground in the 3:2 frame). A full-row span would leave holes or reorder the
    ranking.
12. **The hero subtitle is built from rows:** the rail's categories and the footer's zones with
    supply (`lib/home-copy.ts`). No category or place name in code.
13. **Busy forms.** The existing inline script marks a form that really posts (no handler
    prevented it, checked after the event) `aria-busy`, so its submit button takes no second
    tap; `pageshow` clears it. No client component.
14. **The checker enforces it.** `scripts/check-design-tokens.mjs` gains a motion pass and a
    3:1 ring check (see Acceptance).

## Accepted trade-offs and what is not here

- **No change to slice 59's files.** #100, #104 and #107 rewrite the profile and the booking
  screens, so these wait for the follow-up PR (after-59):
  1. Profile hero photo overlapping the band at 860 px and up.
  2. Profile copy: `Ligar {phone}`, `{name}, até {n} pessoas`, `Cancelamento: {policy.name}`
     (the doubled «política «…»»).
  3. Calendar past, today and empty-day states.
  4. White focus ring on the profile band.
  5. Calendar press `scale(0.94)` → `--pressao`.
  6. The sticky «Pedir reserva» bar sliding on phones.
  7. `perfil-painel` view transition on `--ease-in-out`.
  8. Turning the motion pass on for `provider.module.css` (remove `MOTION_EXEMPT`).
  9. Dropping the blanket reduced-motion `transition-duration` rule.
- **«fornecedores»** in the footer's «Condições para Fornecedores» link and in the newsletter
  consent text is legal and consent wording: it is the owner's, not in this slice.
- **The page loader bar** (globals.css) keeps its 1.1 s travel; it is the token file, not a
  module.
- **The signed-in modules** (reservas, painel, dash) keep their literal timings; they are
  outside the checker's MODULES.

## Acceptance

- [ ] `app/globals.css` defines `--duracao-3`, `--duracao-giro`, `--ease-in-out`,
      `--ease-gaveta`, `--pressao`, `--pressao-cartao`, `--elevacao`, `--cor-foco-inv` and
      `--cor-anel`; under reduced motion `--pressao` and `--pressao-cartao` are 1 and
      `--elevacao` is 0px.
- [ ] No `scale(0.98)`, `0.5s`, `0.7s` or `cubic-bezier(` remains in a visitor module; every
      press reads `var(--pressao)` or `var(--pressao-cartao)`.
- [ ] `node scripts/check-design-tokens.mjs` passes, and fails a literal duration, a literal
      curve, `transition: all`, a transition on a layout property, an endless animation outside
      the waitlist, and a `:hover` transform outside `@media (hover: hover)`
      (`tests/unit/design-tokens.test.ts`).
- [ ] The focus ring clears 3:1 on white, the quiet block, the faixa and the banda; it is white
      on the dark bands and blue on the white cards inside them.
- [ ] At 1280 with a mouse a card lifts 2 px over 220 ms and its photo zooms to 1.03 over
      300 ms; Tab shows only the ring and border; at 390 a tap presses to 0.985 for 150 ms
      with no lift.
- [ ] «Verificado» (check icon) or «Exemplo» sits beside the name in both card variants; the
      rating is in the location line; nothing is drawn over the photo.
- [ ] At 1280 on `/procurar?categoria=eventos` the no-photo card has the same frame as its
      neighbours and the order is unchanged; at 390 it is the 120 px row.
- [ ] At 390 both home rails and the /procurar sort chips run to the screen edge, the first
      item on the 16 px gutter, and `document.documentElement.scrollWidth` is 390. From 860 px
      the categories are a grid of bordered rows.
- [ ] The phone menu grows from its button over 220 ms, closes instantly, and Escape closes it
      with focus on the button. Signed out, it shows no «As minhas reservas», «O meu negócio»
      or «A minha conta».
- [ ] The filter sheet slides up over 300 ms on the drawer curve and down over 220 ms; the veil
      fades.
- [ ] The empty state's rings expand once and rest; below 480 px its buttons stack at one width.
- [ ] The home hero subtitle names seeded categories and zones; the search card straddles the
      band's lower edge; the H1 stays the LCP element; the facts row is gone and the verified
      count leads «Como funciona»; the parceiro pitch closes that band with a secondary button,
      so the footer is the only dark block and «Procurar serviços» the only filled button.
- [ ] The footer headings are sentence case; at 390 the NGUEZA and Legal groups wrap as rows
      and every link is still 44 px tall.
- [ ] A form that posts goes `aria-busy` and its submit button takes no second tap; Back
      clears it.
- [ ] /entrar's session-expired notice is neutral pale blue; errors stay red.
- [ ] No client component added; the JS budget (180 KB) and the LCP budget (2.5 s) pass.
- [ ] `npm run typecheck`, `npm run lint`, `npm run test:unit` green.

## Hand check at 390px

There is a browser smoke suite (slice 73) but no visual regression suite: the screens were
checked by hand at 390 and 1280 px against the seeded database (`WITH_REFERENCE=1 WITH_DEMO=1`,
plus a service parceiro and placeholder photos), before and after, route by route.
