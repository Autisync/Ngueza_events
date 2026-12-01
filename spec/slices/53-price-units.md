# Slice 53 — price units as rows

**Status:** done.
**Part of:** the marketplace pivot (`spec/pivot/plan.md`, slice 53 of 51–70).
**Changes for visitors, clients and suppliers:** none today. The same four
units, with the same words, now come from the database. Administrators can
switch on more units (m², visita, aula…) when a vertical opens.

## The problem

What a price is "per" was a CHECK on `services.price_unit` (0004) with four
values: event, hour, day and person. Their Portuguese labels were copied into
four places in the app:
- the search card;
- the supplier page;
- the painel;
- the planner.

A plumber's visita, a tutor's aula and a cleaner's m² were not among them,
and adding one meant a deploy.

## What changes (0050)

- **The `price_units` table:**
  - Columns: slug, singular `label`, `plural`, `counts_people`,
    `sort_order` and `is_active`.
  - The four original slugs stay, so every service, cursor and test keeps
    working. Eleven more start retired: servico, visita, aula, noite, mes,
    m2, km, unidade, kg, litro and caixa.
  - The rows are inserted by the migration itself, because the foreign key
    needs them on live and on a fresh database alike.
- **`services.price_unit`** references `price_units(slug)`, replacing the
  CHECK. Live data validates as it is, because the CHECK held it to those
  four values.
- **Every row is public**, retired ones included. A service priced in a
  retired unit must still say what it is per. The categories policy hides
  retired rows, and every public page that joined it lost the listing
  (slice 52). Only administrators write.
- **`services_guard_price_unit`:** a supplier can pick an active unit only.
  An unchanged unit passes, so a service priced in a unit retired later can
  still be edited. Administrators, the service role and migrations pass.
- **One label source:**
  - Search, the supplier page, the painel and the planner read the label
    from the table, and `perUnit()` renders "por evento".
  - The planner's per-guest estimate uses `counts_people`, not
    `unit === 'person'`.
  - The service form offers the active units, and keeps a retired current
    one selected.
- **`/admin/unidades`:** add, rename (singular and plural), reorder, mark as
  per-person, retire or activate. The slug is fixed once created.
- **A refused unit:** the form says "Essa unidade de preço não está
  disponível", and nothing breaks.

## Review

An adversarial review (two reviewers, a skeptic on each finding) confirmed
two low findings. Both are fixed in 0050:
- An administrator sending an unknown unit by hand got a bare foreign-key
  error. The guard now refuses a unit that is not a row for everyone, with
  the message the app already shows.
- Changing what a price is per was not audited. `services_audit` now
  watches `price_unit`. "Por evento" to "por pessoa" is a 200× price for a
  200-guest party.

## Not in this slice

- **A neutral default unit** in place of `'event'`, and units scoped to a
  category or fulfilment model. They belong with slice 56 (fulfilment
  model) and slice 59 (the first non-event verticals).
- **Generalising `min_capacity`/`max_capacity`** to quantities with a
  per-category label (inventory §1.7): slice 54, with attributes.

## Rollout (a person, on live)

Apply 0050 after 0047–0049 (`apply-migrations-from.sh 0047` applies them
all, in order). `live-migration-status.sh` knows 0050.

## Acceptance

- [x] `services.price_unit` references `price_units`; an unknown unit is refused by the database (`tests/sql/12_price_units.sql`).
- [x] The four original units are rows with the same slugs and labels; the planner's per-person estimate reads `counts_people`.
- [x] Every label in the app comes from the table; no `UNIT`/`UNITS` map remains.
- [x] A supplier picks only an active unit, even by a hand-made POST; a service whose unit is retired later keeps it and can still be edited.
- [x] Visitors read every label and write none; administrators add, edit and retire units at `/admin/unidades`.
- [x] Gates pass: typecheck, lint (0 errors), unit 181, integration 339, `db:test`; `spec/schema.sql` in sync.
