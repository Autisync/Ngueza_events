# Slice 59 — appointments, home services, the first new verticals

**Status:** spec. 59a is built (branch `slice/59a-opening-hours-time-off-and-appointment-t`); 59b is built (branch `slice/59b-clients-book-a-time-the-service-chosen-i`, stacked on 59a); 59c is built (branch `slice/59c-home-services-client-address`, stacked on 59b); 59d is built (branch `slice/59d-what-it-offers-and-new-verticals`, stacked on 59c).
**Part of:** the marketplace pivot (`spec/pivot/plan.md`, row 59;
`spec/pivot/inventory.md` §1.3, §1.4, §4B, §5 "Registration" and "Offering
forms", §6 "Transactions" and "Address", §7.1).
**Owner decisions used:**
- 1 Dec 2026, plan §7 decision 1: open Casa e Reparações, Beleza e Bem-estar
  and Aulas e Explicações first. *Explicações escolares* and *Preparação
  para exames* stay closed until counsel lists their documents.
- 1 Dec 2026, decision 9: a home-based parceiro shows its area only, and the
  street after acceptance (done in slice 55).
- 17 Dec 2026: **every service vertical is bookable at launch.** Products
  come after launch. That makes this slice a launch blocker.
- Decision 10: «marcação» means an appointment, «reserva» a slot or space,
  and «parceiro» is the umbrella word.

**Split.** This is too large for one reviewable PR, so it ships as four
sub-slices, in order. Each one is expand-only and safe to apply before its
own deploy. Each one leaves the venue flow exactly as it is today.

| # | Sub-slice | Migration | Waits on |
|---|---|---|---|
| 59a | Opening hours, time off and appointment terms, set in the painel | `0077_appointment_schedules.sql` | — |
| 59b | Clients book a time: the service chosen in the form, free times, named refusals | `0078_appointment_bookings.sql` | 59a |
| 59c | Home services: the client's address, revealed to the parceiro after acceptance | `0079_booking_addresses.sql` | 59b; **Privacidade update (human)** before at-home bookings open on live |
| 59d | «O que oferece» at registration, offering defaults per category, opening the verticals | `0080_category_offering_defaults.sql` | 59a (it can land before 59b/59c) |

The visitor redesign round holds 0072–0076. This slice starts at 0077.

---

## The problem

NGUEZA can now *describe* any service. Slice 56 gave each offering a
booking model (`exclusive_slot`, `capacity_slot`, `on_request`), with
capacity counted per offering. But a client still cannot book one
properly:

- **The booking form never names a service.** `app/booking-actions.ts`
  `requestForm` has no `serviceId`, so every client booking resolves through
  the parceiro's legacy `supplier_type` (slice 56, "Not in this slice").
- **The client types an arbitrary window.** «Hora de início» / «Hora de fim»,
  default 09:00–12:00 for services, and `eventWindow` rolls past midnight and
  allows up to 7 days. A 30-minute haircut, a 3-hour cleaning or a 60-minute
  lesson has a *duration*. The client should choose a start, not invent an
  end.
- **There are no opening hours.** A barber's 03:00 request is accepted as
  readily as one at 10:00. There is no way to say «fechado ao domingo» or
  «de férias de 20 a 27». `blockForm` / `doBlockDate` need a `resourceId`,
  so a parceiro without a space cannot block anything.
- **Visitors cannot see free times.** `lib/provider.ts` `availability()`
  covers spaces only. For a service, the profile says nothing true about
  availability. An inline `not exists` over bookings as `anon` would say
  "free" every time, because RLS hides the rows (CLAUDE.md, "An empty result
  is not the same as no constraint").
- **Home services have nowhere to put the client's address.** The only
  location a booking knows is the parceiro's. Cleaners, plumbers and
  at-home hairdressers need the client's street. That street is personal
  data, and it must not sit on the undeletable booking row
  (`booking_events` is append-only, so bookings are never deleted).
- **Registration still assumes a venue.** «Salão Horizonte», «Via S8,
  Talatona», and a hint about «um espaço fica reservado o dia todo». One
  category decides everything, and nothing asks *where* the work happens.
- **A pending appointment request can outlive its own start.** A request
  made at 09:00 for 15:00 today stays «Pedido» until 09:00 the day after
  tomorrow (`booking_hold_window`: 48 h).

---

## The model in one table

| Word | Meaning | Where it lives |
|---|---|---|
| **Appointment offering** | A `capacity_slot` service with a `duration_minutes` | `services` |
| **Appointment** | A booking of an appointment offering. The client picks only its start; the database sets its end. | `bookings.appointment = true` |
| **Opening hours** | Weekly intervals in Luanda time, for the parceiro or for one offering | `provider_working_hours` |
| **Time off** | Dated periods when the parceiro, or one offering, takes no new requests | `provider_time_off` |
| **Occupied time** | One unit of capacity used off-platform, such as a walk-in or a phone booking. It is an ordinary `blocked` booking of the offering. | `bookings` (unchanged mechanism) |
| **Place of service** | Where the work happens: `at_provider`, `at_client` or `remote`. Null means not stated, which is every existing service. | `services.service_place` |
| **Service address** | The client's street for one `at_client` booking. It can be erased, and it is never stored on the booking row. | `booking_addresses` |

Venues, every `exclusive_slot` offering and every booking with no service
keep exactly today's behaviour. `tests/sql/01_constraint.sql`,
`tests/concurrency.sh` and `tests/concurrency-fulfilment.sh` stay
unchanged and green in every sub-slice.

---

## Decisions

### D1. Availability for appointments is decided in Postgres, in three layers

The rule stays as it is today: **a request does not hold; a hold is
counted.** What is new is what a *request* may ask for.

1. **At request time** (client INSERT of a `requested` booking of an
   appointment offering), a trigger:
   - **derives** `ends_at := starts_at + duration_minutes`, and copies the
     offering's `buffer_minutes` onto the booking. The client never sends an
     end time;
   - refuses a start inside the offering's notice period
     (`bookings_notice`);
   - refuses a window that does not lie inside one opening interval of its
     Luanda day (`bookings_outside_hours`);
   - refuses a window that overlaps time off (`bookings_time_off`);
   - refuses a start that is not on a 5-minute boundary (`bookings_minute`).

   Each refusal is SQLSTATE `23514` (check_violation) with its own
   constraint name. `lib/db.ts` maps them, as slice 56 did for the others.
2. **At hold time** (entering `awaiting_payment`, `confirmed` or
   `blocked`), `bookings_enforce_concurrency` counts the pool exactly as
   slice 56 defined it. The one change: each booking occupies
   `[starts_at, ends_at + buffer_minutes)`. Every existing booking has a
   buffer of 0, so for them the range is identical. Still `23P01` /
   `bookings_service_capacity`, under the same per-parceiro advisory lock.
3. **For visitors,** SECURITY DEFINER functions return only the public fact
   (D5).

**Why opening hours and time off are not checked at hold time.**
- A hold is a step the parceiro takes (accepting a request, asking for
  payment, blocking a time). Refusing a parceiro's own step because of the
  parceiro's own preference adds nothing.
- Checking there would also make an hours edit retroactively break
  bookings already accepted.
- So opening hours and time off shape what clients can *ask for*. Capacity
  decides what can be *held*.

This matches today's venue model: a request for a held date is refused
early (the courtesy check), but only the constraint guarantees anything.

**Why not model time off as `blocked` bookings** (the inventory's first
idea):
- A `blocked` booking takes **one** unit of capacity. That is correct for
  «uma das equipas está ocupada» (occupied time, kept as such).
- It is wrong for «estou de férias». With three teams, one blocked booking
  leaves two free.
- A blocked booking with no service also counts only in the parceiro's
  shared pool. An offering with its own limit (slice 56) would ignore it.
- Time off means "closed", so it is its own table, checked as "closed".

**The RLS trap, named.** The request-time trigger must read time off, which
a client cannot see under RLS. Read as the client, the check would find
nothing and pass every request. So:
- the trigger stays **INVOKER**, so that `acting_as_end_user()` sees the
  real caller (0031/0033);
- it calls a SECURITY DEFINER helper, `appointment_refusal(service, starts_at,
  ends_at)`, which returns the name of the refusal, or null;
- the helper has a fixed `search_path`. An INVOKER trigger calls it with
  the writer's EXECUTE rights, so it is granted to **authenticated and
  service_role, never anon**, the same as `booking_fulfilment` (0053). It
  returns only the refusal name for an offering and a window, which a
  signed-in client learns anyway by trying to book, and only for an
  offering the caller could book: asked by a stranger about a hidden
  parceiro, a retired or a legacy offering, it returns null
  (`appointment_rules_readable`, 59b review). The allowlist test
  (`tests/sql/06_function_grants.sql`) names it as authenticated-only;
- a `tests/sql` case proves that a client request over time off **is
  refused**, which is the assertion the trap would silently flip.

**Who is exempt.** Administrators, the service role and migrations (as
`acting_as_end_user()` defines them). Also a parceiro's own `blocked`
bookings: occupied time may be recorded at any hour, because walk-ins
happen. A booking UPDATE that keeps its times and service is never
re-judged, the same rule slice 56 applied to capacity.

### D2. Appointment terms are columns on the offering (0077)

| Column | Type and check | Default | Who sets it |
|---|---|---|---|
| `duration_minutes` | integer, 5–720, multiple of 5 | null | parceiro |
| `buffer_minutes` | integer, 0–240, multiple of 5 | 0 | parceiro |
| `notice_minutes` | integer, 0–10080 (7 days) | 60 | parceiro |
| `slot_step_minutes` | integer in (10, 15, 20, 30, 60) | 30 | parceiro |
| `service_place` | text in (`at_provider`, `at_client`, `remote`), null | null | parceiro |

- **An offering is an appointment offering exactly when**
  `fulfilment_model = 'capacity_slot' and duration_minutes is not null`.
  - Without a duration it is booked as today: a free window with no service
    rules. That is every existing service.
  - Nothing is backfilled, because guessing a duration for live services
    would be inventing data.
  - On other models the columns are ignored, and the painel hides them.
- **Why the parceiro may set these** (unlike `fulfilment_model` and
  `concurrency_limit`, which stay admin-only from slice 56):
  - none of them lets a booking escape a capacity pool;
  - a shorter duration means more bookings, each one still counted;
  - a booking freezes its own `ends_at` and `buffer_minutes` when it is made,
    so a later edit never re-shapes it.
- **Buffer is time after**, such as travel or cleaning up. It counts against
  capacity but not against opening hours, so the last client of the day can
  end at closing time.
- **Audited.** `services_audit` gains `duration_minutes`, `buffer_minutes` and
  `service_place`. A duration change alters capacity, the way a price unit
  change alters a price (slice 53).
- **`service_place` is a closed mechanic**, like `fulfilment_model`. It is
  not a category, so a CHECK is right (CLAUDE.md forbids enums for
  categories and locations only).
  - Null means "not stated": no address is asked for and no place label is
    shown, which is today's behaviour. That is correct for a DJ, whose
    "place" is the client's event, already in the notes.
  - A parceiro who does both (a hairdresser at the salon and at home)
    creates two offerings. The at-home one usually costs more anyway.

### D3. Opening hours (0077)

`provider_working_hours(id, provider_id, service_id null, weekday smallint
1–7 ISO, opens time, closes time)`:
- **`opens < closes`, both on the same day.** An interval past midnight is
  two rows, and no appointment crosses midnight (see the trade-offs).
- **Several intervals per day** are allowed (a lunch break). There are at
  most 3 per day per scope, held by a trigger, so a parceiro has at most 21
  rows per scope.
- **No overlap within one scope,** held by an exclusion constraint over
  `(provider_id, coalesce(service_id, '00000000-0000-0000-0000-000000000000'),
  weekday, int4range(minutes of opens, minutes of closes))`. The `coalesce`
  is deliberate: in an exclusion constraint `=` never matches NULLs, so
  provider-level rows would never conflict with one another.
- **Scope:**
  - rows with `service_id` null are the parceiro's hours;
  - an offering that has rows of its own uses **only those** (for example,
    «ao domicílio só ao sábado»);
  - an appointment offering with **no hours at all**, neither its own nor
    the parceiro's, takes no appointment requests (`bookings_outside_hours`),
    and the profile says «Este parceiro ainda não definiu o horário». A wrong
    default would let clients book 03:00. Registration (59d) pre-fills
    Monday–Saturday 08:00–18:00, which the parceiro confirms.
- **Days are read in Africa/Luanda:** `extract(isodow from starts_at at time
  zone 'Africa/Luanda')`, and local times likewise. Angola has no daylight
  saving, but the SQL never assumes `+01:00` (inventory §3.4 found a JS
  literal doing exactly that).
- **RLS and grants:**
  - public read when the parceiro is public (`provider_is_public`), because
    the profile shows «Horário»;
  - the owner and administrators read and write;
  - grants: anon SELECT; authenticated SELECT, INSERT, UPDATE, DELETE (RLS
    narrows them); service_role all. They are listed in
    `tests/sql/20_table_grants.sql`.
- **Per resource: not in this slice, on purpose.**
  - In slice 59, spaces (`resources`) are used only by `exclusive_slot`
    whole-date bookings, which hours do not constrain (the venue flow is
    untouched).
  - When a resource-based time slot arrives (a vehicle or a room by the
    hour), `resource_id` can be added to this table as one more nullable
    scope, additively.

### D4. Time off (0077)

`provider_time_off(id, provider_id, service_id null, starts_at timestamptz,
ends_at timestamptz, note text null)`:
- **Shape:** `ends_at > starts_at`, at most 366 days long, and `ends_at >
  now()` on insert. There are at most 200 future rows per parceiro, held by
  a trigger. The painel lists them with keyset pagination on `(starts_at,
  id)`.
- **Scope:** `service_id` null closes the whole parceiro; otherwise only that
  offering.
- **Private.**
  - Only the owner and administrators read or write it. There is no anon
    grant.
  - The note is for the parceiro and is never shown to clients. Visitors
    learn only that a time is not offered (D5).
- **Adding time off over live bookings is allowed.**
  - Time off does not cancel anything. The painel then lists the overlapping
    requests and bookings: «Tem 2 marcações nesse período. Recuse ou cancele
    as que não puder fazer.»
  - Cancelling stays a person's act, with its reason and record (0045,
    0069).
- **The painel asks in dates.** The form asks «De» / «Até» (dates, with
  optional times; without times the days are whole). The server converts
  them to `timestamptz` in Luanda.

### D5. What visitors may know: three definer functions (0078)

These are SECURITY DEFINER, `stable`, with `set search_path = public`.
They are granted to anon, authenticated and service_role, and are on the
function allowlist. They answer only for an **active appointment offering
of a public parceiro** (`provider_is_public`). For anything else they
return nothing or false, never an error that tells the cases apart.

| Function | Returns | Bounds |
|---|---|---|
| `service_is_free(p_service uuid, p_starts_at timestamptz) → boolean` | Whether a request for that start would pass D1's request checks **and** a hold would fit the pool now | Any start from now + notice up to today + 60 days |
| `service_free_slots(p_service uuid, p_day date) → setof timestamptz` | The free start times of one Luanda day, on the offering's step grid inside each opening interval | `p_day` within today … today + 60; at most 96 rows |
| `service_free_days(p_service uuid, p_from date, p_days integer) → setof date` | The days in the range that have at least one free start | `p_days` ≤ 35 (a month grid); never before today |

- **One source of truth for the pool count.** The pool logic from slice 56
  (own-limit pool, or the parceiro's shared pool) moves into one definer
  function, `capacity_pool_count(provider, service, from, to, exclude_id)`.
  - `bookings_enforce_concurrency` and `service_is_free` both call it, so
    the visitor's answer and the database's refusal cannot drift. This is
    the slice-56 resolver pattern applied a second time.
  - It is not granted to any session role. Definer callers run it as its
    owner.
- **What leaks, and why that is acceptable.** A visitor learns whether a
  start time is free. That is the same class of fact as the venue calendar's
  free and taken days (0014). They never learn a count, a client, a reason
  or a time-off note. They cannot tell "full" from "closed" from "time off".
- **Cost.**
  - `service_free_days` is set-based: it generates candidate starts, then
    makes one pass over the parceiro's occupying bookings in the range. It
    does not run one `service_is_free` per slot.
  - It runs under a statement-level `set local statement_timeout = '1500ms'`
    in `lib/appointments.ts`, the plan's §3 budget for matching.
  - A `tests/sql` case times a month on the demo seed.
  - On a timeout the profile says «Horários indisponíveis agora. Escolha um
    dia para ver as horas.» and still lets the client pick a day.
- **Reused later.**
  - Search v2 / V3 (slice 60) can use `service_free_days` for truthful
    «livres» on service cards.
  - Projects matching (plan §3) needs `service_is_free` under exactly that
    name.
  - Neither is wired up in this slice.

### D6. Appointment bookings carry their shape (0078)

- **New columns on `bookings`:** `appointment boolean not null default
  false` and `buffer_minutes integer not null default 0 check (0–240)`.
  - Both are set by `bookings_set_shape` from the offering, like
    `blocks_calendar`. They are never taken from the client.
  - Both are kept on an UPDATE that keeps the provider, service and space
    (slice 56's "shape is fixed once made").
  - Both are added to `bookings_guard_columns`.
  - Every existing row reads `false` / `0`, so it is unchanged.
- **The derivation lives in its own definer function,**
  `booking_appointment_terms(provider, service, out appointment, out
  duration, out buffer)`. Like `booking_fulfilment`, the shape trigger
  calls it as the writer, so it is granted to authenticated and
  service_role, not anon. `booking_fulfilment`'s signature does not change:
  changing its OUT parameters would mean a drop and recreate under both
  booking triggers.
- **Pending requests answer before the start.**
  - For `appointment` bookings only, `bookings_guard_transition` caps
    `expires_at` for `requested` and `accepted` at
    `greatest(now(), starts_at)`.
  - `awaiting_payment` keeps its 24 h. Home services are often paid after
    the work, so capping that deadline at the start would expire legitimate
    "pay after" bookings.
  - Venue holds are unchanged.
- **Completion** stays `ends_at + 24 h` (0031). That is right for
  appointments too.

### D7. The booking form chooses a service (59b)

The form is server-rendered with **0 KB of new client JS**. The profile
route is near both budgets.

1. **Service.** On the profile, each appointment offering in «Serviços e
   preços» gets «Marcar», which links to `?servico=<id>#reservar`. The
   `#reservar` section shows the chosen offering, its price with unit
   (`Price`, slice 53 rows), its duration and its place («No espaço do
   parceiro», «Em sua casa», «À distância»).
2. **Day.** A month grid of links. Free days come from
   `service_free_days`, and month navigation reuses the venue grid's `?mes=`
   pattern.
3. **Time.** Radio buttons for `service_free_slots` on the chosen day,
   inside the POST form, with the label «10:30 – 11:00».
4. **The rest:** phone (unchanged), notes, the Termos tick, and for
   `at_client` offerings the address fields (59c). There is no «Número de
   pessoas» for appointments.
5. **POST `doRequestBooking`** sends `serviceId` and `startsAt` only. The
   database derives the end. `lib/booking.ts` `requestBooking` makes the
   courtesy check with `service_is_free` (not authoritative, like
   `resource_is_free` today). Each new constraint maps to an error:

| Constraint | Reason | pt-AO message |
|---|---|---|
| `bookings_outside_hours` | `fora_do_horario` | «Esse horário está fora do horário do parceiro. Escolha outra hora.» |
| `bookings_time_off` | `ausente` | «O parceiro não está disponível nesse período. Escolha outro dia.» |
| `bookings_notice` | `antecedencia` | «Essa hora está demasiado próxima. Escolha uma hora mais tarde.» |
| `bookings_minute` | `dados` | (generic) |
| `bookings_address_required` (59b) / `booking_address_outside_area` (59c) | `morada` | «Indique uma morada numa zona onde o parceiro atende.» |

- **Venues:** the form, the grid and the `resourceId` path are unchanged.
- **A non-venue parceiro with only legacy services** (no duration) keeps
  today's free-window form. It gains an optional «Serviço» select that posts
  `serviceId`, so the parceiro knows what was asked. Those offerings are
  `capacity_slot` without their own limit, so they share the parceiro's
  pool, exactly as a booking with no service does (slice 56). Capacity is
  unchanged.
- **`?servico=` that is not an appointment offering of this parceiro** is
  ignored. The page renders as if it were absent.

### D8. Occupied time for parceiros without a space (59b)

`doBlockDate` / `blockDate` accept a `serviceId` instead of a `resourceId`:
«Marcar horário ocupado» (date, from, to). It is a `blocked` booking of
that offering. It counts in that offering's pool, so with three teams it
takes one. The database already accepts this shape: slice 56's
`bookings_set_shape` gives it `blocks_calendar = false`, and the capacity
trigger counts it when it is inserted. Only the app is missing it. When the
pool is full the parceiro sees `capacity_full`.

### D9. The client's address for home services (0079)

`booking_addresses`:

| Column | |
|---|---|
| `booking_id` | primary key, references `bookings` **on delete cascade** |
| `client_id` | the booking's client (checked equal by trigger) |
| `location_id` | the município, an active `locations` row at município level |
| `address_line` | text, 5–300 characters |
| `reference_point` | text null, ≤ 200. «Ponto de referência» is how addresses work in Luanda |
| `access_notes` | text null, ≤ 500. Gate code, floor, «ligar ao chegar» |
| `created_at` | |

- **Required exactly for `at_client` appointments.**
  - A DEFERRABLE INITIALLY DEFERRED constraint trigger on `bookings`
    refuses, at commit, a client-made `requested` booking of an `at_client`
    offering that has no address row (`bookings_address_required`).
  - `requestBooking` inserts both rows in one transaction.
  - In 59b, before addresses exist, the same constraint name refuses
    **every** client request for an `at_client` offering (see Rollout,
    "why it is safe").
- **Inside the parceiro's area.** On insert, `location_id` must be in a zone
  the parceiro serves (`provider_serves_zone`, slice 55, the same rule as
  search and quotes). Otherwise the insert is refused with
  `booking_address_outside_area`. The form offers only those municípios,
  grouped by província.
- **Written once.** There is no UPDATE for anyone signed in. A client who
  got the street wrong cancels and asks again: the address is part of what
  the parceiro accepted.
- **Who reads it:**
  - **The client** reads their own row (RLS: `client_id = auth.uid()`).
    Their booking page shows it under «Local».
  - **The parceiro** has no SELECT policy. They read it only through
    `booking_service_address(p_booking) returns table(location_name text,
    address_line text, reference_point text, access_notes text, shared
    boolean)`, SECURITY DEFINER and granted to authenticated only:
    - the **município is always returned** to the booking's parceiro.
      Whether it is "in my area, worth accepting" is the decision the request
      asks them to make;
    - **the street, reference point and notes** are returned while the
      booking is `accepted`, `awaiting_payment` or `confirmed`, and for 7 days
      after `ends_at` when it is `completed` or `no_show` (to find the door
      for a late dispute). They are never returned after `rejected`,
      `expired`, `unavailable` or `cancelled_*`.
    - This is stricter than `booking_client_contact` (0034), which stays
      shared after any acceptance. An address is a door, not a phone number.
  - **Administrators** get the same function with `shared = true`, for help
    requests and disputes (35b).
  - **Nobody else.** Anon has no grant. The table is on the
    `20_table_grants.sql` list: authenticated SELECT and INSERT; no UPDATE
    or DELETE; service_role all.
- **Never copied elsewhere.**
  - Notifications, emails and `booking_events` carry the booking id and at
    most the município name («Novo pedido de marcação em Talatona»).
  - There is no audit trigger on the table.
  - `tests/unit/notify.test.ts` asserts that a booking with an address
    renders no street in any message.
- **Erased:**
  1. **Retention.** `purge_booking_addresses()`, on the daily cron
     (`/api/cron/daily`), deletes addresses 30 days after the booking's
     `ends_at`, or 30 days after it reached `rejected`, `expired`,
     `unavailable` or `cancelled_*`, whichever comes first.
     - One function, `booking_address_retention()`, holds the 30 days, so
       the Privacidade text and the job read the same number.
     - An `open` `support_requests` row whose `booking_ref` matches the
       booking postpones it until the request is resolved.
     - The function is granted to service_role only. Its count lands in
       the daily run's `job_runs` row (`bookingAddressesDeleted`; see
       "Decisions taken while building 59c").
  2. **Account erasure.** When a profile becomes `deleted`, a trigger
     deletes that client's addresses.
  - The booking row, its events and its money records stay (§38). Only the
    street goes.
- **No address book.** Each booking snapshots its own address (inventory §6,
  "defer an address book"). Prefilling from the client's last address can
  come later, as a read of their own rows.

### D10. «O que oferece» at registration, and offering defaults as rows (0080)

**Category defaults are rows.**
- `categories` gains three nullable columns:
  - `default_service_place`;
  - `default_duration_minutes`;
  - `default_price_unit`, a FK to `price_units`.
- A category with no value inherits from its nearest ancestor that has one
  (`category_offering_defaults(category)`, INVOKER).
- Administrators edit them at `/admin/categorias`.
- The painel's «Novo serviço» form pre-fills from them, for example:
  «Limpeza: em casa do cliente, 3 h, por serviço»; «Barbeiro: no espaço do
  parceiro, 30 min»; «Línguas: 60 min, por aula».
- This also settles slice 53's open item, "a neutral default unit in place
  of `'event'`": an offering in a category with a `default_price_unit`
  starts in that unit.
- Values for fresh databases go in a re-runnable seed,
  `seed/reference/05_category_offering_defaults.sql`, which sets only nulls
  (`... where default_x is null`), so it never overwrites an administrator's
  choice. On live, a person runs it once, or an administrator sets the
  values by hand.

**The registration step.** `/registar-negocio` gets a first fieldset,
«O que oferece?», with checkboxes. Several may be ticked:

| Choice | What it sets |
|---|---|
| «Um espaço para eventos, reservado por dia» | `supplier_type = 'venue'`, where the category allows it (category `venue` forces it and `service` forbids it, per `providers_guard_behaviour` 0047; `either` follows this box). Morada required. Visibility `public`. |
| «Marcações no meu espaço» | Morada required. Visibility `after_booking` (slice 55's default). |
| «Vou a casa do cliente» | «Onde atende» (municípios grouped by província, slice 55's control) required, defaulting to the business's município. Morada optional. If this is the only choice ticked, visibility is `area_only`. |
| «À distância (online)» | Morada optional. If this is the only choice, visibility is `area_only`. |

- **The step stores no new column.** Its answers decide what already
  exists:
  - `supplier_type`;
  - whether the morada is required;
  - `address_visibility`;
  - `provider_service_areas`;
  - the parceiro's opening hours, pre-filled Monday–Saturday 08:00–18:00
    unless the only choice is «Um espaço para eventos».

  The place of each offering is chosen per offering in the painel, from the
  category default.
- **No JS.** Every option is always shown. The server validates the
  combination against the category and returns field errors, for example:
  «Esta categoria é só para espaços: marque "Um espaço para eventos".»
- **Placeholders become neutral:** «Nome do negócio», «Ex.: Rua Direita do
  Camama, 12». The agenda hint about «espaço» and «serviço» goes. The
  painel overview's binary venue/service sentence becomes one sentence per
  offering kind present.
- **Capacity («quantas equipas») is not asked.** `concurrency_limit` stays
  administrator-only (slice 56). The painel says: «Atende 1 cliente de cada
  vez. Para mudar, fale com a equipa NGUEZA.»

**Opening the verticals is data, never code.**
- No migration, seed or deploy opens a category. An administrator opens a
  vertical at `/admin/categorias` (slice 52's audited toggle). The rollout
  below lists the order.
- 59d only checks that opening a vertical needs nothing else: its leaves
  have offering defaults, the units they use are active, and their document
  requirements exist (54a).
- `/admin/categorias` shows a warning, not a block, on a vertical with
  none: «Sem documentos pedidos (54a)», «Unidade "aula" inactiva».

### D11. Neutral copy where a booking is not an event (59b, 59c)

- **`lib/booking-labels.ts`:** labels per kind,
  `Record<'reserva' | 'marcacao', …>`, chosen from `bookings.appointment`.
  For example «Pedido de marcação», «Marcação confirmada», and
  «Faltam 3 dias» → «Hoje às 10:30» on the day. Retire `eventWindow`'s
  past-midnight roll-over and 7-day cap for appointments: they never call
  it.
- **`/reservas`, `/reservas/[id]` and the painel inbox and detail** show the
  time and duration for appointments («Ter. 15 dez · 10:30–11:00 · 30
  min»), and the place:
  - «No espaço do parceiro» with the slice-55 street, when shown;
  - «Em sua casa» with the address (59c);
  - «À distância».
- **Weather** stays only for bookings at the parceiro's premises or with an
  unstated place. It is never shown for `at_client` (NGUEZA does not geocode
  client addresses) or `remote`.
- **`lib/notify.ts`:** appointment emails say «marcação» and include the time
  and município, never the street (D9). Update the string tests in the same
  PR (`notify.test.ts`, `booking-labels.test.ts`, `onboarding.test.ts`;
  inventory §7.1).
- **Copy CI:** `scripts/check-copy.mjs` (43b) keeps «parceiro». This slice
  adds no new forbidden word.

---

## Accepted trade-offs

- **A request can still arrive for a time that a concurrent change just
  closed.** A client inserting a request at the same instant as the parceiro
  adds time off or shortens the hours may slip in. Requests do not hold, so
  the worst case is a request the parceiro rejects. Holds stay exact under
  the advisory lock.
- **Editing hours or time off never touches existing requests or
  bookings.** The painel lists the overlaps; a person decides.
- **No appointment crosses midnight.** Night work (security, events) stays
  on legacy windows or `exclusive_slot`. Overnight appointments, if ever
  needed, are a later change to D3.
- **The step grid is not enforced by the database,** only 5-minute
  granularity. A hand-made POST for 10:05 on a 30-minute grid is a valid
  request inside the hours, and harmless.
- **Buffer is after only.** Travel *before* the first job of the day is the
  parceiro's to absorb, for example by opening later.
- **No per-resource hours, and no named staff.** "Três equipas" is a number
  set by an administrator, not three calendars. `provider_members` and
  per-person calendars are slice 70.
- **No recurring appointments.** Weekly lessons are one booking each.
  Recurrence belongs to projectos or a later slice.
- **Cancellation tiers are still in days.** A same-day appointment's refund
  is computed by 0026's day tiers. Hours-based notice is slice 62 (policy
  engine v2), and its default values are set by people.
- **The free-start pattern is public**, as the venue calendar's taken days
  are. A competitor can watch a barber's Saturdays fill up. Hiding that
  would hide availability itself.
- **Addresses are free text.** There is no map, geocoding or distance
  pricing, and the area check is by município only.
- **The client cannot edit an address after asking.** They cancel and ask
  again, before acceptance, at no cost.
- **Existing services stay "legacy windows"** until their parceiro gives
  them a duration. There is no backfill.

---

## Conflicts with the visitor redesign round (slices 73–79)

| Their work | Overlap | How 59 keeps it small |
|---|---|---|
| **V4**, the profile that books (`app/fornecedor/[slug]/page.tsx`, sticky booking panel) | 59b changes the booking section and adds «Marcar» to the service list and «Horário» | All new markup goes in **`app/fornecedor/[slug]/AppointmentPanel.tsx`** and **`OpeningHours.tsx`** (server components) and `lib/appointments.ts`. `page.tsx` changes only in three places: parsing `?servico=`, one branch around the existing `<form>` (`appointment offering chosen ? <AppointmentPanel/> : existing form`), and the «Marcar» link. Whichever lands second merges those hunks. V4's mobile sticky bar CTA reads «Pedir marcação» when `?servico=` is set. 59a and 59d do not touch the profile. |
| **V5**, home and `SupplierCard` | Opening verticals adds categories to home pickers | Data only: the pickers already read rows. No file overlap. |
| **V3**, `/procurar` | Truthful «livres» for services | 59 does not touch `/procurar`. It provides `service_free_days` for V3 or slice 60 to call. |
| Migrations 0072–0076 | Numbering | 59 uses 0077–0080. If a V migration lands after 0077 on main, the numbers stay as reserved; `live-migration-status.sh` checks each by catalogue fact, not by order. |

Never touch the V branches or worktrees. Merge `main` into a 59 branch when
it moves; never rebase.

---

## Rollout (a person, on live)

Every sub-slice follows the same steps:

1. `./scripts/live-migration-status.sh` shows the previous migrations
   applied and this one `EM FALTA`.
2. Apply it from the PR branch checkout, **before merging**
   (`./scripts/apply-migrations-from.sh 00NN 00NN`).
3. Merge; Vercel deploys.

Each migration ships with:
- `tests/migration-00NN.sh`, a rehearsal on a database with data from
  before, proving the deployed build keeps working;
- a line in `scripts/live-migration-status.sh`;
- a block in `scripts/db-test.sh`.

**Why each migration is safe before its deploy:**
- **0077 (59a).**
  - Every new column is nullable or defaulted, and the two new tables start
    empty.
  - Today's build never writes them, and no trigger on `bookings` changes.
  - The rehearsal runs main's booking, painel and search queries before and
    after.
- **0078 (59b).**
  - The new request-time trigger acts only on client bookings that name an
    **appointment** offering. The 59a build never sends `service_id`, so it
    never makes one.
  - The concurrency change is identical for buffer 0, which is every
    existing row.
  - The new `bookings` columns default to `false` / `0`.
  - The functions are new.
  - The rehearsal makes 50 bookings with the old build's INSERT and checks
    each shape and count is unchanged.
- **0079 (59c).**
  - It replaces 59b's blanket `bookings_address_required` refusal with "an
    address must exist by commit".
  - The 59b build never offers `at_client` booking (D7 shows «Marcação em
    casa do cliente em breve — peça um orçamento»), so nothing it does
    changes.
  - The new table starts empty.
- **0080 (59d).** Three nullable columns on `categories`, and a new INVOKER
  function.

**After 59d deploys, opening the verticals** (administrator, at
`/admin/categorias`, each toggle audited):

1. **Casa e Reparações, Beleza e Bem-estar, Aulas e Explicações** were
   recorded as opened on live on 5 Dec 2026, with *Explicações escolares*
   and *Preparação para exames* kept closed. A person confirms this on the
   admin page and does not reopen anything.
2. Run `seed/reference/05_category_offering_defaults.sql` once, or set the
   defaults by hand. Activate the units those verticals use at
   `/admin/unidades` (`servico`, `visita`, `aula`, `m2` as the owner wants).
3. **The remaining service verticals** (Transporte e Mudanças, Auto, Comida
   e Catering, Tecnologia e Profissionais), per the owner's 17 Dec decision:
   each one once its document requirements are entered (54a,
   `/admin/documentos`). Keep *Transporte escolar* closed, like the
   school-tuition leaves, because it involves minors, until counsel names
   its documents.
4. **Do not open at-home (`at_client`) booking to clients on live before the
   Privacidade update below is published.**
   - 59c's code can be live before then. The switch is per offering:
     parceiros can set «Em casa do cliente» only once an administrator sets
     `platform_switches.home_visits_open` (a row, slice 37's kill-switch
     table).
   - The painel hides that choice while the switch is off. The database
     refuses `at_client` client requests while it is off
     (`bookings_address_required`, the same name, with the message «ainda
     não disponível»).

**To reverse:** each sub-slice's migration is additive, so roll forward. To
stop appointments without a deploy:
- an administrator turns off `home_visits_open`;
- parceiros remove durations, which returns their offerings to legacy
  windows;
- the existing `bookings_paused` switch (0039) stops all new requests.

---

## What the owner and the lawyer must add (not written here)

Legal text is a person's job (CLAUDE.md, "never automate"). This slice
writes none.

- **Privacidade** (blocks at-home booking on live):
  - NGUEZA now keeps the client's address for home services: address,
    município, reference point and access notes.
  - Why: so the parceiro can come to the client.
  - Who sees it: the parceiro sees the município when the request arrives
    and the street only after accepting, until 7 days after the service;
    the help team sees it for disputes.
  - How long: 30 days after the service or its cancellation, or longer
    while a help request about it is open. The owner may change the 30
    (`booking_address_retention()`).
  - Erasure on account deletion.
  - The legal basis under Lei 22/11.
- **Privacidade:** a parceiro's opening hours and free times are public.
  Time-off notes are private.
- **Condições para parceiros / Termos:**
  - the parceiro uses a client's address only to perform that booking, and
    never keeps or shares it;
  - conduct at a client's home;
  - what happens when nobody is home (a no-show at the client's address);
  - that opening hours and durations the parceiro publishes are offers that
    clients book against.
- **Cancellation policy wording and default values for same-day
  appointments.** Hours-based tiers arrive with slice 62. Until then the
  owner should know that a same-day cancellation falls in the «0 dias»
  tier.
- **Help page** (`/ajuda`, not a legal text but a promise): a «Serviços ao
  domicílio» section on safety, and what to do if the parceiro does not
  come. Any sentence about rights goes to the lawyer.
- **Counsel and the owner:**
  - the documents each newly opened trade must hold (54a rows), first for
    the at-home trades (limpeza, canalização, electricidade, estética,
    massagem), where a stranger enters a home;
  - when *Explicações escolares*, *Preparação para exames* and *Transporte
    escolar* may open (minors).
- **Owner decisions with the defaults this spec assumes** (confirm or
  change):
  1. Address retention: **30 days**.
  2. The parceiro sees the street **from acceptance until 7 days after the
     service**.
  3. Notice default **60 min**, step **30 min**, booking horizon for free
     times **60 days**.
  4. Appointment requests expire **at their start time at the latest**.
  5. Registration pre-fills hours **Mon–Sat 08:00–18:00**.

---

## 59a — opening hours, time off and appointment terms (0077)

**Changes for people:**
- Parceiros get **Horário e ausências** in the painel, plus four fields on
  each time-slot offering: «Duração», «Intervalo depois», «Antecedência
  mínima» and «Local do serviço».
- Clients and visitors see nothing new.

**Scope:** D2, D3, D4. Painel pages: `/painel/[id]/horario` (a weekly form:
7 days × up to 3 intervals, and «Fechado»; time off with a keyset list) and
`ServiceFields.tsx`. Also `lib/schedule.ts` (imports `server-only`).
`service_place = 'at_client'` is selectable only when
`home_visits_open` is on. 0077 widens the `platform_switches.key` CHECK
(0039) to admit `home_visits_open` and inserts the row, off. The existing
admin switches page shows it. Unlike the other two keys, «on» here
*allows* something, and the page says so in its label. The services
trigger reads the switch through a definer helper, so a parceiro's RLS
cannot hide it.

**Acceptance:**
- [ ] `services` has `duration_minutes`, `buffer_minutes`, `notice_minutes`, `slot_step_minutes` and `service_place` with the checks of D2. Existing rows read null/0/60/30/null; `updated_at` is unchanged (`tests/sql/77_appointment_schedules.sql`).
- [ ] The parceiro sets them by hand-made POST and through the form; anon cannot. `services_audit` records duration, buffer and place changes.
- [ ] `provider_working_hours`: `opens < closes`; at most 3 intervals per day per scope; overlapping intervals in one scope refused, including two provider-level rows (the `coalesce` trap); public read only for public parceiros; owner/admin write; another parceiro refused.
- [ ] `provider_time_off`: shape and caps of D4; owner/admin only, with no anon grant and no read by another signed-in user; the note never reaches a public query.
- [ ] `tests/sql/20_table_grants.sql` lists both tables with the grants of D3/D4; `10_catalog_rules.sql` passes (RLS on, no enum, no money column).
- [ ] `platform_switches.home_visits_open` exists and is off; `at_client` is refused for a parceiro while it is off (constraint `services_home_visits_closed`), and an administrator may still set it.
- [ ] The painel saves a week in one transaction (all or nothing), shows «Fechado» days, lists future time off with keyset «Ver mais», and lists the requests and bookings that overlap new time off.
- [ ] Integration (`schedule.test.ts`) runs as the owner, another parceiro, a client, a visitor and an admin.
- [ ] `tests/migration-0077.sh`: main's booking, painel and search queries return the same before and after, on a database with services and bookings.
- [ ] `live-migration-status.sh` knows 0077; `db-test.sh` runs the rehearsal; `spec/schema.sql` is regenerated.
- [ ] No visitor route changes; no new client JS.
- [ ] Hand check at 390×844 (painel horário, painel service form) against a seeded local DB, recorded in the PR.

**Decisions taken while building 59a:**
- **Both caps count under a per-parceiro advisory lock.** The 3-a-day and
  200-to-come counts are triggers; without the lock two concurrent saves
  each count only committed rows and both pass.
  `tests/concurrency-schedules.sh` runs 10 at once against each cap.
- **Hours are on five-minute marks** (`provider_working_hours_minute`), the
  grain 0078 checks a start on. `closes` may be `24:00`; the form writes it
  as «Até 00:00», and «De 00:00 Até 00:00» is the whole day.
- **An offering's hours and time off must belong to its own parceiro**
  (`provider_working_hours_service`, `provider_time_off_service`).
- **Time off:** a past period's note stays editable, even at the cap, but
  a period cannot be moved to end in the past (`provider_time_off_past`
  judges inserts and moved times only; the 200 cap judges only rows that
  join those still to come). The note is capped at 300 characters.
- **`home_visits_open()`** is a definer helper granted to authenticated and
  service_role, never anon. Only the move *into* `at_client` is judged: an
  offering already there keeps saving after the switch goes off, and the
  painel keeps it selectable for that offering, marked «fechado a novos
  serviços». 0079 is what refuses its requests then.
- **The painel sends terms only from a time-slot form** (`terms=1`). A
  form for a whole-date offering never resets them. A new offering shows
  them unless the parceiro is a venue (0053 gives it the parceiro's model).
- **«Horário e ausências» is in the painel menu** for every parceiro that
  is not a venue, and for a venue with at least one time-slot offering.
- **A business with no hours sees Mon–Sat 08:00–18:00 pre-filled and not
  saved**, with a line saying so. Nothing is stored until the parceiro
  saves (D3: no default that lets clients book 03:00).
- **An offering with no hours of its own shows the business's week.** To
  return it to the business's hours, the parceiro saves it with every day
  closed: an empty week deletes the scope's rows.
- **The overlap list** shows at most 5 open requests and bookings per period
  (`requested`, `accepted`, `awaiting_payment`, `confirmed`), each linked,
  with «E mais N» pointing to Reservas.
- **The grants test gained a section 5,** a list of tables with their exact
  anon/authenticated grants. New tables from 0077 on name theirs there.

**Review of 59a (25 Dec 2026).** Three findings, all verified and fixed,
each with a test that failed before the fix:

1. *Medium — two saves of one week kept both weeks.* `saveWeek` deletes the
   scope's rows and inserts the new week in one transaction, but the
   per-parceiro lock was taken only by the insert trigger, after the
   DELETE. Two saves at once (two tabs, owner and admin, a double submit):
   the second's DELETE ran on a snapshot without the first's new rows, so
   the scope ended with the union of both weeks, and both said «Horário
   guardado». **Fix:** 0077 gains `provider_working_hours_lock(uuid)`
   (INVOKER, `returns void`, execute for authenticated and service_role
   only), which the guard now calls and `saveWeek` calls *before* its
   DELETE; the DELETE, a later statement under READ COMMITTED, then sees
   and replaces what the first save committed. Test:
   `schedule.test.ts` «two saves of one week at the same moment» holds one
   save open by hand while `saveWeek` runs; it stored both intervals before
   and stores only the last week now. `77_appointment_schedules.sql`
   checks the function's grants.
2. *Low — the 200-to-come cap refused editing a past period's note.* The
   count ran on every UPDATE. **Fix:** it runs only when the row joins
   those still to come: an insert, a past period moved to end in the
   future, or a move to another parceiro. Test: at 200 to come, a past
   note is edited and a past period moved into the future is refused by
   name (`77_appointment_schedules.sql`).
3. *Low — no whole-day interval in the form.* «De 00:00 Até 00:00» was
   refused as backwards, while the database accepts 00:00–24:00 and the
   page shows a stored 24:00 as 00:00, so such a week could not be saved
   unchanged. **Fix:** `parseWeek` reads «Até 00:00» as 24:00 whatever
   the start, so 00:00–00:00 is the whole day; the hint under the form
   says so. Tests: `schedule-input.test.ts` and `schedule.test.ts` (save
   and read back 00:00–24:00); hand check: a stored Saturday 00:00–24:00
   shows as 00:00/00:00 and the unchanged form saves.

`live-migration-status.sh` names 0077 applied only with the lock function
and the new cap condition, so an earlier draft of 0077 reads EM FALTA.

## 59b — clients book a time (0078)

**Changes for people:**
- On a parceiro whose offering has a duration, the client picks the
  service, a free day and a free time, and sends «Pedir marcação».
- Parceiros see «marcação» requests with time and duration, and can mark an
  occupied time without a space.
- Venues are unchanged.

**Scope:** D1, D5, D6, D7, D8, D11 (except addresses), and «Horário» on the
profile. `lib/appointments.ts` (imports `server-only`).
`app/fornecedor/[slug]/AppointmentPanel.tsx` and `OpeningHours.tsx`. Error
mapping in `lib/db.ts`.

**Acceptance:**
- [x] A client request for an appointment offering gets `ends_at = starts_at + duration` and the offering's buffer whatever the client sends; `appointment = true`; both are frozen (`tests/sql/78_appointment_bookings.sql`).
- [x] As a client: refused before the notice period (`bookings_notice`), outside the hours of its Luanda day (`bookings_outside_hours`), over parceiro-wide or offering time off (`bookings_time_off`, proving the RLS trap is closed), off a 5-minute boundary (`bookings_minute`), and with no hours set at all. The offering's own hours replace the parceiro's.
- [x] Administrators and the parceiro's own `blocked` rows are exempt; a booking UPDATE that keeps times and service is not re-judged; editing hours later leaves existing bookings alone.
- [x] Capacity counts `[starts_at, ends_at + buffer)`. A buffer makes the next adjacent hold refuse at limit 1 and pass at limit 2. With buffer 0 every existing assertion in `01_constraint.sql`, `14_fulfilment.sql` and `concurrency.sh` is unchanged.
- [x] `tests/concurrency-appointments.sh`, in `db:test`: 50 accepted requests for one slot of an offering with limit 2 move to `awaiting_payment` at once and exactly 2 win; 50 with overlapping buffers at limit 1 → 1; an occupied-time block and a hold racing on the last unit → 1.
- [x] `requested`/`accepted` appointment requests expire no later than `starts_at`; `awaiting_payment` keeps 24 h; venue expiry is unchanged (unit and SQL).
- [x] `service_is_free`, `service_free_slots` and `service_free_days`: as anon, an occupied start is absent and a free one present (with bookings present that anon cannot see); nothing returned for a non-public parceiro, an inactive or non-appointment offering, or out-of-range days; no count, reason or note in any result. `capacity_pool_count` is callable by no session role; the allowlist in `06_function_grants.sql` names each.
- [x] `service_is_free` and the capacity trigger agree on 200 random starts (one SQL test, the drift guard; over a calendar the test seeds itself, see below).
- [x] The profile with `?servico=`: day grid, free times as radios, POST with `serviceId` and `startsAt`; each new refusal shows its message next to the field; a foreign or legacy `?servico=` is ignored; the venue form is byte-for-byte the same path.
- [x] A legacy-service parceiro's free-window form posts an optional `serviceId` and its bookings count in the shared pool as before.
- [x] An `at_client` offering shows «em breve — peça um orçamento» and a hand-made POST is refused (`bookings_address_required`).
- [x] The parceiro marks an occupied time on an offering without a space; it takes one unit; `capacity_full` when full.
- [x] Labels per kind in `/reservas`, `/reservas/[id]`, the painel inbox and detail, and emails; string tests updated.
- [x] `tests/migration-0078.sh`: the 59a build's INSERTs and transitions keep working and keep their shapes and counts.
- [x] `live-migration-status.sh`, `db-test.sh`, `spec/schema.sql` updated.
- [x] Route budgets: the profile adds 0 KB of JS (the LCP gate runs in CI).
- [x] Hand check at 390×844: book a 30-minute appointment end to end as a client (profile → day → time → request), accept it as the parceiro, see the expiry before the start; a venue booking unchanged. Recorded in the PR.

**Decisions taken while building 59b:**
- **Occupied time keeps its own window.** A `blocked` row of an appointment
  offering is `appointment = true` but keeps the `ends_at` the parceiro
  typed and carries `buffer_minutes = 0`: «ocupado das 15:00 às 16:00» is
  exactly that hour. Every other INSERT of an appointment offering, an
  administrator's included, gets its end from the duration.
- **The address rule covers every client request naming an `at_client`
  offering,** with a duration or not: until 0079 no client request can
  carry an address, so a home visit is refused by name
  (`bookings_address_required`) rather than accepted without one.
- **`booking_appointment_terms` also returns the place** so the request
  trigger reads the offering once.
- **The request trigger is `bookings_01_guard_appointment_request`**, so it
  fires after `bookings_00_set_shape` (triggers fire in name order) and
  judges the derived end. It is INVOKER and calls the definer
  `appointment_refusal`, which reads hours and time off the client cannot.
- **The pool is one function, `capacity_pool_ranges`, with
  `capacity_pool_count` over it.** The concurrency trigger and the three
  public functions count the same rows the same way; neither is callable
  by any session role. Internal helpers `appointment_offering` (an active
  appointment offering of a public parceiro, with its terms and capacity)
  and `appointment_free_starts` (the set of free starts for a range of
  days) are revoked the same way.
- **The grid starts at each interval's `opens`**, every `slot_step_minutes`,
  up to `closes - duration`. Free days are computed set-based over the
  whole range (one query, not one per day); 35 days of a busy calendar
  answer in about 150 ms locally, and the app gives up after 1.5 s and
  says so (`freeDays` returns `timeout`; every day stays pickable).
- **The courtesy check runs inside the INSERT's transaction.** The INSERT
  names a rule it breaks; then `service_is_free` asks whether a hold would
  fit now, and if not the transaction is rolled back and the client reads
  «capacity_full». A request still holds nothing, so this is courtesy,
  not enforcement. An administrator's own request through the client form
  is judged by the same courtesy check; support writes bookings directly.
- **The error mapping lives in `lib/db.ts`** (`APPOINTMENT_REFUSALS`), next
  to the other constraint names; `bookings_minute` maps to `invalid`.
- **The drift guard and the timing test seed their own calendar.** `db:test`
  runs without the demo seed; the test inserts random bookings row by row
  (catching the exclusion refusals) and 600 holds for the timing check.
- **Expiry is capped only when the status changes or on insert,** so an
  unrelated UPDATE never moves `expires_at`.
- **Emails learn the kind at send time.** `claimAndSend` adds
  `appointment`, `service_name`, `service_place` and the parceiro's
  município to every `booking_*` context; the copy says «marcação», the
  service, the time with its duration and the município, never a street.
  A remote or home appointment says «Local: À distância» or «Em sua casa»
  («Em casa do cliente» to the parceiro) instead of the município, as the
  booking page does. The weather on
  `/reservas/[id]` shows only for the parceiro's premises or an unstated
  place.
- **The «Serviço» select on the free-window form** lists the parceiro's
  `capacity_slot` offerings without a duration, except home services
  (`windowServiceChoices`), and is optional; capacity counts as in
  slice 56.
- **Known gap, not fixed here:** a `blocked` row cannot be released.
  `bookings_client_required` (0006) allows a null client only while the
  status is `blocked`, so the one transition out of it
  (`→ cancelled_provider`, offered as «Desbloquear data» since slice 47)
  fails its check. This now also applies to occupied time. Fixing it
  touches the 47b cancellation record (a released block must not count as
  a parceiro cancellation), so it needs its own slice.

**Review of 59b (25 Dec 2026).** Three findings, all verified and fixed,
each with a test that failed before the fix:

1. *Medium — the free-window form offered a home service it could never
   send.* The optional «Serviço» select listed every `capacity_slot`
   offering without a duration, `at_client` ones included, and the request
   trigger refuses every client request naming an `at_client` offering
   (`bookings_address_required`). The client read «Indique uma morada…» on
   a form with no address field, and nothing let the request through. It
   happens as soon as an administrator, or a parceiro once
   `home_visits_open` is on, sets a legacy offering to «Em casa do
   cliente». **Fix:** the select lists `windowServiceChoices(...)`
   (`lib/booking-labels.ts`), which leaves home services out; the request
   without a named service still goes. A hand-made POST naming one is still
   refused by name. Test: `booking-labels.test.ts` «the free-window form's
   «Serviço» choices».
2. *Low — the writer's helpers answered strangers about offerings they
   could not book.* `appointment_refusal` and `booking_appointment_terms`
   are definer functions granted to authenticated (the triggers run as the
   writer), so any signed-in account could call them over RPC with any
   service id. Neither checked that the parceiro is public or the offering
   active, so a stranger could map a hidden parceiro's private time off and
   hours, and read the terms of any offering. **Fix:** 0078 gains
   `appointment_rules_readable(service, appointment)` (definer, fixed
   `search_path`, no session role may execute it). Both helpers answer
   only when it is true: no signed-in user (service role, migrations,
   jobs, and anon through the gated public functions), an administrator,
   the owner, or an active offering of a public parceiro (for
   `appointment_refusal`, an appointment offering). Otherwise refusal is
   null and the terms say "not an appointment". Every writer the triggers
   judge passes the gate, or is refused anyway by the insert policy or
   `bookings_service_inactive`. Test: `78_appointment_bookings.sql`, as an
   unrelated client, another parceiro, the owner and an administrator.
   `live-migration-status.sh` names 0078 applied only with the gate, so an
   earlier draft of 0078 reads EM FALTA.
3. *Low — appointment emails named the município of a remote lesson.*
   `whenLines` added «Local: <município>» whatever the offering's place,
   while `/reservas/[id]` leaves it out for remote and home appointments.
   **Fix:** `claimAndSend` adds `service_place` to the context, and
   `whenLines` names the município only for `at_provider` or no place;
   remote reads «À distância», a home visit «Em sua casa» to the client
   and «Em casa do cliente» to the parceiro. Test: `notify.test.ts` «names
   the município only when the work happens at the parceiro».

## 59c — home services: the client's address (0079)

**Changes for people:**
- When an administrator opens home visits, a client booking «Em sua casa»
  gives an address in one of the parceiro's municípios.
- The parceiro sees the município at once, and the street after accepting.
- The address is deleted 30 days after the service.

**Scope:** D9, the address parts of D7 and D11, and the daily purge.

**Acceptance:**
- [x] `booking_addresses` with the columns and checks of D9; RLS on; the client inserts only for their own `requested` booking, in the same transaction, and reads only their own; no UPDATE or DELETE for any session role (`tests/sql/79_booking_addresses.sql`).
- [x] An `at_client` request without an address fails at commit (`bookings_address_required`); with an address outside the parceiro's areas it fails (`booking_address_outside_area`); with a served município it passes (the slice-55 rule, either direction of containment).
- [x] `booking_service_address`: the parceiro gets the município on a request and `shared = false`; the street once accepted, awaiting payment or confirmed; still 6 days after `ends_at` when completed and not at 8; no street after rejected, expired, unavailable or cancelled (the município stays, `shared = false`); another parceiro, another client and anon get no row (anon cannot call it); an admin gets it with `shared = true`.
- [x] No street in any notification, email, `booking_events` row or audit row (`notify.test.ts`, and a SQL scan of `notifications`/outbox payloads after a full booking cycle).
- [x] `purge_booking_addresses()` deletes at retention, keeps a booking with an open matching help request, and is service-role only; the daily cron calls it and its `job_runs` row reports the count (`bookingAddressesDeleted`).
- [x] A profile set to `deleted` loses its addresses; its bookings and events remain.
- [x] While `home_visits_open` is off, `at_client` requests are still refused and the painel hides the choice.
- [x] The client's booking page shows «Em sua casa» and their address; the parceiro's detail shows the município, then the street after accepting; no weather for `at_client`.
- [x] `20_table_grants.sql`: authenticated SELECT and INSERT, anon nothing.
- [x] `tests/migration-0079.sh`: the 59b build keeps working; its requests for non-home offerings are unaffected.
- [x] `live-migration-status.sh`, `db-test.sh`, `spec/schema.sql` updated.
- [x] Hand check at 390×844: an at-home cleaning booking, from the address form through acceptance (street appears) to cancellation (street gone), with a seeded local DB and the switch on. Recorded in the PR.

**Decisions taken while building 59c:**
- **"In the same transaction" is the insert policy's `created_at = now()`.**
  `now()` is the transaction's start, so only a booking inserted by the
  very transaction writing the address has it. A client cannot add an
  address later to a request made earlier, nor to one past `requested`.
- **The guard names each refusal.** `booking_addresses_guard` (definer,
  so the client's RLS cannot hide the parceiro's areas) refuses an address
  that is not the booking client's (`booking_addresses_client`), on an
  offering that is not «em casa do cliente» (`booking_addresses_home_only`),
  on anything but an active município (`booking_addresses_location`), or
  outside the parceiro's areas (`booking_address_outside_area`). The app
  maps the last two, with `bookings_address_required`, to «morada»; the
  form sends only served municípios, so a client meets them only by a
  hand-made POST or an area removed while the form was open. These names
  are given only to the booking's own client: an INVOKER trigger,
  `booking_addresses_00_caller`, fires first and answers any other
  signed-in caller with the insert policy's one refusal (59c review), so
  `booking_addresses_client` is now reached only by the service role.
- **The request trigger refuses a home service at once only while
  `home_visits_open` is off** (same constraint name, message «ainda não
  disponível»). While it is on, the address is asked for at commit by a
  DEFERRABLE INITIALLY DEFERRED constraint trigger, also named
  `bookings_address_required`. Both are INVOKER, so
  `acting_as_end_user()` sees the real caller; administrators, the service
  role and migrations are exempt, as from every request rule.
- **A legacy home service (no duration) takes an address too** in the
  database; the address form is only in the appointment panel, and the
  free-window «Serviço» select still leaves home services out
  (`windowServiceChoices`). A parceiro gives a home offering a duration to
  make it bookable.
- **After a refusal, an expiry or a cancellation the parceiro still reads
  the município** (`shared = false`), as D9 says the município is always
  returned; only the street, reference point and notes go. The booking's
  own client gets no row from `booking_service_address`: they read their
  row through RLS. Administrators read through the function only; the
  table has no administrator SELECT policy.
- **The purge's `job_runs` row is the daily run's.** `job_runs.job` is the
  list `job_health()` checks heartbeats against; a second row per run would
  let a half-failed daily job look healthy. `purge_booking_addresses()`
  returns its count, like `purge_unsubscribed_newsletter()`, and
  `/api/cron/daily` records it as `bookingAddressesDeleted`.
- **When a booking "reached" a refusal or cancellation** is the time of
  that status's event in `booking_events` (falling back to
  `updated_at`). The help-request match is the booking reference, the
  first 8 characters of the id (`bookingRef`), case-insensitive.
- **Emails name the client's município for a home service** («Local: Em
  casa do cliente (Talatona)», «Em sua casa (Talatona)»), added at send
  time as `client_location_name`; nothing is written back to the outbox.
- **No weather for any home service**, appointment or not: the booking page
  treats a booking with an address, or of an «em casa do cliente»
  offering, as at the client's.
- **The form does not state the retention.** 30 days is the owner's number
  and the Privacidade text's to state (`booking_address_retention()`); the
  form says only who sees what, and when.
- **A concurrency test, though no availability rule changed**
  (`tests/concurrency-addresses.sh`): the commit-time rule under 40
  simultaneous requests, a hold race on home requests, and the purge run
  ten times at once while new addresses arrive.

**Review of 59c (25 Dec 2026).** Two findings, both verified (each
reproduced on a local database exactly as reported) and fixed in 0079,
which no shared environment has applied, each with a test that failed
before the fix:

1. *Low — account erasure raced a request still in flight.*
   `profiles_erase_booking_addresses` deletes by client under its own
   snapshot, and nothing made it wait for a client transaction that had
   written an address but not committed: the foreign keys take KEY SHARE
   on the profile, which does not conflict with the erasure's update of
   `status`. The address committed after the erasure and stayed on a
   deleted account until the 30-day purge. Nothing in the database
   refused an address for a deleted account at all; only the app's
   `currentProfile` did. **Fix:** `booking_addresses_guard` reads the
   client's profile `FOR SHARE` and refuses `deleted` (42501, which
   `requestBooking` reports as `not_allowed`). FOR SHARE conflicts with the
   erasure's update: if the erasure comes first, the request waits for it,
   reads `deleted` and is refused; if the request comes first, the erasure
   waits for it to commit, and its delete, a new statement with a new
   snapshot, takes the address. Tests: `tests/concurrency-addresses.sh` H4,
   both orders with two real sessions (before the fix: one address left on
   the deleted account each way, and the second request committed);
   `79_booking_addresses.sql` section 9, an address for a deleted account
   refused whoever writes it.
2. *Low — the definer guard answered strangers before the insert policy
   did.* Postgres runs BEFORE ROW triggers before the RLS `WITH CHECK`, so
   any signed-in user who had a booking's full id learned from the
   guard's distinct refusals whether it existed, who its client was,
   whether it was a home service, and which municípios its parceiro
   serves. **Fix:** a new INVOKER trigger function,
   `booking_addresses_check_caller()` (trigger `booking_addresses_00_caller`,
   fired first by name), refuses any signed-in caller with the policy's own
   42501 unless the address is in their own name for a booking they can
   read as its client. Being INVOKER, its bookings read is under the
   caller's RLS and reveals nothing they could not read; the service role
   and migrations are exempt; administrators have no insert policy, so
   nothing changes for them. Test: `79_booking_addresses.sql` section 4,
   five probes as an unrelated parceiro (no such booking; her booking in
   the prober's name; in her name, served; in her name, unserved; her
   booking at the parceiro's) all give `42501` (before the fix: 23503,
   `booking_addresses_client`, 42501, `booking_address_outside_area`,
   `booking_addresses_home_only`); the client's own probe on another
   client's booking now gives 42501 too. `live-migration-status.sh` names
   0079 applied only with the caller trigger and the profile lock, so an
   earlier draft reads EM FALTA.

## 59d — «o que oferece», offering defaults, opening the verticals (0080)

**Changes for people:**
- A new business says what it offers and where it works when it registers.
- New offerings start with the right place, duration and unit for their
  category.
- Administrators see whether a vertical is ready before they open it.

**Scope:** D10. `/registar-negocio`, `lib/onboarding.ts` `createProvider`
(supplier type from the step within the category rule, visibility, areas,
hours pre-fill), the painel service form defaults, the painel overview
copy, `/admin/categorias` defaults and readiness warnings, and
`seed/reference/05_category_offering_defaults.sql`.

**Acceptance:**
- [x] `categories` has the three default columns; `category_offering_defaults()` inherits from the nearest ancestor; only administrators write them; visitors read them (`tests/sql/80_category_offering_defaults.sql`).
- [x] The seed sets only nulls and is re-runnable; a second run changes nothing; an administrator's value survives.
- [x] Registration: each «o que oferece» combination sets `supplier_type`, the morada requirement, `address_visibility`, service areas and pre-filled hours as in D10; a combination the category forbids returns a field error, not a 500; `providers_guard_behaviour` still decides (hand-made POSTs included). Existing `onboarding.test.ts` venue cases still pass.
- [x] «Novo serviço» pre-fills from the category defaults; a category with a default unit no longer starts in `'event'`.
- [x] `/admin/categorias` shows the readiness warnings of D10 and never blocks the toggle; no migration or seed opens a category (a test asserts that 0080 and the seed change no `is_active`).
- [x] Neutral placeholders and painel copy; `check-copy.mjs` passes; string tests updated.
- [x] `tests/migration-0080.sh`, `live-migration-status.sh`, `db-test.sh`, `spec/schema.sql` updated.
- [x] `/registar-negocio` adds 0 KB of JS.
- [x] Hand check at 390×844: register a cleaner (home only), a barber (own premises) and a salão (venue) against a seeded local DB; check each painel and public profile. Recorded in the PR.

**Decisions taken while building 59d:**
- **The step is read only by `createProvider`, inside its transaction.**
  `lib/registration-input.ts` (pure, on CI's pure list) holds the four
  answers and `planRegistration(offers, categoryMode, hasAddress)`, which
  returns the plan or the field to fix: `oferta` (nothing ticked),
  `oferta_espaco` (a category for spaces without «Um espaço…»),
  `oferta_sem_espaco` («Um espaço…» in a category for services),
  `addressLine` (premises or a space without a morada). `createProvider`
  reads the category's rule from `assignable_categories` as the
  registering person, so a hand-made POST is judged by the same rule as
  the form; `providers_guard_behaviour` still refuses a forged insert
  (`providers_category_matches_mode`, which `createProvider` also maps to
  a field error, `categoria_tipo`, rather than a 500).
- **Without answers, nothing changes.** Callers from before 59d (every
  existing test, any script) pass no `offers`, and the category alone
  decides as before ('either' → 'service').
- **Visibility:** a space for events is `public` (even with other boxes);
  otherwise «Marcações no meu espaço» is `after_booking`; a business with
  neither (home, online or both) is `area_only`.
- **«Onde atende» is one list of municípios on the form, read only when
  «Vou a casa do cliente» is ticked.** The business's own município always
  counts (`provider_serves_zone`), so ticking nothing means "only my
  município", which is D10's default; the own município is never stored
  as an area. Ids that are not active municípios or províncias are
  ignored, as in `setServiceAreas`. Without JS the list cannot appear only
  when the box is ticked, so the label says so.
- **Pre-filled hours are stored, in the registration's transaction:**
  Monday–Saturday 08:00–18:00, unless the only answer is «Um espaço para
  eventos». The painel's first screen says so and links to «Horário e
  ausências» to confirm (`?novo=1&horario=1`). A business is not public
  until verified, so no client can book against hours its owner has not
  seen.
- **The defaults inherit per column, through parent links only,** like
  `category_icon`: Línguas can set its unit and take its duration from
  Aulas e Explicações; a cross-listed leaf keeps its home vertical's
  defaults. The function always returns one row (nulls for an unknown
  category). Being INVOKER, a visitor reads a leaf's own values whenever
  RLS shows the row (an active leaf under a closed root included) and
  never inherits from a root RLS hides; the painel reads them as a
  visitor.
- **The defaults are audited** (`categories_audit` recreated with the
  three columns): a default decides what every new offering starts as.
- **«Novo serviço» pre-fills from the business's own category,** since a
  server-rendered form cannot re-fill when the category select changes.
  The unit is the default only while that unit is active; otherwise
  «evento», as before (`startingUnit`). «Em casa do cliente» is
  pre-selected only while `home_visits_open` is on. Editing an offering
  never reads the defaults.
- **The seed** (`seed/reference/05_category_offering_defaults.sql`) sets
  values on roots and only the differences on leaves, writes a column
  only where it is null, touches a row only if some column would change
  (so a second run is `UPDATE 0`: no `updated_at`, no audit row), skips a
  unit that does not exist, and leaves events categories alone. Its
  values are proposals for the owner (listed in the PR).
- **Readiness** (`verticalReadiness`, as the administrator) counts the
  categories a vertical would open with: every assignable one under a
  closed root (the toggle opens them all), the active ones under an open
  root. Documents are counted as `provider_required_kinds()` (54a) would
  ask them of a parceiro in each category: only active kinds, only
  requirements whose supplier type a parceiro there can have (`either`
  takes both), and requirements for every category count as asked. Two
  kinds of warning (59d review):
  - *What is wrong now*, on any vertical: «Sem documentos pedidos (54a)»
    (whole vertical, or the categories named) when nothing at all would be
    asked; «Unidade "aula" inactiva» per default unit not offered.
  - *What opening needs first*, only while the root is closed: «Só se
    pedem os documentos gerais (54a)» when no requirement names the
    category or an ancestor (the owner's 17 Dec rule: a vertical opens once
    its own document requirements are entered); «Sem valores por omissão»
    for categories with no default at all, own or inherited. An open
    vertical such as Eventos, which keeps «evento» and the general
    documents by design, does not carry them for ever.

  «Pronta a abrir: sem avisos» on a closed root with none, «Sem avisos.» on
  an open one. The toggle is never disabled.
- **The admin create and edit forms both post the three fields;** empty
  inherits, and the empty option names what it inherits today. An unknown
  unit is refused by the foreign key and reported as `unit`.
- **The service form's placeholders are neutral too** («Ex.: Limpeza de
  um T3, corte de cabelo, aluguer do salão»; «O que inclui» asks what is
  included, the material, and what is left to the client): the hand check
  found the events wording («Aluguer do salão (dia inteiro)», «mesas e
  cadeiras para 250 pessoas») shown to a cleaner.
- **The painel overview** says one sentence per kind of offering present
  (`offeringKindLines`: space, appointment, free window, on request); with
  none yet, a venue reads as a space and anyone else is told to add a
  service. The «Serviços e preços» note adds the capacity line
  (`capacityLine`) for a business that is not a venue. When a time-slot
  offering has its own limit (`services.concurrency_limit`, slice 56, a
  pool of its own), the line holds only «nos serviços sem limite próprio»
  and that offering's row says its number, 1 included (`ownPoolLabel`;
  59d review).
- **No concurrency test:** 59d adds no availability rule and no counted
  cap; the hours it pre-fills go through `provider_working_hours_guard`
  like any save, on a business no one else can write yet.

**Review of 59d (25 Dec 2026).** Four findings, all verified on a local
database or in the code, all fixed, each with a test that failed before
the fix. None touches 0080 itself.

1. *Medium — readiness counted requirements that are never asked.* The
   documents check took any `document_requirements` row naming the
   category or an ancestor, ignoring `document_kinds.is_active` and the
   row's `supplier_type`, which `provider_required_kinds()` (54a) both
   apply. A retired kind, or a venue-only requirement on a vertical of
   service categories, cleared the warning while parceiros there would be
   asked only identity and NIF. **Fix:** `verticalReadiness` applies the
   same two filters. Test: `offering-defaults.test.ts`, «a requirement that
   will never be asked does not count».
2. *Low — warnings always on, and false on an open vertical.* Requirements
   for every category did not count, so every vertical, Eventos included,
   said «Sem documentos pedidos (54a)» although identity and NIF are asked
   of everyone; Eventos also always said «Sem valores por omissão», which
   the seed leaves alone by design. **Fix:** general requirements count as
   asked; «Sem documentos pedidos» now means nothing at all would be asked.
   Whether a vertical has requirements of its own is a separate warning,
   «Só se pedem os documentos gerais (54a)», shown with «Sem valores por
   omissão» only while the vertical is closed (both are what opening needs
   first; see Readiness above). Tests: `offering-defaults.test.ts` (the
   general requirements count; Eventos carries no warning) and
   `offering-labels.test.ts` (an open vertical keeps only what is wrong
   now).
3. *Low — the capacity line contradicted an offering's own pool.*
   `capacityLine` read only `providers.concurrency_limit`, so «Atende 1
   cliente de cada vez» sat above «Serviço X (até 3 ao mesmo tempo)».
   **Fix:** with any time-slot offering that has its own limit, the line
   holds «nos serviços sem limite próprio; os outros indicam o seu», and
   each such row says its number, 1 included (`ownPoolLabel`). Test:
   `offering-labels.test.ts`.
4. *Low — two tests could not fail because of 59d.* `80_*.sql` section 6
   checked a category the file itself made closed, after 0080 had run; it
   is removed, pointing to `tests/migration-0080.sh`, which compares every
   `is_active` before and after. The onboarding test of the 0047 guard ran
   a raw insert, never `createProvider`'s mapping. **Fix:** two
   `onboarding.test.ts` cases stage an administrator's change between
   `createProvider`'s read of the category and its insert (a test-only
   trigger, as the table owner, fired before `providers_guard_behaviour`
   inside the registration's transaction): a category turned into one for
   spaces returns `category_mode`, a category closed returns
   `category_unavailable`, nothing written. With either mapping removed,
   both fail as uncaught errors (checked).

---

## Not in this slice

- Truthful «livres» for services in search (slice 60 / V3), which will use
  `service_free_days`.
- Quote acceptance creating a booking (slice 61).
- Hours-based cancellation notice and per-vertical defaults (slice 62).
- Per-resource hours, named staff and per-person calendars (slice 70).
- Products, orders, delivery addresses (`order_addresses`, slices 63–64).
- Projects using `service_is_free` for matching (plan §3).
- A client address book.
