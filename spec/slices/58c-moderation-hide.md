# Slice 58c — upholding a report can hide what was reported

**Status:** in review.
**Migration:** `supabase/migrations/0066_moderation_hide.sql` (after 0063, slice 58).
**Owner decision (17 December 2026):** upholding a report offers a choice,
hide or keep. Hiding is reversible (an administrator restores it), it is in
the audit log, and the content's owner sees that it is hidden and why: the
reason category, never the reporter.

**Changes for people:**

- Administrators: «Confirmar denúncia» on `/admin/denuncias` now asks, for a
  report of a listing, a review or a photograph, «Esconder do público» or
  «Manter visível» (one is required). A new page,
  `/admin/denuncias/escondidos`, lists what is hidden, newest first, with
  «Repor».
- A parceiro whose listing or photograph is hidden: an email and an inbox
  notification with the reason; on the painel a red notice and an alert
  («A página está escondida do público: …») and the pill «Escondido pela
  NGUEZA»; on «Fotografias» the photograph is marked «Escondida», with the
  reason, and cannot be made the cover. A link asks for a second look
  through `/ajuda`.
- A client whose review is hidden: an email and an inbox notification, and
  on the booking page (`/reservas/[id]#avaliacao`, new card «A sua
  avaliação») the review marked hidden, with the reason.
- A client with an offer from a listing that is no longer public (hidden,
  suspended, unpublished): «Os meus pedidos» still shows the offer, marked
  «Este parceiro não está disponível de momento. A proposta não pode ser
  aceite.», without the link to the closed page or the «Aceitar» button.
  The request stays open to the other offers.
- Visitors and every other signed-in person: hidden content is gone, from
  every read path, enforced by the database.
- Anyone signed in: a review can only be written on one's own booking
  (the API used to take a review with no booking at all).

## The problem

Upholding a denúncia (`/admin/denuncias`, `lib/admin.ts resolveReport`)
changed `reports.status` and nothing else. The review, the photograph or
the listing stayed exactly where the reporter found it, in search, on the
page, in the score. The only real action an administrator had was
suspension, which is about the business, not the content.

Found while building it (fixed here, because hiding depends on it):

- **Reviews of a supplier that is not public were still public.**
  `reviews_public_read` (0011) let anyone read every published review,
  whatever became of the supplier. The page of a suspended or unpublished
  supplier 404s, but its reviews were one anon-key query away.
- **A client lost their own booking when the supplier stopped being
  public.** `clientBookings` and the booking page join `providers`; RLS took
  the supplier row away from the client once it was unpublished or
  suspended, and the inner join dropped the booking from «As minhas
  reservas». Hiding a listing would have done the same.

## Decisions

1. **One record per hide: `content_hides`.** Target type and id, the
   supplier it belongs to (or that a review is about), the report it came
   from, the reason category (copied from the report), who hid it and when,
   who restored it and when. A unique partial index allows one active hide
   per target. Written only by `resolve_report()` and `restore_content()`
   (SECURITY DEFINER, `is_admin()` checked inside). Read by administrators
   and by the content's owner: the parceiro's owner for a listing or a
   photograph, the author for a review. Visitors read nothing. Never
   deleted: restoring sets `restored_at`, so the history stays.

2. **What hidden means, per target type (every one a report can have in
   0063):**

   | Target | Hidden means | Who still sees it |
   |---|---|---|
   | `review` | `reviews.status = 'hidden'` (allowed since 0007, never used). Every public read, count and average already filters on `status = 'published'`. | its author (marked), administrators |
   | `media` | `media_public_read` refuses it. If it was the cover, the next visible photograph becomes the cover; a hidden one cannot be made the cover (`media_hidden_cover`). | the parceiro's owner (marked), administrators |
   | `provider` | `provider_is_public()` is false: search, the public page, the sitemap, JSON-LD, its photos, services, spaces, reviews, new booking requests, quote matching and accepting an offer it already made all stop at once. | its owner (painel, marked), administrators, and clients with a booking or an offer from it (the name on their own booking or offer) |
   | `booking` | Nothing public to hide. Upholding a booking report keeps. | — |

3. **Hiding a provider hides the whole listing, not "only the offending
   content".** A provider report is about the listing as a whole (reasons
   `fake_listing`, `wrong_info`, `misleading_photos`, `offensive`): the
   name, the description, the prices, the place. There is no smaller unit
   to hide that answers those reasons, and a listing with its description
   blanked would still mislead. Photos and reviews have their own report
   targets for the narrower case. Hiding is still a smaller step than
   suspension, which already exists for a business that should not trade
   on NGUEZA at all: suspension changes verification, signs the account
   out, sends its own email and needs re-verification to undo. Hiding keeps
   the business verified, keeps the owner's painel, lets bookings already
   made go on, and comes back with one click. Offers it already made stay
   on the clients' requests but cannot be accepted while it is hidden
   (decision 13).

4. **Ratings: a hidden review counts for nothing, anywhere, while it is
   hidden.** Not in the public score, not in the count, not in search's
   card, and not in the parceiro's own painel (the painel shows what the
   public sees, so the two never disagree). Restoring puts it back in all
   of them. Nothing is cached: every score is computed from `reviews` with
   `status = 'published'`, so there is nothing to recompute.

5. **A published review is public only while its supplier is**
   (`reviews_public_read` now asks `provider_is_public`). The supplier's
   owner keeps reading the published reviews about them (`owns_provider`),
   so the painel's list and score survive their listing being hidden. The
   author always reads their own. Administrators read all.

6. **Clients keep their bookings and offers with a supplier that is no
   longer public** (`provider_is_counterparty()`, in
   `providers_public_read`): the display columns, as for anyone signed in
   (0058). The public page stays closed to them; it is read as a visitor.
   Every booking and offer counts, whatever its state: «As minhas
   reservas» and «Os meus pedidos» list cancelled, expired and declined
   ones too, by the supplier's name, and their inner join would drop the
   row without it (see Accepted trade-offs).

7. **The choice is the database's to enforce.** `resolve_report(report,
   outcome, hide, note)` refuses an upheld report of a listing, review or
   photograph without a choice (`report_hide_choice_required`), and refuses
   hiding for a booking or a dismissal (`report_hide_not_applicable`).
   The checks run after the report is claimed, so a report already decided
   answers `already_decided` whatever was chosen; a refusal rolls the claim
   back. Keeping a report whose target is already hidden (by another
   decision, or by another administrator between the queue being drawn and
   the submit) answers `already_hidden`, so the queue never says «O
   conteúdo continua visível» about hidden content. The direct UPDATE on
   `reports` (`reports_admin_write`) stays only for the build deployed
   while 0066 is applied; it is dropped after the deploy (Rollout, step 4).

8. **Two administrators at once.**
   - One report, decided by both: the UPDATE that claims it waits for the
     first transaction, then finds it no longer open; the second answers
     `already_decided` and changes nothing. The first decision stands whole.
   - Two reports of one target, both upheld with hide: the target row is
     locked, and the unique partial index makes the second hide a no-op;
     it answers `already_hidden`. One hide, one notification.
   - One hide, restored by both: the second answers `not_hidden`.
   - The cover and the photograph that would replace it, hidden by two
     administrators at once: hides of one supplier's photographs take
     turns on the supplier row (`FOR NO KEY UPDATE`, which does not block
     bookings), so the second sees the first's hide and gives the cover to
     the next visible photograph. Before this, the second failed on
     `media_hidden_cover` with a server error. The app still maps that
     error, should it ever happen, to «Nada foi decidido: tente de novo»
     inside the report's card.
   The queue marks a report whose target is already hidden («Já está
   escondido por outra decisão») and sends keep for it.

9. **Nobody moves a review into or out of `hidden` by hand**, an
   administrator included (`reviews_guard_moderation`): hiding has a
   reason, a record and a notification, and restoring too. Reviews hidden
   by hand before 0066 (nothing in the app ever did it) get a record with
   reason `other`, so they appear on the hidden list and can be restored.

10. **The owner is told through the existing outbox.** Two new kinds,
    `content_hidden` and `content_restored`, rendered by `lib/notify.ts`
    (copy in `lib/moderation-labels.ts`), go to the parceiro's owner for a
    listing or photograph and to the author for a review. The context holds
    the target type, the reason category and the supplier's name and slug;
    never the reporter, never the administrator's note. The same row is the
    inbox entry, and opens the painel, the photos or the booking.

11. **A way to ask for a second look:** a help request
    (`/ajuda?assunto=outro#contacto`). The team restores from
    `/admin/denuncias/escondidos`. No new appeal process.

12. **What an administrator writes stays with the team.** The note on a
    decision or a restore goes to `reports.resolution_note` and
    `audit_log.note`, never to the owner. Nor who hid or restored it, nor
    which report: signed-in users have SELECT on `content_hides` only for
    `id, target_type, target_id, provider_id, reason, hidden_at,
    restored_at`; `hidden_by`, `restored_by` and `report_id` are read by
    the database's own functions and through the audit log.

13. **An offer from a listing that is not public cannot be accepted**
    (`quote_offers_accept_public_only`, a trigger, so a direct API call is
    refused too). Found in review: decision 6 lets the client read the
    supplier row of every offer on their request, so `acceptOffer`'s join
    on `providers` no longer dropped an offer from a hidden, suspended or
    unpublished listing. Accepting it closed the request, declined every
    other offer, and sent the client to a page that 404s, where
    `bookings_client_insert` refuses the booking. Now nothing changes: the
    offer stays live (the client may decline it), the request stays open,
    and the offer can be accepted once the listing is back. The refusal is
    `insufficient_privilege`, so the build deployed while 0066 is applied
    answers it as it did before («Não foi possível aceitar essa proposta»);
    the new build reads the constraint name and says why. The parceiro's
    notice says so: «As reservas já feitas continuam; as propostas que
    enviou ficam à espera e só podem ser aceites quando a página voltar a
    estar visível.»

14. **A review needs the author's own booking** (`reviews_author_insert`).
    Found in review: since 0031 the policy accepted `booking_id IS NULL`,
    which nothing in the app writes, so anyone signed in could post an
    unverified review of any supplier through the API, and the author of a
    hidden review could post its text again at once, listed on the public
    page. `booking_id` is unique, so the same booking cannot carry a second
    review either.

15. **A hidden review is frozen.** Its words and stars cannot be edited by
    any session role while it is hidden (`reviews_guard_moderation`), so
    «Repor» publishes what was reviewed, not text written since. The audit
    row of the hide also keeps what it said (`before`: status, stars,
    comment), as evidence, whatever happens to the review later.

16. **"Was this hidden by NGUEZA?" is not a public question.**
    `content_is_hidden()` is callable only by the database's own functions
    and triggers (and `service_role`). `media_public_read` asks
    `media_is_public(id)` instead, which answers false alike for a hidden
    photograph, one of a listing that is not public, and an id that does
    not exist. The trigger functions that ask `content_is_hidden()`
    (`media_guard_hidden_cover`, `media_promote_cover`) run as definer; the
    supplier's quote-matching policy and the admin queue read
    `content_hides` under their own RLS.

17. **Restoring something that no longer exists tells nobody it is
    visible.** A photograph its owner deleted while hidden: restoring
    closes the record (audit `target_exists: false`) and sends no
    `content_restored`.

## Accepted trade-offs

- A hidden listing's services and spaces stay readable to a client with a
  booking or offer there (the booking page shows the space's name). They are
  the counterparty's own transaction; the listing itself is not shown.
- `provider_is_counterparty()` counts every booking and offer, whatever its
  state, so a client whose only contact was an expired request or a
  declined offer still reads the display columns (description included)
  of a listing that is hidden, suspended or unpublished, through the API.
  Raised in review (unconfirmed there; true by reading the code). Not
  narrowed: limiting it to live bookings would drop cancelled and
  completed bookings with such a supplier from «As minhas reservas» again
  (the inner join), the bug decision 6 fixes, and what such a client
  reads is what they read when they booked or were offered. Narrowing it
  to the name alone needs the booking and offer reads to go through a
  definer function: a later slice, if the owner wants it.
- The booking page still links the supplier's name to its public page,
  which 404s while the listing is hidden or suspended (the booking and the
  name are there; only the link leads nowhere). Unchanged from before.
- A photograph the owner deletes while hidden leaves its record; restoring
  it then only closes the record (the list says «O dono já apagou este
  conteúdo») and tells nobody it is visible (decision 17).
- Reports by visitors on a hidden photograph or listing are refused
  (`report_target_ok`), as for anything a visitor cannot see. Reports filed
  before the hide stay in the queue, marked.

## Rollout

**Apply 0066 before the deploy.** That order is safe; the other is not.

- The build deployed today resolves a report with a direct UPDATE on
  `reports`, which still works after 0066 (it keeps, never hides). Its
  queue, the public score and review list, the cover in search, the
  owner's photos and the client's bookings give the same answers before and
  after (`tests/migration-0066.sh`, on a database built as live is, with
  open reports of every kind and a review hidden by hand).
- The new build calls `resolve_report()` and `restore_content()` and reads
  `content_hides`, which only exist from 0066.
- 0066 extends two CHECK lists other slices also extend
  (`audit_log.target_type`, `notification_outbox.kind`) by reading the
  current list from the catalogue and adding to it, so it keeps whatever a
  neighbouring migration added before it, any quoted value (the rehearsal
  adds one with a digit and a hyphen and checks no value is lost). Any
  LATER migration that touches either list must read it from the
  catalogue too, or it drops `content_hidden`, `content_restored`,
  `review` and `media`; 0067 (slice 35b) does (`widen_in_check`).
- The deployed build's `acceptOffer` of an offer from a suspended or
  unpublished parceiro answers «forbidden» before and after 0066 (before:
  RLS dropped the offer; after: the new guard refuses with
  insufficient_privilege). The rehearsal checks both.

The owner applies the migrations of the four slices in flight in number
order, 0064 → 0065 → 0066 → 0067, from `.claude/worktrees/rollout` on each
PR's branch, each before its PR merges.

1. `./scripts/live-migration-status.sh` shows `0066  EM FALTA` (with 0064
   and 0065 already `aplicada`).
2. `./scripts/apply-migrations-from.sh 0066 0066`, then the status shows
   `0066  aplicada`: `content_hides`, `resolve_report`, `restore_content`,
   `media_is_public`, `reviews_guard_moderation`,
   `quote_offers_accept_public_only`, the new `reviews_public_read` and
   `reviews_author_insert` exist, and anon cannot call
   `content_is_hidden`.
3. Deploy.
4. **Follow-up, after the deploy** (a later migration, not this one): drop
   UPDATE on `reports` for session roles (`reports_admin_write`), so
   `resolve_report()` is the only way to decide a report and the choice
   to hide or keep cannot be skipped. It stays through 0066 only because
   the build deployed while 0066 is applied decides reports with it.
   Done in 0082 (spec/slices/58d-reports-admin-write.md).

To reverse: restore everything hidden first (from the admin list), then a
new migration may drop the functions; the table can stay as history.

## What the owner/lawyer must add (not written here)

- **Regras de conteúdo / Termos:** that NGUEZA may hide a listing, a
  photograph or a review after a report, that the owner is told the reason
  category but not who reported, and how to ask for a second look; that
  while a listing is hidden its offers cannot be accepted, and a hidden
  review cannot be edited; that a review is written only on one's own
  booking.
- **Privacidade:** that `content_hides` keeps who hid and restored what,
  and when, with the report it came from, for as long as the content
  exists (and after, as history).

## Acceptance

- [x] `content_hides` has RLS on; visitors read nothing; signed-in users
      only SELECT, and only their own content's rows; no session role
      writes it (`22_moderation_hide.sql`, `20_table_grants.sql`).
- [x] Only an administrator decides a report or restores; `hide_content()`
      is callable by no session role (`06_function_grants.sql`).
- [x] Upholding a listing, review or photograph report requires hide or
      keep; a booking report or a dismissal hides nothing.
- [x] A hidden review leaves the public list, the score and the count for
      visitors, other clients and the parceiro it is about (search, the
      page, the painel); its author still reads it, marked, with the reason.
- [x] A hidden photograph leaves the page and search; the next visible one
      becomes the cover; the owner sees it marked and cannot make it the
      cover.
- [x] A hidden listing leaves search, the page, the sitemap, its reviews and
      photos, booking requests and quote matching; its owner keeps the
      painel with a notice and the reason; a client keeps their booking with
      it.
- [x] Hiding and restoring each write one audit row and one notification to
      the owner, without the reporter or the note.
- [x] Two administrators on one report, two reports of one target, two
      restores of one hide: decided once, hidden once, restored once
      (`tests/concurrency-moderation.sh`, integration).
- [x] Restoring puts the review back in the score, the photo and the
      listing back in public view; restoring a photo the owner deleted
      tells nobody it is visible.
- [x] An offer from a hidden or suspended listing cannot be accepted, by
      the app or the API; the request stays open, the other offers live;
      «Os meus pedidos» marks it and offers no link or button
      (`22_moderation_hide.sql`, integration, `tests/migration-0066.sh`).
- [x] The author of a hidden review can neither edit it nor post it again;
      nobody posts a review without their own booking.
- [x] The cover and its replacement hidden by two administrators at once:
      both hidden, the next visible photo is the cover
      (`tests/concurrency-moderation.sh`, case D).
- [x] Keeping a report of something already hidden says it is hidden.
- [x] No session role can ask `content_is_hidden()`; the owner reads the
      reason, not who hid it or which report.
- [x] 0066 applies on live's shape; the deployed build's report, review,
      photo and booking paths still work (`tests/migration-0066.sh`).
- [x] `scripts/live-migration-status.sh` knows 0066.
- [x] Gates green; screens checked by hand at 390px.

## Hand check at 390px

Checked on 18 December 2026 against a local database (migrations, reference
and demo data) with a mock JWKS and session rows (the local verification
recipe); every Supabase, mail and image key blank, mail to a local outbox
file. Viewport emulated at 390×844 in the app's browser pane; facts read as
page text and measured in the page (`scrollWidth` = 390 on every screen
below, no horizontal overflow). Fixtures added by hand: two completed stays
at Salão Horizonte, each reviewed (Ana 1★, João 5★), three photographs,
Ana's confirmed booking at Quinta das Palmeiras, and four reports (Ana's
review, the façade photo, the Palmeiras listing, a booking). Dev server,
mock and database removed afterwards. There is no end-to-end suite.

- **`/admin/denuncias` (administrator):** each listing, review and photo
  report shows «Ao confirmar, a página do parceiro / a avaliação / a
  fotografia:» with two chips, «Esconder do público» and «Manter visível»;
  the booking report has none. «Confirmar denúncia» with no choice is
  stopped by the browser (`required`); with `required` removed by script
  the server refuses and the page comes back scrolled to that card, the
  message inside it («Para confirmar a denúncia, escolha…»). Hiding the
  Palmeiras listing, Ana's review and the photo each returned «Denúncia
  confirmada e conteúdo escondido. O dono foi avisado do motivo.»
- **Visitor (curl):** `/fornecedor/quinta-das-palmeiras` 404; the sitemap
  and `/procurar` no longer list it; Salão Horizonte's page has no hidden
  review text and its JSON-LD reads `reviewCount 1`, `ratingValue 5`.
- **Palmeiras owner, `/painel/…`:** pill «Escondido pela NGUEZA»; a red
  notice «A sua página está escondida do público» with the reason
  (Informação incorrecta), what it means and «Pedir nova análise»; an alert
  in «Alertas»; the shell's «Ver a minha página» became «Página escondida»
  (to the notice, not a 404). Inbox: «Quinta das Palmeiras: a sua página
  está escondida do público». The first version laid the notice out in
  three columns (`.alert` is a flex row); fixed, one block now.
- **Horizonte owner, `/painel/…/fotos`:** the hidden photo dimmed, badge
  «Escondida», the reason, no «Tornar capa» or reordering, «Remover» kept;
  the next photo became the cover. Overview: alert «1 fotografia escondida
  pela equipa da NGUEZA»; rating «5 / 5», 1 review. «Avaliações» lists only
  João's review.
- **Ana, `/reservas/…#avaliacao`:** new card «A sua avaliação» with the
  notice «A sua avaliação está escondida.», the reason, and her review
  (1★ and the text). «As minhas reservas» and the booking page still show
  her booking at the hidden Quinta das Palmeiras, by name.
- **`/admin/denuncias/escondidos`:** the three hides, newest first, with
  reason, time, the review text or photo caption; «Repor» on the review
  answered «Conteúdo reposto. O dono foi avisado.»; Horizonte's JSON-LD
  back to `reviewCount 2`, `ratingValue 3`; outbox `content_restored` for
  Ana; audit log one row per hide and restore, the note only on the
  listing's.

**Re-checked on 19 December 2026, after the review fixes,** the same way
(local database with reference and demo data, a mock JWKS on
127.0.0.1, session rows for each person, every Supabase, mail and image
key blank; viewport 390×844; `scrollWidth` = 390 on every screen below).
Fixtures: João's open quote request with offers from Quinta das Palmeiras
and Salão Horizonte, two reports of Palmeiras, Palmeiras hidden through
the first by the administrator, a report of a Horizonte photo.

- **João, `/conta/pedidos`:** the Palmeiras offer is shown with its message
  and price, marked «Este parceiro não está disponível de momento. A
  proposta não pode ser aceite.», with no link and no «Aceitar» button;
  the Horizonte offer keeps its link and button. Submitting the accept
  form with the Palmeiras offer's id (set by script) came back with
  «Esse parceiro não está disponível na NGUEZA de momento, por isso a
  proposta não pode ser aceite. O seu pedido continua aberto às outras
  propostas.»; the database still had the request open and both offers
  submitted.
- **`/admin/denuncias` (administrator):** the second Palmeiras report shows
  «Já está escondido por outra decisão.»; «Confirmar denúncia» answered
  «Denúncia confirmada. O conteúdo já estava escondido por outra
  decisão.» (it used to say «O conteúdo continua visível»). The new
  refusal, opened by URL (`?erro=tentar_de_novo&denuncia=…`), shows inside
  the photo report's card: «Outra pessoa da equipa alterou as fotografias
  deste parceiro ao mesmo tempo. Nada foi decidido: tente de novo.»; the
  «escolha» message still shows there too. The race itself is exercised
  by `tests/concurrency-moderation.sh`, not by hand.
- **Palmeiras owner, `/painel/…`:** the red notice now reads «… As
  reservas já feitas continuam; as propostas que enviou ficam à espera e
  só podem ser aceites quando a página voltar a estar visível. Pedir nova
  análise», one block, no overflow.
- No client JavaScript changed (the new offer row and the error map are
  server components), so the route budget is unaffected.
