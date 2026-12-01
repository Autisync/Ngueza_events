# Slice 56 — each offering decides how it is booked

**Status:** done.
**Part of:** the marketplace pivot (`spec/pivot/plan.md`, slice 56 of 51–70).
The plan marks it the riskiest slice.
**Changes for visitors, clients and suppliers:** none today. Every existing
booking, service and form behaves as before. What changes is what NGUEZA
can now express:
- a salão that also sells photography;
- a cleaner with three teams;
- a plumber who works on request.

## The problem

The **supplier** decided how its bookings behaved:
- `providers.supplier_type = 'venue'` meant every booking takes the whole
  slot of a space (the exclusion constraint `bookings_no_double_booking`);
- `'service'` meant time windows that may overlap up to
  `providers.concurrency_limit` (the `bookings_enforce_concurrency`
  trigger).

One switch per supplier cannot describe a venue that also sells a
time-window service, or a supplier with offerings of different capacity.

## What changes (0053)

**`services.fulfilment_model`**, one of three values:

| Value | A booking of it… | Decided by |
|---|---|---|
| `exclusive_slot` | takes a space for its whole slot | `bookings_no_double_booking` (unchanged) |
| `capacity_slot` | overlaps others up to N at once | `bookings_enforce_concurrency`, counted **per offering** |
| `on_request` | is agreed case by case and holds nothing | — |

N is `services.concurrency_limit`. When that is null, N is the supplier's
own limit.

**Backfill, before the booking triggers switch.** Existing services take
their supplier's behaviour: venue → `exclusive_slot`, anything else →
`capacity_slot`. So no existing booking changes shape. A new service gets
the same default from `services_00_set_fulfilment`.

**Who sets them: an administrator only.**
- `services_guard_fulfilment` refuses a supplier who sets or changes either
  column, the same hole slice 51 closed on providers. Without it, an offering
  set to `on_request`, or to 999 at once, would escape the rules.
- Both columns are audited.
- The admin review page has a "Reserva" select and an "Ao mesmo tempo"
  field per service.
- The painel shows the mode on each service.

**One resolver.** `booking_fulfilment(provider, service)` decides the model
and capacity, and both booking triggers call it, so they cannot disagree.
- A booking with **no service** resolves exactly as before: the supplier's
  type and limit. That covers every booking the app makes today, every
  blocked date, every test fixture, and `tests/sql/01_constraint.sql` and
  `tests/concurrency.sh`, both unchanged and green.
- A booking with a service resolves to that service. It refuses a service
  of another supplier (`bookings_service_provider`). Otherwise, a client
  could name a venue with someone else's `on_request` service and escape
  the exclusion constraint.
- The resolver is SECURITY DEFINER and is not callable by visitors.

**The capacity trigger.**
- It is now SECURITY DEFINER, so it counts every booking whoever writes.
  Under the writer's RLS the count was correct only because no client
  writes an occupying status.
- It counts per offering: the same service's bookings, plus bookings with
  no service. It never counts a venue's whole-date bookings.
- The advisory lock stays per supplier, so a service booking and a
  no-service booking serialise against each other.

**Shape is fixed once made.** On an UPDATE that keeps the provider, the
service and the space, a booking keeps its stored shape. An administrator
changing a service's model later cannot:
- make a held date stop blocking;
- make the expiry sweep fail on a booking that no longer "fits".

**Every refusal is named:**

| Constraint | When | The app says |
|---|---|---|
| `bookings_no_double_booking`, `bookings_held_date` | the space is held | `slot_taken`: "Essa data já não está disponível." |
| `bookings_service_capacity` | the offering is full in that window | `capacity_full`: "Esse horário já está completo." |
| `bookings_service_provider`, `bookings_service_inactive` | another supplier's offering, or one no longer on sale | `invalid_service` |
| `bookings_resource_required`, `_forbidden`, `_provider` | a whole-date booking with no space, or a time window with one | `invalid_space` |

An unknown supplier (23503) is now `invalid`. It used to throw a 500.

## Rollout (a person, on live)

0053 is **expand-only**. The build running today never sends a service
and never writes these columns, so it keeps working.

1. Run `scripts/audit-provider-columns.sql`. Sections 6 and 7 should be
   empty before applying.
2. Apply 0053 (`./scripts/apply-migrations-from.sh 0053`), **before
   merging**.
3. Merge. Vercel deploys.

`live-migration-status.sh` knows 0053.

## Not in this slice

- **The booking form choosing a service** (`?servico=`), durations, working
  hours and time off: slice 59. Until then every client booking has no
  service and behaves as today.
- **`service_is_free`** (truthful availability for time slots): slices 58
  and 59.
- **A service ↔ space link.** An `exclusive_slot` booking may name any
  space of the same supplier, as before.
- **`quantity` on bookings.** The count stays bookings, not units.
- **Showing `concurrency_limit` to visitors.** `services` is readable by
  anon, so the number is visible. It is not sensitive; hiding it would need
  the column-grant treatment 0052 gave providers.

## Acceptance

- [x] Existing services take their supplier's behaviour; a new one does too; no existing booking changes shape (`tests/sql/14_fulfilment.sql`).
- [x] Only an administrator sets an offering's model or capacity; both are audited; suppliers see the mode in the painel.
- [x] `capacity_slot` counts per offering against its own limit, or the supplier's; a venue's room and its time-window service do not use each other up.
- [x] `on_request` holds nothing; `exclusive_slot` needs a space and is decided by the exclusion constraint.
- [x] A booking cannot name another supplier's offering, nor (as a client) one no longer on sale.
- [x] A booking keeps its shape when its service is changed later.
- [x] Every refusal carries a constraint name; the app shows "full" for a full time slot, not "date taken".
- [x] `tests/sql/01_constraint.sql` and `tests/concurrency.sh` unchanged and green; `tests/concurrency-fulfilment.sh` races four cases at 50-way concurrency (two offerings 3 and 2; no-service vs per-offering; room vs photographer; 50 payment requests at once → 2 hold).
- [x] Gates pass: typecheck, lint (0 errors), unit 181, integration 346, `db:test`; `spec/schema.sql` in sync.
