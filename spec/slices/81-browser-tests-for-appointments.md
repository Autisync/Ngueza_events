# Slice 81 — browser tests for appointments and home services

**Status:** in review (branch `slice/81-browser-tests-for-appointments`).
**Migration:** none.
**Source:** `59-appointments-and-home-services.md` (59a–59d, all on main) and the suite of
`73-browser-smoke-and-accessibility.md`.
**Depends on:** 59d, 73.
**Effort:** M.

**Changes for people:** small ones. Several kinds of control on the slice 59 screens were under
44 px and are not any more; see «What the first run found». Nothing else changes on a screen.

## The problem

Slice 59 added hours, time off, booking by time, home services and category defaults. Its
rules are tested in SQL and in the integration tests, but no browser opened its screens:
each was checked by hand at 390 px. Two of its promises are about people's safety and are
kept by a page as much as by the database: that the street is not shown before the parceiro
accepts, and that home services stay closed until the owner opens them.

## Decisions

1. **Same suite, two files.** `tests/e2e/appointments.e2e.ts` and `tests/e2e/home-visits.e2e.ts`,
   as the projects `appointments-390` and `appointments-1440`. Each page they read gets the
   generic checks of slice 73 (answer, console, axe, 44 px, no sideways scroll) and then the
   facts of slice 59.
2. **Their own parceiros.** The demo seed has none that books by time, and other tests count
   its rows. `support/appointment-rows.ts` makes three verified parceiros, a category and a
   person with no business, once per width and named after the run, and removes them at the
   end with everything booked with them. What a killed run leaves is removed by the next one.
3. **Dates come from the database's clock**, read in Africa/Luanda: ten days ahead, and the day
   after. No sleep, and no date written in the tests.
4. **The home services switch is one row for the whole database.** Whoever tests it holds an
   advisory lock, so the two widths and two runs take turns, and puts it back as it was, also
   when the run is interrupted before its own cleanup. A run killed outright cannot, so the next
   one, on finding what it left, closes the switch before noting how it found it. The first test
   says it was found closed: the others set it themselves and would not notice.
5. **Elements are found by role, label and visible text.** Where a page has several of the same
   form, by the page's own anchors (`#reservar`, `#precos`, `#semana`, `#ausencias`), which the
   site links to. Never by class or position on the page.
6. **The 44 px check learns one case.** A link in the sentence beside a checkbox («Li e aceito os
   Termos de Utilização…») is a link in running text, as WCAG 2.5.8 allows. It sat in a
   `<label>`, which the check did not count as text. A link alone in a label is still measured
   (`checks.e2e.ts`).

## What is covered

| Screen | Behaviour |
|---|---|
| `/painel/[id]/horario` | closing before opening and overlapping intervals are refused by name and not saved; a week is saved, read on a fresh load and shown to visitors; time off is added, kept and removed |
| `/painel/[id]` | a service with duration, buffer, notice, start step and place is added, then edited |
| `/fornecedor/[slug]` | «Escolher serviço» leads to the services of a parceiro that only books by time |
| `/fornecedor/[slug]?servico=` | signed out: the exact list of free times, without the taken one and the time off, whose note is not in the page; a day off offers nothing; sign-in keeps the service and the day |
| `/fornecedor/[slug]?servico=`, `/reservas`, `/reservas/[id]`, `/painel/[id]`, `/painel/[id]/reservas/[bookingId]` | a client books a free time, and it waits with both |
| the same, at the client's home, **closed** | the painel does not offer the place; the client reads «em breve» and has no form; a form opened before it closed is refused and stores nothing |
| the same, **open** | the address form lists only the municípios served; the parceiro reads the município before accepting (on the request and on the two pages that list it), the street after, and no longer once the client cancels |
| `/admin/categorias`, `/admin/categorias/[id]`, `/registar-negocio` | the administrator sets a category's defaults; a new parceiro registers in it, corrects two refusals and finds the first service filled in |

## Accepted trade-offs and what is not here

- **The page after sign-in is opened by the test.** The suite has no password and no Supabase, so
  it reads `next` from the sign-in link and follows it as the signed-in person.
- **The erasure of the address after 30 days** is a job, tested in SQL and integration tests.
- **Appointments booked back to back by two people at once** stay with `tests/concurrency.sh`.
- **Slice 59 screens no browser test opens yet:** marking a time as occupied in the painel; the list
  of bookings that overlap new time off; the messages for a time that filled up or came too close
  while the form was open; registering at home only or as a venue; and what `/admin/categorias`
  says a vertical lacks. Their rules are in the SQL, integration and unit tests.
- **What stays in the database after a run:** log rows (`audit_log`, `events`), and the few
  rows `queue-rows.ts` and `setup.e2e.ts` keep on purpose. None is an appointment.
- **Order, price and photographs** of these parceiros are not judged; no screenshot is compared.
- **Service hours of one service** (59a's scopes) are seen, not edited.

## Rollout

Nothing to apply. `home_visits_open` stays off on live.

## Acceptance

- [x] Every screen above passes the generic checks at 390 and 1440.
- [x] Hours, time off and offerings are saved and read back on a fresh load.
- [x] A taken time and time off are not offered.
- [x] Sign-in keeps the service and the day.
- [x] Home services closed: not offered, not bookable, and refused when the form was already open.
- [x] The street is not in the parceiro's page before accepting.
- [x] A category's defaults reach a new parceiro's first service.
- [x] The switch is as before when the run ends, and its parceiros, bookings, category and people are gone.
- [x] The switch is found closed, as 0077 leaves it.
- [x] The street is gone from the parceiro's page once the client cancels.
- [x] Each important assertion was seen to fail (below).

## Seen to fail

Each behaviour was broken on purpose, in a copy of the database or in a local build, and restored.

| Broken | What failed |
|---|---|
| `booking_service_address` always shares the street | «before accepting»: the street is in the page |
| `appointment_free_starts` ignores the taken time | the list of free times; 10:00 is offered |
| `appointment_free_starts` ignores time off | the list of free times; 14:00 is offered |
| `bookings_guard_appointment_request` ignores the switch | the request goes through to `/reservas/[id]` |
| The painel offers «Em casa do cliente» while closed | the list of places |
| The sign-in link drops the service | no free times after sign-in |
| Closing before opening passes validation | «Terça-feira: A hora de fecho…» |
| The painel forgets the category's defaults | «Duração» is not 45 |
| `booking_service_address` still shares after the client cancels | «A morada do cliente já não está disponível.» |
| A page that lists the request carries the street | «before accepting» on `/painel/[id]` |
| The profile ignores the closed switch | «em breve» |
| The switch is left open before the run | «closed is how the run finds them» |
| Overlapping intervals pass validation | «Quarta-feira: Dois intervalos…» |
| Removing time off does nothing | «Ausência removida.» |
| The place of an edited service is lost | «1 h 30 min · À distância» |
| The painel's list shows only the start | «11:00–11:30 · 30 min» |

## What the first run found

All under 44 px, all fixed here:

- painel: «Remover» and the small buttons, «Fechado», the hours' scope links, the client's
  telephone and email on a booking, and «Cancelar esta reserva…»;
- `/registar-negocio`: «← Painel»;
- `/admin/categorias`: «Editar», and «← Voltar às categorias»;
- the parceiro's page: «Escolher outro serviço», and at 1440 the line that accepts the Termos.
  The appointment form now uses the same style as the other booking form.

No behaviour of slice 59 was found broken.
