# Slice 89 — the day: a new home page

**Status:** for review (branch `slice/89-the-day`). Not pushed, not deployed.
**Migration:** none.
**Effort:** M. The home page only; `/procurar` reads one more shape of `data`.

**Changes for people:** the home page opens on a day. A numeral as tall as the six people stands
behind them, a strip of fourteen days changes it, and the search is a sentence with blanks:
«Procuro salões de festas em Talatona para 80 pessoas».

## Rules this slice changes (please confirm)

| Was | Is |
|---|---|
| H1 «Encontre e reserve serviços em Luanda» | «De que precisa, e para que dia?»; the page title keeps the old words for search engines |
| The home page's sky, glass and glow (slice 85) | Flat blue and white with hard edges, on the home page only |
| Six category tiles and chips | One running list, each category with its picture in the line |
| A scrolling rail of cards | One large parceiro and a line-up of four (two on a phone), `app/HomeLineup.tsx` |
| Three numbered cards | A time axis: today, the hours to answer (from `booking_hold_window`), afterwards |
| «Quem precisa?» over the crowd | No label until someone is pointed at |

## Decisions

1. **No client JavaScript.** The strip is radio buttons named `data`; `:has()` shows the chosen
   numeral, one rule per day (`HOME_DAYS`, under test). A browser without `:has()` still searches.
2. **«Outra data» sends `data` empty** and uncovers a date field with the same name; `calendarDate()`
   takes the first one that is filled in.
3. **The strip claims nothing.** It names days. Only the line-up says «Livre», and only for
   parceiros `resource_is_free` returned.

## Acceptance

- [ ] Strip and «Outra data» reach `/procurar` with the right day, with JavaScript off too.
- [ ] 390 and 1440 px: axe clean, 44 px targets, no sideways scroll; «Procurar» in the first 844 px.
- [ ] LCP no worse than slice 88's home page.
