# Slice 90: the logo, a quieter home page, and help that answers

Asked for by the owner after seeing slice 89: «Explore por categoria» less
loud, a logo, discreet «Entrar» and «Criar conta», and a help page (and the
other plain pages) that is more intuitive, elegant and interactive.

## What changes

1. **Logo** (`app/Logo.tsx`, files in `public/marca/`). The N is one shape
   used twice: the rounded leaf a chosen day wears on the home page, and the
   same leaf turned half a circle. The client and the parceiro. The letters
   are Sofia Sans Condensed 800 (OFL) as outlines. Used in the header, the
   footer, both dashboards and the app icons; the `mark` icon is gone.
   - Two blues on white; white and light blue on dark; one-colour files for
     print. Nothing else recolours it.
   - The manifest's `theme_color` follows the brand blue, `#0a56c4`.
2. **Header**: signed out, «Entrar» and «Criar conta» are two quiet links.
   The blue button on a page belongs to what the page is for.
3. **Home, categories**: small cards, the photo behind, the name on it (two
   columns on a phone, three, then six). Replaces slice 89's running list and
   the `--texto-lista` size. The rest of the home page is as it was.
4. **/ajuda**: a search that answers while the person types (a GET form, so
   it works without JavaScript); «Em que passo está a sua reserva?», five
   steps with what is happening, what to do, and what to do if it goes wrong;
   the payment warning on its own band; the questions by subject; and the
   form, which asks for a booking reference only when the subject is one.
   The facts are the ones the page already stated; the answer window comes
   from `booking_hold_window('requested')`.
   - Every earlier anchor still works: `#como-funciona`, `#pagar`,
     `#verificado`, `#cancelar`, `#problemas`, `#contacto`, and
     `?assunto=…&ref=…#contacto` from emails.
   - `q` joins `SECRET_PARAMS`: what people type never reaches analytics.
5. **Legal pages**: the title on the blue band, the six documents as tabs,
   the sections beside the text (folded on a phone). Layout only. No word of
   any legal text is written or changed here.
6. **/pedir-orcamento, signed out**: the request starts as a sentence and its
   answers are carried through sign-in, as slice 43c already carried them.
7. **/entrar and its siblings**: the home page's people at their counter,
   on a desktop only.
8. **Page-head bands are flat blue** with a hard edge, replacing the sky of
   slice 85 on public pages. `--ceu-banda` and `--fim-banda` stay, empty.

## Load speed

The first version failed CI's 2.5 s budget by 20 to 95 ms. The first paint
waits one more round trip for every file, the document included, that does
not fit the first 14 KB, so:

- the logo is a file, not outlines written four times into each page;
- its component has no stylesheet: the dashboards use it too, and sharing one
  made every visitor load the administration's styles;
- the page loader's script (slice 51, unchanged) is in the document once
  (`app/PageLoader.tsx`).

## Not in this slice

Legal wording, prices, verification rules, the signed-in quote form, and the
dashboards beyond the logo.

## Checks

- `tests/unit/help-search.test.ts`, `tests/e2e/help-and-quote.e2e.ts`, and the
  visitor and header routes at every size.
- `/ajuda` ships one small client component (`HelpSearch.tsx`); the home page
  still ships none of its own.
