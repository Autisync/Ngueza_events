# Slice 82 — the parceiro profile joins the visitor polish

**Status:** in review (branch `slice/82-profile-polish`).
**Migration:** none.
**Source:** the after-59 list of slice 80 (`80-visitor-polish-and-motion.md`), two findings of its
review, and a look at the booking section slice 59 added, at 390 and 1280 px.
**Effort:** S. CSS and server-rendered markup. No client component, no script, no dependency.

**Changes for people:** on a wide screen the photo and the booking card rise over the blue band;
the panel, the phone's bar and the booking section all name the same next step («Escolher serviço»,
«Escolher dia e hora», «Escolher a hora»), with the chosen service's own price; a day the parceiro
is closed no longer looks taken; today is marked; the cancellation box shows that it opens.

## The problem

- **The panel gave the wrong price.** With «Maquilhagem de noiva» chosen (45 000 Kz) the panel and
  the phone's bar still led with «a partir de 15 000 Kz», another service's price.
- **Three names for one step.** On a parceiro that books only by time the panel said «Escolher
  serviço», the phone's bar «Pedir reserva» and the section «Solicitar reserva». With a service
  chosen the button said «Pedir marcação», but it only scrolls to a calendar.
- **The list of services to choose from had no prices**, and each service had a filled button,
  twice on the page, louder than the one next step.
- **A closed Sunday was red and struck through**, the same as «ocupado».
- **On a parceiro with both kinds of service** the list of timed ones ran straight into a form
  about the others.
- **The cancellation box gave no sign that it opens**, and read «política «Política padrão NGUEZA»».
- **Focus and targets.** The ring on the band was 2.55:1 (axe does not check rings); the seal's link
  was 32 px tall and «O que quer dizer» 18 px; the gallery takes the keyboard, but its ring was
  clipped, so nothing showed.

## The after-59 list

1. **Hero over the band: done from 1024 px**, where the photo sits under the band; the booking card
   rises by the same 64 px so the two stay level. The rest is pointless on the merged page: below
   1024 px the photo is above the band and already touches it.
2. **Copy: done.** `Ligar {phone}`, `{name}, até {n} pessoas`, `Cancelamento: {policy.name}`.
3. **Calendar states: done.** Today has a border and says «hoje» to a screen reader. A future day
   without free times is a hairline cell. Past days were already plain text at AA contrast.
4. **White focus ring on the band: done**, 11.5:1.
5. **Calendar press: done**, `var(--pressao)`; also the month arrows, the times and «Marcar».
6. **The sticky bar: done, one way.** It slides up over 220 ms when it comes back and leaves at
   once. Leaving cannot be transitioned with CSS alone: the browser counts the scroll-driven
   animation that hides the bar as already applied, so no transition starts. That is
   also right, because the button it stands in for has just arrived. It never slides at load.
7. **`perfil-painel` on `--ease-in-out`: nothing left to do.** Slice 80's
   `::view-transition-group(*)` rule covers it.
8. **Motion pass on for `provider.module.css`: done**; `MOTION_EXEMPT` is gone.
9. **The blanket reduced-motion rule: kept.** `reservas`, `painel`, `dash` and `admin` still press
   with a literal `scale(0.98)`, and `dash` and `admin` slide a card, a chevron and the menu with
   literal timings. Without the rule those would move under reduced motion. It can go when those
   modules use the tokens.

## Decisions

1. **One name per step**, computed once (`nextStep` in `page.tsx`). A service with no hours, or a home
   service while those are closed, says so and offers «Ver este serviço».
2. **The day the panel names** is the day the times are shown for (`appointmentDay`, one rule for both).
3. **«Marcar» is outlined.** The one filled button is the next step.
4. **«Escolher serviço» stays in the panel on a wide screen.** The panel's button folds away while
   the booking section is on screen (slice 75), so that two filled buttons never meet. With shorter
   service rows that section can be in view at load, which hid the one action. The list has no
   filled button now, so there the panel keeps its own (found by slice 81's tests).
5. **The service comes first** in the booking section, then the cancellation policy, then the
   calendar. The policy is still above the box that accepts it.
6. **The suite's last exception is removed** (`tests/e2e/exceptions.ts`): the seal is a 44 px link
   with the 32 px pill drawn inside it.

Form fields, their names, the server actions and every anchor are unchanged.

## Found in review

1. **The phone's bar with a price range.** Now that the bar shows the chosen service's own price, a
   range such as «1 200 000 Kz – 3 500 000 Kz» ran under the button at 390 px. It wraps at its dash.
2. **A long service name** took six lines of the bar at 320 px. Two now; the panel has it whole.
3. **The picked day looked the same focused or not** (2.17:1): its own outline won over the ring.
4. **Focus behind the bar.** Tabbing through the calendar at 320 px put whole days behind the bar
   (WCAG 2.4.11). The page now scrolls clear of it.
5. **A web address in a description** made the page scroll sideways on a phone.

## Acceptance

- [ ] `node scripts/check-design-tokens.mjs` passes with `provider.module.css` in the motion pass.
- [ ] With `?servico=` the panel and the phone's bar show that service's own price.
- [ ] The panel's button and the phone's bar have the same words for a parceiro that books by time.
- [ ] A closed day is not red; today has a border; the legend explains both marks.
- [ ] Focus on the band is a white ring; the gallery shows a ring; the seal and «O que quer dizer»
      are 44 px tall.
- [ ] The phone's bar slides up over 220 ms on its return, never moves at load, and under reduced
      motion appears without moving.
- [ ] From 1024 px the photo and the booking card overlap the band by 64 px and stay level.
- [ ] No horizontal scroll at 390 px.
- [ ] No client component added; the JS (180 KB) and LCP (2.5 s) budgets pass.
- [ ] `npm run typecheck`, `npm run lint`, `npm run test:unit` and the browser suite pass.
