# Slice 84 — the parceiro page lists each service once

**Status:** in review (branch `slice/84-one-services-list`).
**Migration:** none.
**Source:** `59-appointments-and-home-services.md` (59b, D7) and `82-profile-polish.md`.
**Effort:** S. Server markup only: no client component, no script.

**Changes for people:** a parceiro that books by time shows its services once, under «Serviços e
preços», where one is chosen with «Marcar». The second copy of the list, further down, is gone.

## The problem

59b put the services to choose from in the booking section, under a list that already had them,
each with its own «Marcar». Slice 82 made the two look alike. On a phone the page said everything
twice, with the opening hours in between.

## Decisions

1. **«Serviços e preços» is the one list**, and where a service is chosen. It already had every fact
   of the other, plus the description, the capacity and the services booked by request.
2. **A parceiro that only books by time has no booking section until a service is chosen.** Then
   the section shows that service with its price, length and place, the days and the times.
3. **`#reservar` is still the next step**, wherever it is: with no service chosen it is the heading of
   the list, so the panel's button, the phone's bar and links already sent keep working. What the
   booking section said at the top (a refusal, an accepted proposal) is said there. The phone's bar
   steps aside while the list is on screen, as it does for the form.
4. **«Escolher outro serviço» goes to `#precos`**, the list, with nothing chosen. On a parceiro with
   both kinds of service `#reservar` was the form for the others; while bookings are paused, the
   panel. A parceiro with one service has no other to choose, so no link.
5. **A parceiro with both kinds of service** keeps the request form for «Outros serviços». One line
   above it points at the list for the services with «Marcar».
6. **The cancellation policy moves into the panel** for a signed-in client of a parceiro that only
   books by time, where a visitor already read it. With a service chosen it is in the booking
   section, above the box that accepts it, as before.
7. **The chosen service's price says its minimum** («mín. 10») when it is per person, as the list does.

8. **A refused appointment lands on its message** (found in review). The redirect went to the free
   times whatever the reason. A phone number, an unticked box or a withdrawn service is said at
   `#reservar`, up to 2 000 px above the screen; now the redirect goes there.
9. **An accepted proposal says to choose the service first** when the list is the next step.

Form fields and URL parameters are unchanged. Venues, parceiros that only take
requests and example profiles are unchanged.

## Acceptance

- [x] On a parceiro that only books by time, and on one with both kinds, each service booked by time
      appears once and has one «Marcar», signed in and signed out.
- [x] With a service chosen, the section shows its name, price, length and place, and the free times;
      booking one still works, also without JavaScript.
- [x] «Escolher serviço», in the panel and in the phone's bar, lands on the list, below the header and
      with the first «Marcar» next in the keyboard's order, at 320, 390 and 1280 px.
- [x] «Escolher outro serviço» lands on the list with nothing chosen.
- [x] A refusal that names no service is shown above the list, and a refused appointment lands on its message.
- [x] The page of a venue and of a parceiro that only takes requests is the same as before.
- [x] No client component added; the JS (180 KB) and LCP (2.5 s) budgets pass.
- [x] `npm run typecheck`, `npm run lint`, `npm run test:unit`, `npm run test:integration` and the browser suite pass.
