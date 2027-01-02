---
name: NGUEZA
description: A day, a sentence and a true answer, in flat blue and white.
colors:
  accao: "#0a56c4"
  accao-hover: "#084aa8"
  accao-pressao: "#07377f"
  balcao: "#07377f"
  banda: "#041c42"
  foco: "#1a70e0"
  dia: "#4f9bf0"
  selecao: "#8fc4f8"
  tag: "#cfe5fc"
  fundo-suave: "#e1effe"
  fundo-alt: "#f1f8ff"
  fundo: "#ffffff"
  texto: "#0b1f3a"
  texto-2: "#35495f"
  texto-3: "#475d76"
  linha: "#d3e4f6"
  livre: "#1b6b4e"
  livre-fundo: "#dff0e8"
  aviso: "#8a5d0e"
  aviso-fundo: "#f8efdc"
  erro: "#b3402b"
  erro-fundo: "#f8e7e2"
typography:
  display:
    fontFamily: "Sofia Sans, system-ui, sans-serif"
    fontSize: "clamp(2rem, 1.75rem + 1.1vw, 2.875rem)"
    fontWeight: 800
    lineHeight: 1.08
    letterSpacing: "-0.015em"
  headline:
    fontFamily: "Sofia Sans, system-ui, sans-serif"
    fontSize: "clamp(1.5rem, 1.4rem + 0.45vw, 1.875rem)"
    fontWeight: 800
    lineHeight: 1.15
    letterSpacing: "-0.015em"
  title:
    fontFamily: "Sofia Sans, system-ui, sans-serif"
    fontSize: "1.25rem"
    fontWeight: 800
    lineHeight: 1.15
  body:
    fontFamily: "Sofia Sans, system-ui, sans-serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.6
  label:
    fontFamily: "Sofia Sans, system-ui, sans-serif"
    fontSize: "0.9rem"
    fontWeight: 600
    lineHeight: 1.5
rounded:
  sm: "12px"
  md: "16px"
  lg: "28px"
  pill: "999px"
spacing:
  "1": "4px"
  "2": "8px"
  "3": "12px"
  "4": "16px"
  "5": "24px"
  "6": "32px"
  "7": "48px"
  "8": "64px"
  "9": "80px"
components:
  button-primary:
    backgroundColor: "{colors.accao}"
    textColor: "{colors.fundo}"
    rounded: "{rounded.sm}"
    padding: "8px 20px"
    height: "44px"
  button-primary-hover:
    backgroundColor: "{colors.accao-hover}"
  button-on-band:
    backgroundColor: "{colors.fundo}"
    textColor: "{colors.accao}"
    rounded: "{rounded.sm}"
  chip:
    backgroundColor: "{colors.fundo}"
    textColor: "{colors.texto-2}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    padding: "0 16px"
    height: "44px"
  chip-selected:
    backgroundColor: "{colors.fundo-suave}"
    textColor: "{colors.accao-pressao}"
---

# Design System: NGUEZA

The look of every page, public and signed in, as built up to slice 93. Read it
before changing anything a person sees. The values live in `app/globals.css`;
this file says what they are for. If a value here differs from the stylesheet,
the stylesheet is right and this file needs correcting in the same pull request.
What the product is, for whom and what may be claimed is in `PRODUCT.md`.

## Overview

**Creative North Star: "The day on the counter"**

NGUEZA answers one question: is it free on that day? So the day is the picture.
A large numeral stands behind the people or beside the answer, a strip of
fourteen days runs under it like a shop counter, and the chosen day is a white
leaf that opens into the page below. The search is a sentence with blanks to
fill in, not a form.

Everything else stays quiet so that the day can be loud. Titles are short and
of a modest size. Blue fields are flat and end in a hard edge. Dashboards use
the same three things (a date, a sentence, a button) and then plain lists.

**Key characteristics:**

- One date, one sentence and one button open a screen.
- Blue and white only, flat, with hard edges between fields.
- One typeface, Sofia Sans, at the same few sizes on every page.
- A line above a section instead of a box around it.
- Real people by trade, never as a stand-in for a parceiro.

## Colors

Blue on white, from near-black navy to the palest sky. The client fixed this.

### Primary

- **Action blue** (`--cor-accao`, #0a56c4): the one filled button, links, and
  the blue field at the head of a page (`--cor-faixa`, the same value).
- **Counter blue** (`--cor-balcao`, #07377f): the strip of days under the field.
- **Night** (`--cor-banda`, #041c42): the footer.
- **Day blue** (`--cor-dia`, #4f9bf0): the home page's numeral. It is a drawing
  and never carries words. On a dashboard the date is the answer, so there it
  is the lighter #8fc4f8, which keeps 3:1.

### Neutral

- **Ink** (`--cor-texto`, #0b1f3a), then `--cor-texto-2` for supporting text and
  `--cor-texto-3` for hints. There is no lighter text than that.
- **White** (`--cor-fundo`) is the page. `--cor-fundo-alt` (#f1f8ff) is a quiet
  block, `--cor-fundo-suave` (#e1effe) a hover or a place with no photo.

### State

Green, amber and red say free, warning and refused. They always come with the
word. They are never decoration and never the colour of an ordinary action.

### Named rules

**The Role Rule.** A stylesheet names a role (`--cor-accao`), never a step of
the ramp (`--azul-600`) or a hex value. Every pair of text and ground is listed
in `scripts/check-design-tokens.mjs`, which fails under 4.5:1.

**The One Button Rule.** A screen has one blue button: what the page is for.
«Entrar» and «Criar conta» are quiet links.

## Typography

**Every text:** Sofia Sans, weights 400 to 800, with the phone's own font until
it arrives. It is the family the logo's letters are drawn in, it is narrow
enough for Portuguese labels in a menu, and its figures have a shape of their
own, which matters on a site made of dates.

The file is `app/sofia-sans.woff2`, 16 KB, kept to the characters Portuguese
uses. `scripts/build-font.py` builds it.

### Hierarchy

| Token | Size, phone to desktop | For |
|---|---|---|
| `--texto-3xl` | 32 to 46 px, 800 | The title of a public page; the sentence on the day |
| `--texto-2xl` | 24 to 30 px, 800 | A section of a public page; the title of a dashboard page; a large figure |
| `--texto-xl` | 20 px, 800 | A dashboard section or card |
| `--texto-nome` | 18 to 22 px, 800 | A parceiro's name; a date in a list |
| `--texto-lg` | 18 px | A lede; the main button of a page |
| `--texto-base` | 16 px, 400 | Reading text, every field and button |
| `--texto-sm` | 14.4 px, 400 to 700 | Hints, labels, menus |
| `--texto-xs` | 13 px, 600 or 700 | Badges and units |
| `--texto-mini` | 12 px | A word in a calendar cell, a chart's axis. Nowhere else |
| `--texto-dia`, `--texto-data` | up to 464 and 208 px | The day itself, public and on a dashboard |

### Named rules

**The Modest Title Rule.** No words are larger than 46 px. When a screen needs
more force, give it the day, more space or a shorter sentence, not larger words.

**The Same Steps Rule.** No size outside the table, in a stylesheet or inline.
The token check reads every file under `app/` and fails on one.

**The Weight Rule.** Titles and figures are 800, labels 600 or 700, reading text
400. Hierarchy comes from weight and colour before it comes from size.

Figures in columns, prices and counters use `font-variant-numeric: tabular-nums`.
Fields are never under 16 px: an iPhone zooms the page in on smaller ones.
Sentence case everywhere; no spaced capitals above a title.

## Layout

- Phone first. The gutter is 16 px, then 32 px from 860 px. Content stops at 1240 px.
- Spacing is the 4 px scale above. Space between sections is larger than space inside one.
- Every control is at least 44 by 44 px. Nothing scrolls sideways except a strip of days or a row of chips.
- Public page: blue field, strip of days where there is a date, then white.
- Dashboard: blue sidebar on a desktop, a row of pills on a phone; the day; then sections under a 2 px line. Requests come first.
- At most one line of explanation under a title.

## Elevation & Depth

Flat. Depth comes from one field of colour standing in front of another: the
numeral, the people, the strip. Shadows belong to what really floats: the
header, a sheet, a menu (`--elev-1`, `--elev-2`), and a card or button under the
pointer. No gradients on a field, no glow.

## Shapes

- 12 px on buttons, fields and tiles; 16 px on cards and the header; 28 px on a
  sheet; pill on chips and badges.
- Blue fields, strips and dashboard sections have square corners.
- The chosen day is rounded at the top only and runs into the page below. The
  logo's N is that same leaf, used twice.

## Components

- **The day** (`app/page.module.css`, `app/dash/day.module.css`): numeral,
  sentence, button, strip. The numeral sits behind the strip and ends where the
  strip starts. The home page's strip names days and claims nothing; a parceiro's
  says «livre», «pedido», «reservado» or «bloqueado» under each.
- **The sentence** (`app/ui/sentence.module.css`): a search written as a
  sentence. Each blank is a real field, in blue with a 3 px line under it.
- **Button** (`app/ui/Button.tsx`): primary (blue), secondary (white with a blue
  border), quiet (words only), destructive (red), and white on a blue field. It
  darkens under the pointer and shrinks to 97% when pressed.
- **Chip** (`app/ui/Chip.tsx`): a white pill; chosen, it is pale blue with a
  blue border.
- **Field**: white, 12 px corners, one thin border, its label above it in 600.
  Focus is a 3 px blue ring, white on a blue field. An error says what to do.
- **Parceiro card** (`app/SupplierCard.tsx`): photo, name, zone and capacity,
  price in blue. With no photo, a pale tile with the category's drawing.
- **Figure** (dashboards): label, number, note, under a thin line. No box, no icon.
- **Sheet** (`app/ui/Sheet.tsx`), **pager** (`app/ui/Pager.tsx`), **date state**
  (`app/ui/DateState.tsx`): use these before drawing another.
- **Icons** (`app/icons.tsx`): drawn on 24 px with a 1.75 px line, in the colour
  of their text. An icon stands beside a word, not in a coloured square.
- **Motion**: 150 to 300 ms, on opacity, transform and colour only. It answers
  a touch or a choice; nothing moves for show. Reduced motion stops it.

## Do's and Don'ts

### Do:

- **Do** open a screen on what the person needs next, with the date if there is one.
- **Do** write in Portuguese from Portugal and Angola, and always «parceiro».
- **Do** look at a changed screen at 390 and 1440 px before showing it.
- **Do** keep pages within 180 KB of JavaScript and 2.5 s. A second font file does not fit.
- **Do** make every control work without JavaScript.

### Don't:

- **Don't** add a colour that is not blue, except for a state.
- **Don't** make words larger to fill space.
- **Don't** use stock or generated pictures for a parceiro. No photo is shown as no photo.
- **Don't** invent a parceiro, a review, a number or a hurry.
- **Don't** put content in rows of identical cards with an icon on top.
- **Don't** use gradients, glow, or text over a bare photo.
- **Don't** change a legal text as part of a design change.
