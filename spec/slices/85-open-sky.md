# Slice 85 — the open sky: a new look for every page

**Status:** for review (branch `slice/85-ceu-aberto`). Not pushed, not deployed.
**Migration:** none.
**Asked for by:** the owner, 31 December 2026: a full visual update of every page, «more modern,
transparent, conceptual, user-friendly». Blue and white only, brighter.
**Effort:** L. Look only: no route, query, permission, price or legal text changes.

**Changes for people:** the site is a bright sky with panes of clear glass. On the home page six
people stand in it; point at one and that person rises, with a label that says what they do.

## Rules this slice changes (please confirm)

These were written down earlier; the owner's request replaces them. Everything else stands.

| Was | Is |
|---|---|
| Solid bands, no gradient (slice 74, plan §8) | One sky, `--ceu*` in `app/globals.css`; no module writes a gradient of its own |
| Opaque header, no blur (slice 76) | A floating bar, 84% white, blurred. Ink on it clears 4.5:1 even over the footer, checked in `PAIRS` |
| System fonts only (plan §3.2) | One 15 KB title font, our own origin, preloaded, `font-display: swap`. Body text is still the phone's own |
| No photo in the home hero (slice 76) | Six cut-outs, 13 to 16 KB each on a phone. The H1 is still the largest first paint |
| Nothing longer than 300 ms (slice 80) | 520 ms (`--duracao-4`) for the home crowd alone |

## Decisions

1. **Tokens first.** The blue ramp, radii, shadows and type steps move in `app/globals.css`; pages
   follow. New: `--cor-vidro` (glass), `--ceu`, `--ceu-aberto`, `--ceu-lado`, `--ceu-chao`.
2. **The crowd has no JavaScript** (`app/HomeCrowd.tsx`, `app/crowd.module.css`). Each person is
   drawn once and linked once; the link is cut to that person's outline with `clip-path`, so where two
   overlap the one under the pointer is the one that rises. The outlines stay still while the pictures
   move, so nobody flickers at an edge. A tap on a phone opens the link and lifts nobody.
3. **What a person links to is a row.** Name and page come from the open category; a category that is
   not open leads to the waiting list. No name, price or claim is put on a person.
4. **The people and the category pictures are generated illustrations of a trade.** They never stand
   for a parceiro and never appear on a parceiro's card or page. A real parceiro's cover still wins
   over them in the categories.
5. **Signed-in areas** (`/conta`, `/reservas`, `/painel`, `/admin`) share one deep-blue floating
   sidebar over a pale sky, with cards of glass. The first tile that waits for an answer is filled.
6. **Reduced motion:** the label changes, nobody moves.

## Changing the crowd

Outlines and label positions in `crowd.module.css` were measured from the pictures in
`public/pessoas`. A new picture needs new numbers.

## Phone weight (added when CI measured LCP over budget)

- `public/pessoas/grupo.*` is the six cut-outs drawn as one picture, for
  screens under 860 px, where nobody rises. Kept under
  14 KB, one round trip. Change a cut-out and draw it again.
- `public/categories/grande/*-s.*` are the tiles at phone size.
- `--desfoque` is `none` under 860 px; the glass is 84% white either way.
- `cssChunking: 'graph'` keeps dashboard styles off the public pages.
- The title font holds the letters Portuguese titles use, no more.
- The tiles' pictures and the visit counters wait for the page's load.
