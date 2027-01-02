# Slice 93: one typeface, calmer sizes, and DESIGN.md

Asked for by the owner on 1 January 2027: «make sure fonts are not overly too
big and select a good font for the entire project», and a design guide.
**Migration:** none.

## What was wrong

- Two voices: a condensed title face beside whatever font the phone had, so
  the site looked different on every device.
- Titles reached 80 px on a desktop, on a dashboard too, and sections 42 px.
- Twenty pages showed 42 different sizes, many a fraction of a pixel apart,
  because the signed-in pages each wrote their own. They show 16 now.

## What changes

1. **Sofia Sans for everything**, chosen after trying seven families on the
   home page, a parceiro's page and a dashboard (Sofia Sans, Figtree, Familjen
   Grotesk, Hanken Grotesk, Instrument Sans, Schibsted Grotesk, Onest). It is
   the family of the logo's letters, the narrowest of them, and its figures
   have the most character. Open licence.
2. **Sizes.** Titles stop at 46 px, sections at 30 px, dashboard sections are
   20 px. The day stays the one large thing, about a quarter smaller. Small
   text goes from 12 to 13 px.
3. **One scale on every page.** Every size in the dashboards, the booking pages
   and the administration is a token now. `check-design-tokens.mjs` reads every
   stylesheet and page under `app/` and fails on a size or family of its own.
4. **DESIGN.md** records colours, type, layout, components and rules, and
   CLAUDE.md points to it. A test keeps its colours equal to the stylesheet's.

## Load speed

One file of 16 KB replaces one of 7 KB. It comes through `next/font`, so a
phone keeps it for a year; the old one was checked again on every page. To pay
for it, the file holds only Portuguese and one kerning for every weight, and
the people's picture on a phone is asked for first, being the last thing to
paint. Measured side by side on one machine, the home page's median is 2.52 s
against 2.51 s before.

## What does not change

No wording, legal text, booking rule, colour or layout. Emails keep their own
font. The logo is drawn, not typed, and stays.

## Acceptance

- [ ] Every page shows Sofia Sans, at 390 and 1440 px, with no sideways scroll.
- [ ] No words above 46 px; no size outside the tokens.
- [ ] LCP within 2.5 s and JavaScript within 180 KB in CI.
- [ ] DESIGN.md matches `app/globals.css`.
