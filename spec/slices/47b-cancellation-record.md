# Slice 47b — a parceiro's cancellations, recorded and shown, without money penalties

**Status:** in review.
**Migration:** `supabase/migrations/0069_cancellation_record.sql` (after 0067,
slice 35b, which adds `platform_settings`; 0068 is reserved for another slice).
**Owner decision:** 17 December 2026, settled. When a parceiro cancels a
confirmed booking there is **no money penalty**. Instead the client is told
at once and offered help finding a replacement; the cancellation is
recorded; repeated cancellations flag the parceiro for an administrator to
review; the parceiro sees its own cancellation rate on its dashboard; clients
see it on the public profile only after a minimum number of bookings, and
discreetly (never the first or second thing a client sees, never on search
cards).

**Changes for people:**

- **Clients** whose booking a parceiro cancels get an email at once with a
  link to a search for the same kind of service, in the same zone, on the
  same day (and the same party size), and a way to ask NGUEZA for help.
  The booking page offers the same search («Ver alternativas nesse dia»,
  or «Ver alternativas» once the day has passed) and a help link.
- **Visitors** see, at the very bottom of a public profile, a small line
  such as «Salão Horizonte na NGUEZA: 2 cancelamentos em 12 reservas
  confirmadas.», only once the parceiro has at least 10 confirmed bookings
  (an administrator setting). Nothing on search cards.
- **Parceiros** see «Os seus cancelamentos» on their dashboard: what counts,
  their record, the last 90 days, and from when clients see it. Before
  cancelling a confirmed booking they are told it counts on their record.
  «Cliente não compareceu» is refused before the booking starts (the
  button already appeared only after the start; now the database agrees),
  so a cancellation cannot be recorded as a no-show instead.
- **Administrators** get a «Cancelamentos» queue in the console (with a
  badge count) listing each flag once, the cancellations that raised it,
  and a «Marcar como revisto» button with an optional internal note; and
  the three rules, editable. The parceiro's review page shows its record.

## The problem

- Slice 47 (0045) gave a parceiro a way to cancel a confirmed booking with a
  reason the client sees, and a refund record. It changed nothing for the
  parceiro: cancelling a confirmed date was free of any consequence, and a
  client choosing between two salões could not know that one of them
  cancels.
- The client told of the cancellation got a generic «Pode procurar outras
  datas» link to an empty search, when what they need is someone else for
  the same day.
- Nobody at NGUEZA could see a parceiro cancelling repeatedly unless a
  client complained.

## Decisions

1. **Derived, never copied.** Every change of status is already a
   `booking_events` row (0005) with its actor. 0069 adds no column to
   `bookings` and no "cancellation" table: everything is computed from the
   trail.

2. **What counts, defined in one place.** `provider_counted_cancellations(provider)`
   returns the `booking_events` rows that moved a **real booking (one with a
   client)** of that parceiro from **`confirmed` to `cancelled_provider`**,
   made by **the parceiro's own account** (`actor_id = providers.owner_id`).
   So these do **not** count:

   | Case | Why not |
   |---|---|
   | The client cancels (`cancelled_client`) | Not the parceiro |
   | An administrator cancels, for fraud or otherwise | The actor is the administrator |
   | The server cancels as `service_role` | No actor |
   | The expiry job (`expired`) | Not a cancellation |
   | The parceiro rejects a request | Never confirmed |
   | The parceiro cancels an accepted request, or one awaiting payment | Never confirmed: the client had not been promised the date |
   | Another booking took the date (`unavailable`, 0033) | Not a cancellation; 0033 allows it only from `requested` or `accepted`, so the `from_status = 'confirmed'` rule excludes it by construction (not tested separately) |
   | A manual block (no client) | Not a booking with a client |

   Every other row is tested on its own booking.

   **And no way around it.** A parceiro could otherwise leave a confirmed
   booking without it ever counting: mark it `no_show` («Cliente não
   compareceu») before the date. That freed the date (`no_show` is not in
   `bookings_no_double_booking`), added a confirmed booking to the
   denominator and raised no flag. The screen already offered it only
   once the booking had started; 0069 now refuses it in the database too
   (`bookings_guard_no_show`, `check_violation`, as 0031's
   `bookings_guard_completion` does for `completed`). An administrator and
   the server may still record it. A no-show recorded before 0069 stays as
   it is (the status script counts them, read-only); it is not
   reinterpreted as a cancellation. The other ways out of `confirmed` are
   `completed` (only after the end, 0031), `cancelled_client` (the client)
   and `cancelled_provider` (counted). This function is plain (not SECURITY DEFINER) and callable by no session
   role. The denominator, in `provider_cancellation_tally()`, is the real
   bookings that were **ever confirmed or completed** (a booking cancelled
   after confirmation is one of them; a booking inserted already completed,
   as the demo seed does, too).

3. **The settings are rows an administrator changes at runtime**, three
   columns on 0067's one-row `platform_settings`, each with its own CHECK:

   | Column | Default | Bounds |
   |---|---|---|
   | `cancellation_flag_threshold` | 2 | 2–50 |
   | `cancellation_flag_window_days` | 90 | 7–730 |
   | `cancellation_public_min_bookings` | 10 | 1–1000 |

   `authenticated` holds UPDATE on these three columns only; RLS (0067)
   matches the row for administrators alone. A change is audited by its own
   trigger (`platform_settings_audit_cancellations`, kind `setting`), so a
   neighbour slice adding its own setting never re-creates ours. A change
   applies from the next cancellation; a flag keeps the threshold and the
   window it was raised under.

4. **The flag: once per crossing, idempotent.** `provider_cancellation_flags`
   holds one row per crossing. An AFTER INSERT trigger on `booking_events`
   (only for `confirmed → cancelled_provider`) counts the parceiro's counted
   cancellations **inside the window that no earlier flag names**; when they
   reach the threshold it inserts a flag naming them
   (`cancellation_event_ids`), raised by the cancellation that crossed
   (`booking_event_id`, unique, `ON CONFLICT DO NOTHING`). So with 2 in 90
   days: the 2nd cancellation raises a flag, the 3rd does not, the 4th
   raises the next. A cancellation older than the window does not count
   towards a flag (it still counts in the record).
   - **Two cancellations at once** would each count only themselves and both
     stay under the threshold. The count runs under a per-provider advisory
     transaction lock; the second waits for the first to commit and its
     count (a new statement, a new snapshot) sees it
     (`tests/concurrency-cancellations.sh`, deterministic).
   - **RLS:** administrators read and review; visitors hold no grant;
     signed-in accounts hold SELECT and UPDATE (`status`, `review_note`)
     under RLS; nobody inserts or deletes a flag. A review is recorded once
     (`cancellation_flag_reviewed` on a second), by whoever makes it
     (`reviewed_by = auth.uid()`, `reviewed_at = now()`, set by the
     database), and changes nothing else.
   - **No automatic consequence.** What to do about the parceiro is a
     person's decision (a conversation, a suspension via the existing
     tools). The flag is a queue item, not a penalty, and sends no email.

5. **What the public may know, from the database.** A visitor reads no
   booking or event, so a count run as `anon` would answer "no
   cancellations" for every parceiro (CLAUDE.md, "an empty result is not
   the same as no constraint"). `provider_cancellation_rate(provider)` is
   SECURITY DEFINER, executable by `anon`, and returns **two whole numbers**
   (cancellations, bookings) for a parceiro a visitor can see
   (`provider_is_public`) once it has the minimum number of bookings; **no
   row** otherwise, so "not shown" never reads as "never cancels". It is on
   the visitor allowlist in `tests/sql/06_function_grants.sql`.

6. **What the parceiro sees.** `provider_cancellation_summary(provider)`,
   SECURITY DEFINER, for `authenticated`, answers only the parceiro's owner
   or an administrator: the two numbers, the counted cancellations in the
   window, the window, the public minimum and whether clients see it now.
   The parceiro cannot read `platform_settings` itself; the function reads
   it as its owner.

7. **Discreet, by construction.** On the profile the line is the last
   paragraph before the report link, in the page's small grey footnote
   text (13px), after the address, the contact buttons and the price notice.
   The wording is the counts, never a percentage: «2,5 %» reads as a grade,
   «1 cancelamento em 40 reservas confirmadas» reads as a record
   (`cancellationTally`, singular and plural, pt-PT grouping). It is never
   on search cards or in search results.

8. **The client, told at once.** The existing `booking_cancelled_provider`
   outbox row (0019/0033; it is enqueued in the cancellation's own
   transaction) now renders: «Reserva cancelada — {parceiro}», an apology,
   the replacement search (`replacementSearchHref`: the booked service's
   category, else the parceiro's, the zone, the Luanda day and the party
   size; the day left out if already past, and then the text says «outra
   opção», not «o mesmo dia»), the booking page link
   (reason and refund record), and «Se precisar de ajuda para encontrar
   alternativa, responda a este email.» with `Reply-To` the support address.
   No new kind, no new trigger. The outbox context (0019) carries only the
   parceiro's category, so `claimAndSend` adds the booked service's
   category and the party size when it claims a `booking_cancelled_provider`
   row (read at send time, not stored): the email and the booking page
   search the same thing. The booking page's button reads «Ver alternativas
   nesse dia», or «Ver alternativas» once the day has passed (a parceiro can
   cancel after the date; nothing refuses that).

9. **No money moves.** Nothing here charges, fines, withholds or refunds.
   The refund record of slice 47 is unchanged.

## Accepted trade-offs

- **The replacement search can list the parceiro that cancelled**, because
  the cancellation frees the date. Excluding it would need a new search
  parameter; a client can see whose card it is.
- **A cancellation decided with the client** ("we agreed to move it") still
  counts when the parceiro presses cancel. The flag is for a person to
  judge, with the reasons shown; it has no automatic effect.
- **Old cancellations count in the public record forever.** The window
  applies to the flag only. If the owner wants the public numbers limited
  to, say, the last 12 months, that is a later setting.
- **The public numbers show a parceiro's booking volume.** Anyone can call
  `provider_cancellation_rate` (it is what the profile shows) and poll it,
  so a competitor or a scraper can follow how many confirmed bookings a
  parceiro has had, and notice a new one, once it is past the minimum. The
  owner asked for the record on the profile; the count of confirmed
  bookings is what makes «2 cancelamentos» meaningful. If the owner
  prefers, a later slice can round it («mais de 40»).
- **The record follows the parceiro's current owner account.** A counted
  cancellation is one made by `providers.owner_id`. If an administrator
  ever moved a business to another account (no screen or job does today:
  the owner's own RLS check keeps `owner_id = auth.uid()`, and only an
  administrator or `service_role` could change it by hand), its earlier
  cancellations would drop out of the record and the flags. Accepted until
  a transfer feature exists; that feature must carry the record over.
- **The status label «Cancelada pelo fornecedor»** and the slice 47 copy on
  the client's booking page still say «fornecedor» (pre-existing, used by
  many screens and tests); listed for the pivot inventory, not changed here.

## Rollout

1. Merge after slice 35b (0067, which creates `platform_settings`).
2. Before applying, `scripts/live-migration-status.sh` shows 0069 as
   missing and counts, read-only, the parceiros already over 2 cancellations
   of confirmed bookings in 90 days, and the bookings a parceiro marked
   «Cliente não compareceu» before their date (left as they are).
3. Apply 0069. It adds the settings, the functions, the table and the
   trigger, and raises **one flag now** for each parceiro already over the
   threshold inside the window, covering those cancellations, raised at the
   latest of them (rehearsed in `tests/migration-0069.sh` on a database
   built as live is). No email is sent, no money moves.
4. Deploy the build. **0069 goes before the deploy**: the build reads the
   new functions; the old build keeps working against 0069 (it never reads
   them, its cancellation path is unchanged, and the trigger feeds flags
   from it, as the rehearsal checks; its «Cliente não compareceu» button
   already appears only after the start, so the new no-show guard refuses
   nothing it offers). If the build ever reached a database without 0069,
   the public profile shows no line instead of failing (`cancellationRate`
   returns null on `undefined_function`); the dashboard and the console
   would still need 0069.
5. An administrator opens Cancelamentos, reviews any flags from step 3,
   and checks the three rules.

## What the owner/lawyer must add (not written here)

- **Termos / Regras para parceiros:** that a parceiro's cancellations of
  confirmed bookings are recorded; that repeated cancellations are reviewed
  by NGUEZA and may lead to measures under the existing rules; that clients
  see the number of cancellations and of confirmed bookings on the public
  profile once the parceiro has a minimum number of bookings; that there is
  no financial penalty.
- **Termos (clientes):** that the cancellation count shown on a profile is
  informative and counts only cancellations by the parceiro after
  confirmation.
- **Privacidade:** that NGUEZA processes a parceiro's booking history to
  compute and publish this aggregate (the legal basis is the owner's call).
- **Política de cancelamento:** a sentence for the case "the parceiro
  cancels": the client is told at once, offered alternatives, and settles
  any refund with the parceiro (slice 47).

## Acceptance

- [x] Nothing is copied: the record is derived from `booking_events`
      (`provider_counted_cancellations`), and no session role can call the
      definition or the tally (`25_cancellation_record.sql`).
- [x] The parceiro cancelling a confirmed booking counts. A client's
      cancellation, an administrator's, the server's, an expiry, a
      rejection, a cancellation of an accepted or awaiting-payment request,
      and a manual block do not, each tested on its own booking (SQL and
      integration, as the person who does it); `unavailable` cannot follow
      `confirmed` (0033).
- [x] A parceiro cannot dodge the record by marking a confirmed booking
      «Cliente não compareceu» before it starts: refused, the booking stays
      confirmed and the date held; allowed once it has started, and for an
      administrator (`25_cancellation_record.sql` section 3b, integration).
- [x] Settings default to 2 in 90 days and public from 10; only an
      administrator changes them, within bounds; each change is audited
      under their name; a client and a parceiro change nothing.
- [x] A flag is raised exactly once per crossing, naming its cancellations;
      the next needs as many new ones again; a cancellation outside the
      window does not count towards it; the same event never raises two.
- [x] Two cancellations by one parceiro at the same moment raise exactly
      one flag (`tests/concurrency-cancellations.sh`).
- [x] Flags are read and reviewed only by administrators, once, with the
      reviewer and time set by the database; nobody inserts or deletes one;
      visitors hold no grant (`20_table_grants`-style checks in
      `25_cancellation_record.sql`).
- [x] The admin queue lists open flags oldest first, by keyset (never
      OFFSET), with a badge count in the sidebar; a second review of the
      same flag says it was already reviewed.
- [x] The public rate returns no row below the minimum and none for a
      parceiro a visitor cannot see; the two numbers from the minimum;
      while the visitor still reads no booking event at all. Callable by
      `anon` and on the allowlist (`06_function_grants.sql`).
- [x] The summary answers the parceiro and administrators, nobody else.
- [x] The client gets one email with the same search as the booking page
      (the booked service's category, else the parceiro's; zone; day;
      party size), the booking page link and a reply-to for help: checked
      end to end through `claimAndSend` with a service in another category
      than the parceiro's (integration) and in the renderer (unit). Once
      the day has passed, neither the button nor the email promises «nesse
      dia» / «o mesmo dia» (unit).
- [x] The public profile does not fail if the build meets a database
      without 0069; it shows no line (unit).
- [x] Public profile: the line is low on the page, small, counts not a
      percentage; never on search cards (hand check).
- [x] 0069 on a database with cancellations from before raises one flag per
      parceiro already over the threshold, and the deployed build feeds it
      afterwards (`tests/migration-0069.sh`).
- [x] `scripts/live-migration-status.sh` checks every part of 0069 and
      counts, read-only, the flags it will raise.
- [x] `npm run gates` green locally.

## Tests

- `tests/sql/25_cancellation_record.sql`: grants, settings, every case of
  what counts, the flag and its window, the public rate, the summary and
  the flags per role. Seedless, one transaction rolled back.
- `tests/sql/06_function_grants.sql`: `provider_cancellation_rate` on the
  visitor allowlist.
- `tests/migration-0069.sh`, `tests/concurrency-cancellations.sh`, both run
  by `scripts/db-test.sh`.
- `tests/integration/cancellations.test.ts`: as the client, the parceiro,
  an administrator and a visitor; accounts record sign-up acceptance
  (`signedUp()`, 0065).
- `tests/unit/cancellations.test.ts`: the tally wording, the replacement
  search and when it keeps the day, the settings parser, the queue cursor,
  the email (service category, party size, a past day), the profile's
  fallback before 0069.

## Hand check at 390px

23 December 2026, after merging main (slices 58b, 58c, 35b), against a
seeded local database (migrations, reference and demo data) with 11 more
confirmed bookings for Salão Horizonte, two of which its owner then
cancelled as himself (one flag raised). Every Supabase, mail and image key
was blank; signed-in pages used a mock JWKS and session rows (the local
verification recipe). The viewport was emulated at 390×844; facts were read
from screenshots, page text and element boxes. Dev server, mock and
database were removed afterwards. There is no end-to-end suite.

- **Public profile, as a visitor:** «Salão Horizonte na NGUEZA: 2
  cancelamentos em 12 reservas confirmadas.» at 2031px of a 3160px page,
  after the contact buttons, the address and the price notice, just above
  the report link; 13px, grey (`rgb(79, 101, 121)`). No horizontal overflow.
  `/procurar` contains no «cancelamento» except the footer's legal link.
- **Client booking page, cancelled by the parceiro (Ana):** the cancellation
  card shows the reason, the slice 47 text, a full-width-ish button «Ver
  alternativas nesse dia» on one line, and «Precisa de ajuda para encontrar
  alternativa? Fale com a NGUEZA.». The button leads to
  `/procurar?data=2038-01-10&zona=…&categoria=…&pessoas=120` with the form
  pre-filled (Salões de festas, Talatona, 10/01/2038, 120).
- **Parceiro dashboard (Horizonte's owner):** «Os seus cancelamentos» card
  under the stats: what counts and what does not, «2 cancelamentos em 12
  reservas confirmadas.», «Nos últimos 90 dias 2», and «Os clientes vêem
  este número no fundo do seu perfil público. Cancelamentos repetidos são
  revistos pela equipa NGUEZA.». No overflow.
- **Parceiro booking page, confirmed booking:** the «Cancelar esta
  reserva…» box says the cancellation counts on the record and that repeats
  are reviewed. (A hydration warning seen once came from opening the
  `<details>` by script before hydration, not from the page.)
- **Admin Cancelamentos:** the flag once, with the parceiro link, «2
  cancelamentos em 90 dias (limite: 2)», the total, both bookings with
  dates and the reason, linking to the console's booking timeline; the
  note field and «Marcar como revisto» worked («Marcado como revisto.»,
  queue empty). The three rule inputs had uneven widths (the inputs shrank
  with their label's length); fixed to a fixed 7rem each and checked again
  (all at x=237, 112px wide).
- **Admin parceiro review page:** row «Cancelamentos — 2 cancelamentos em
  12 reservas confirmadas · 2 nos últimos 90 dias · alertas».

**Re-check after the review fixes, 24 December 2026**, on a fresh seeded
local database (migrations with the new no-show guard, reference and demo
data) with two bookings for Ana at Salão Horizonte that its owner
cancelled as himself, one for 10 January 2038 (120 people) and one for
20 December 2026, already past. Same set-up: blank keys, mock JWKS and a
session row, 390×844 emulated; dev server, mock and database removed
afterwards.

- **Client booking page, future date:** the button reads «Ver alternativas
  nesse dia» on one line (243px wide, 54px high, the brand blue
  `rgb(11, 79, 143)`), linking to
  `/procurar?data=2038-01-10&zona=…&categoria=…&pessoas=120`.
- **Client booking page, day already past:** the button reads «Ver
  alternativas» (166px), linking to `/procurar?zona=…&categoria=…&pessoas=90`,
  no date. No horizontal overflow on either page.
- **Public profile** of Salão Horizonte still renders (200) with the
  fallback in place. No other screen changed: the «Cliente não
  compareceu» button was already shown only once a booking has started.
