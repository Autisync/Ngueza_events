# Slice 91: the search page in the home page's language

Asked for by the owner after slices 89 and 90: /procurar should look like
the redesigned home page.

## What changes

1. **The day.** The band shows the day asked as the home page's numeral,
   behind the people; searching a trade that has a person (`lib/home-crowd.ts`)
   shows that person alone. A phone shows the numeral without the people:
   their picture was the last thing to paint, and raced the first parceiro's
   photo. Under it the strip of fourteen days: each is a
   link to the same search on that day, «qualquer dia» takes the date away,
   and a day further ahead gets its own leaf. Links carry `rel="nofollow"`.
2. **The search is the sentence**, with the same field names as before. On a
   phone it is the sheet behind «Alterar» (and «outra data»); from 980 px it
   stands under the strip. Budget and amenities stay in «Mais filtros».
3. **The results.** The first large, the rest beside and under it from
   980 px; on a phone the first large and the rest as rows, so twelve results
   take about 60% of the height they did. Ranking, count, sorts, prices and
   availability answers are the same data in the same order.
4. **The parceiro card** loses its box: photo, name in the title face, plain
   facts. It is shared, so the category pages show it too; their layout is
   unchanged.
5. **Nothing found.** When a day is taken, the nearest free days are leaves
   to tap. When there is nobody, the quote request comes first. Same facts
   and same ways out as before.

No client JavaScript is added. No query, ranking or availability rule changes.

## Checks

- `tests/e2e/search-page.e2e.ts`, the visitor routes at every size, and the
  load-speed and script budgets.
