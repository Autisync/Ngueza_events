# Slice 92: the dashboards open on a day

Asked for by the owner on 1 January 2027, after a review of every signed-in
screen: build the whole plan of that review.

The three dashboards answered "how many?" before "what now?". Each now opens
on one date, drawn as the home page draws it, one sentence and one button.
Flat blue and white, hard edges, figures in the title face. No client
JavaScript is added.

## The parceiro

1. **First screen.** Today's date, the request nearest its deadline with its
   button, and a strip of fourteen days, each with its state as a word:
   livre, pedido, reservado, bloqueado. Under it at most three more requests,
   what else needs them, the next bookings, the free Saturdays of the next
   three months, and three figures.
2. **Calendário.** A month per space (or for the whole business). A free day
   is blocked from it and a block is lifted from it. Whether a day is taken is
   `resource_is_free()`, never worked out in the app.
3. **Reservas** in three groups: to answer (nearest deadline first), next
   (nearest date first), past (latest first). The next confirmed booking used
   to be on page 6 of 8.
4. **A page per subject** instead of one of twelve phone screens: Serviços,
   Fotografias, Espaços, Horário, Documentos, Cancelamento, Dados. The menu
   names them.
5. **Guided setup** until the page is visible: what is left, in order. The
   verification itself stays a person's decision.
6. **Who looked and who asked**, two whole numbers for the last 30 days:
   `provider_attention()`, migration 0084, for the owner and administrators
   only. Until the migration is applied, the page leaves the line out.
7. Large amounts are written short («26,5 milhões Kz») with the exact amount
   beside them; they ran out of their box.

## The client

1. **First screen.** The next event's date, how many days are left, and the
   one thing to do next: pay, then compare offers, then the next need. The
   strip holds the dates on the way to it. With no dated project it opens on
   the next booking; with nothing at all, on what can be organised.
2. No 0% ring and no «—»: a figure not known yet says what to do about it.
3. The parceiro's own photo beside each booking, or its date. Never a
   stand-in picture.

## Administration

1. **One queue** of everything that waits, longest wait first, over
   parceiros, documents, payments, help, reports and cancellations.
2. **A red bar** above it only when a check fails or something is suspended.
   The checks and the switches moved to **Estado do site** (`/admin/estado`).
3. **The menu** is shorter and fits a laptop: the seven lists and texts are
   one item, **Configuração**. Same top bar as the other dashboards, with the
   console's search.
4. **Modelos de projecto** and **Categorias** are lists that open one at a
   time. Modelos was 96 phone screens; the list is four.
5. **Plain words** for stored codes in the log, the console and the
   notification list (`lib/audit-labels.ts`, `lib/notification-labels.ts`).
6. **Tables** for users, categories and models.
7. **Métricas** from search to confirmed booking, against the same days of
   the month before.

## What does not change

No booking, payment, refund, verification or legal rule. Requests still come
first and can be answered without scrolling on a phone.

## Checks

- `tests/sql/84_provider_attention.sql`: who may read the two figures.
- `tests/integration/dashboards-92.test.ts`, `tests/unit/dashboards.test.ts`.
- `tests/e2e/signed-in.e2e.ts` and `admin-queues.e2e.ts` visit every new page
  at 390 and 1440 px; `scripts/check-js-budget.sh` measures them.
