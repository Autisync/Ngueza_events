# Slice 54a — «Verificado» means every required document is accepted

**Status:** in review.
**Migration:** `supabase/migrations/0068_document_requirements.sql` (after
0067, slice 35b; it depends on nothing in 0064–0067).
**Owner decision, 17 December 2026:** «Verificado» only when every document
kind required for the parceiro's type is accepted; the required kinds are
rows administrators manage, per category. This is the documents half of the
plan's slice 54 row (`spec/pivot/plan.md`: "`document_requirements` and
`/admin/documentos`; NULL scope keeps today's behaviour"). Attributes and
category tips stay for later.

**Changes for visitors, clients and parceiros:** the «✓ Verificado» pill on
search cards and the «✓ Parceiro verificado» seal on a profile now appear only
when every paper NGUEZA asks of that parceiro is accepted and still valid.
A listed parceiro missing a paper stays listed and bookable, without the
badge. The parceiro's painel says whether its profile shows «Verificado» and
names each paper still missing. Administrators get `/admin/documentos`.

## The problem

- **One accepted paper was enough.** The floor under verifying (0044,
  `providers_guard_verification`) was "at least one accepted document". The
  review page let an administrator verify with papers still missing ("Pode
  verificar na mesma"). A parceiro could be verified, published and shown as
  «Verificado» with an identity card alone.
- **What a parceiro owed was a column, changed by SQL.**
  `document_kinds.required_for` (`all` / `venue` / `service` / `none`) could
  not say "a clinic owes a health licence", and nobody could change it without
  a migration. The marketplace now covers every service vertical, and each
  trade will need its own papers.
- **The badge never looked at documents again.** It read `verified_at`. A
  paper that expired, or a requirement added later, changed nothing.

## Decisions

1. **`document_requirements`**, rows administrators manage:
   `kind` (→ `document_kinds.slug`), `category_id` (NULL = every category; a
   category covers everything beneath it) and `supplier_type` (NULL = venues
   and services alike). One row per scope: `unique nulls not distinct (kind,
   category_id, supplier_type)`. Everyone may read it (it is public policy,
   like the help page); only an administrator writes it (RLS `is_admin()`,
   grants: `anon` SELECT, `authenticated` SELECT/INSERT/UPDATE/DELETE under
   RLS). Every insert and delete is in the audit log
   (`target_type = 'document_requirement'`).
2. **"Individual or company" is not a scope yet.** The schema has no such
   concept. The type that exists, `supplier_type`, is the scope's second axis.
   When the owner wants papers per legal form, that is one more nullable
   column on `document_requirements` and on `providers`, with no rewrite.
3. **What a parceiro owes** (`provider_required_kinds()`): the general rows,
   the rows for its type, and the rows of every category it is in: its own
   `category_id`, each **active** service's category, and all their
   ancestors. A retired kind (`document_kinds.is_active = false`) is owed by
   nobody.
4. **Seeded from the column it replaces**, as it stands in the database being
   migrated: `all` → a general row, `venue`/`service` → a general row for that
   type. On every environment today that is identity + NIF for everyone, and
   the commercial registration + right to use the space for venues: the
   checklist parceiros see does not change. `required_for` stays (the deployed
   build reads it) and is marked superseded; nothing new reads it.
5. **Papers can stop being valid.** `provider_documents.valid_until` (date,
   Luanda): an administrator may record it when accepting (an identity card's
   expiry). From the day after, the paper no longer counts. A rejection never
   keeps a date. Nothing reads the file to find the date: it is the
   reviewer's judgement, as CLAUDE.md requires.
6. **Derived in the database, never in the app.**
   - `providers.documents_complete`: every owed kind has an accepted,
     unexpired document. Computed by `refresh_document_status()` (SECURITY
     DEFINER), kept true by triggers: a document inserted, decided, withdrawn
     or re-dated; a requirement added, changed or removed; a kind retired or
     reactivated; a parceiro's category or type changing; a service added,
     moved, retired or reactivated; a category moved under another parent.
     An expiry is a change of date, not of row, so the scheduled job
     (`/api/cron/expire`, every five minutes) calls
     `refresh_expired_documents()`, which refreshes only parceiros shown as
     complete that hold an accepted paper past its last day.
   - `providers.verified_badge`, a generated column:
     `verification_status = 'verified' and (documents_complete or documents_grace)`.
     This is what the public reads. Visitors get the badge column only, not
     the two facts behind it.
   - `providers_guard_documents` refuses any session role writing
     `documents_complete`, and anyone starting a grace; only an administrator
     ends one. The refresh runs as the owner, so it passes.
7. **Being listed is unchanged; the badge is what moves.** Listing stays
   `verification_status = 'verified'`, an administrator's decision. A listed
   parceiro whose paper lapses, or who is reached by a new requirement, keeps
   its listing and bookings and loses only the badge, until the paper is
   accepted. Taking listings down automatically would cancel real clients'
   plans over paperwork; the owner can still suspend.
8. **The floor under verifying** is every owed kind accepted and unexpired
   (and still at least one accepted document). The refusal names the missing
   kinds and the constraint `providers_verified_needs_documents`, so the
   admin page says which papers are missing. The SQLSTATE stays 23514, which
   the deployed build already turns into a message. Reinstating a suspended
   parceiro stays exempt (they were verified before); a reinstated parceiro
   missing a paper is listed without the badge.
9. **Parceiros verified before the rule: grace, and the owner chooses the
   moment.** Applying 0068 removes nobody's badge. Every parceiro verified or
   suspended without all its papers gets `documents_grace = true` and keeps
   «Verificado». A grace ends:
   - by itself, the moment the papers are complete;
   - for one parceiro, from its review page («Aplicar a regra a este
     parceiro…»);
   - for everyone, from `/admin/documentos` («Aplicar a regra a quem foi
     verificado antes…», two steps with a confirmation box). This is the
     owner's moment. Nobody can start a grace again, so the switch is one-way.

   `scripts/live-migration-status.sh` counts, read-only, before 0068 who will
   be put under grace, and after it who is under grace and who is listed
   without the badge. `/admin/documentos` shows the same counts, each linking
   to a filtered list (`/admin/fornecedores?estado=tolerancia`,
   `?estado=sem_selo`).
10. **`/admin/documentos`** (pt-PT, works without JavaScript): the badge rule
    and the three counts; the requirements, each with who it reaches and how
    many parceiros; a form to ask for a paper (kind, type, category, with
    retired categories listed so a trade can be prepared before it opens);
    removing a requirement in two steps; and the document kinds: create
    (slug fixed once created), rename, re-hint, reorder, retire, reactivate.
    Adding a requirement takes the badge from everyone it reaches who lacks
    the paper, at once; the page says so before saving.
11. **The parceiro's checklist** lists exactly the kinds the database says it
    owes (`provider_required_document_kinds()`, which answers only the owner
    and administrators), plus optional kinds it sent anyway. A kind is
    accepted (with its last valid day, if any), waiting, expired, rejected
    (with the note) or missing. Above it, one sentence says whether the
    profile shows «Verificado», is under grace, or is listed without it and
    which papers bring it back.

## Accepted trade-offs

- `updated_at` on `providers` moves when the refresh writes the derived
  columns (a document accepted, a requirement added). The verification queue
  orders by `submitted_at` first, so the order of waiting parceiros does not
  change. Applying 0068 itself leaves `updated_at` alone.
- The audit log gains a `provider` row each time a parceiro becomes complete
  or incomplete. Its actor is whoever caused it (the administrator accepting
  a paper, or nobody for the job). That is the history an administrator wants
  when a parceiro asks "why did I lose the badge?".
- `/admin/documentos` shows each requirement's reach in any state (pending and
  rejected included), so the number is "who this asks", not "who loses the
  badge".
- The painel's top pill still says «Verificado» for a verified parceiro
  without the badge (that is its verification state); the Estado card below
  says plainly that the profile is shown without the badge, and why.

## Rollout

**Apply 0068 before the deploy.**

- The build deployed today keeps working after 0068: it lists the same
  parceiros, its profile page and painel checklist read the same columns
  (`required_for` is kept), its document decisions work. Its «Verificar»
  on a parceiro missing a paper is refused with SQLSTATE 23514, which it
  already shows as «Aceite pelo menos um documento…» (wrong wording, no
  error page). It still shows «Verificado» for every listed parceiro, as
  today. `tests/migration-0068.sh` runs main's own queries before and after.
- The new build reads `verified_badge` and calls
  `provider_required_document_kinds()`: without 0068 its search and painel
  would fail.

1. Apply 0064–0067 in order first (merged on main in #82, #86 and #85; this
   branch has main merged in and its gates pass on top of them).
2. `./scripts/live-migration-status.sh` shows `0068  EM FALTA` and a line:
   «0068: N de M parceiro(s) verificado(s) ou suspenso(s) não têm todos os
   documentos pedidos aceites…». Those N are put under grace. Nothing is
   removed or blocked by existing data.
3. `./scripts/apply-migrations-from.sh 0068 0068`. The status script then
   shows `0068  aplicada` and the counts under grace and without the badge.
4. Deploy. `/api/cron/expire` gains `documentsExpired` in its summary.
5. When the owner is ready (ideally after telling those parceiros which
   papers to send), an administrator applies the rule at `/admin/documentos`.
6. As counsel names the papers per trade, administrators add requirements per
   category at `/admin/documentos` (creating the kinds first if needed).

To reverse: a new migration that drops the triggers and restores 0044's
guard; the columns and table can stay. Removing every requirement at
`/admin/documentos` already gives every verified parceiro the badge back
without a migration (verifying then needs one accepted document, as before).

## What the owner/lawyer must add (not written here)

Legal text is a person's job (CLAUDE.md, "never automate"). No legal draft or
legal page was touched. The owner and counsel should decide and add:

- **Which papers each trade needs.** For every vertical opened at launch
  (Casa e Reparações, Beleza e Bem-estar, Aulas e Explicações, Transporte e
  Mudanças, Auto, Comida e Catering, Tecnologia e Profissionais, Eventos):
  the documents counsel requires (for example a health licence for food, a
  driving or transport licence for transport, a professional registration
  where one exists), whether any depend on the legal form (individual or
  company), and how long each is valid. Administrators then enter them at
  `/admin/documentos`; nothing needs a developer.
- **Condições para fornecedores / Termos:** what «Verificado» means (every
  paper NGUEZA asks for the parceiro's activity, accepted and valid), that
  NGUEZA may ask for new papers, and that the badge is shown only while they
  are accepted and valid, while the listing stays.
- **Privacidade:** NGUEZA now records the expiry date of a parceiro's
  documents (for example the identity card), set by the reviewer. Say it is
  kept with the document and used only to know when the paper stops counting.
- **The help page** (`/ajuda#verificado`, not a legal text) was updated in
  plain words to say the badge needs every requested paper and can go when
  one lapses. The owner may want to reword it.

## Acceptance

- [x] `document_requirements` exists with RLS: everyone reads it, only an
      administrator inserts, updates or deletes; a visitor has SELECT only;
      a scope cannot repeat (NULLs included); a supplier type outside
      venue/service is refused; inserts and deletes are audited
      (`24_document_requirements.sql`).
- [x] The seed equals today's checklist: identity and NIF for everyone,
      commercial registration and space rights for venues.
- [x] A parceiro owes general rows, its type's rows, and the rows of its own
      category, its active services' categories and all their ancestors; an
      inactive service and a retired kind owe nothing.
- [x] `documents_complete` follows: a document accepted, rejected, withdrawn,
      re-dated; a requirement added or removed; a kind retired; the
      parceiro's category changed; a service added or retired; a category
      moved. The scheduled job takes it when a paper expires overnight, once.
- [x] Nobody but the database writes `documents_complete`; nobody starts a
      grace; only an administrator ends one; the owner cannot touch either.
- [x] Visitors read `verified_badge` but not `documents_complete` or
      `documents_grace`; signed-in users read all three
      (`13_service_areas.sql`'s column list updated).
- [x] An administrator cannot verify with a required kind missing, waiting,
      rejected or expired; the error names the kinds and the constraint.
      Reinstating a suspended parceiro is exempt and shows no badge.
- [x] `provider_required_document_kinds()` answers the owner and
      administrators and is empty for anyone else; visitors cannot call it;
      the internal functions are no session role's to call.
- [x] Search cards and the public profile show the badge only for
      `verified_badge`; a listed parceiro without it is still found
      (`document-requirements.test.ts`).
- [x] The painel checklist and the admin review list exactly the owed kinds,
      with expiry dates and expired papers; the admin page offers «Verificar»
      only when nothing is missing.
- [x] `/admin/documentos` adds and removes requirements, creates, edits,
      retires and reactivates kinds, and applies the rule to everyone under
      grace; each is refused to non-administrators (integration, as each
      person).
- [x] `tests/migration-0068.sh`: on a database built as live, 0068 removes
      no badge, puts exactly the incomplete verified/suspended parceiros under
      grace, leaves `updated_at` and the audit log alone, keeps main's queries
      working, and the status script's count matches beforehand.
- [x] `scripts/live-migration-status.sh` recognises 0068 and counts, read-only,
      who is (or will be) under grace and who is listed without the badge.
- [x] Unit: the checklist with owed kinds handed in, expiry on and after the
      last day, the longest validity, `badgeState`, `documentCounts`.
- [x] `spec/schema.sql` regenerated; no new client JS.

## Hand check at 390px

Done by hand on 22 December 2026, at 390 × 844, against a local database
built with `WITH_REFERENCE=1 WITH_DEMO=1` (`ngz_54a_view`, dropped after),
signed in with a mock JWKS (no live Supabase). Fixture changes for the check:
Casa da Baía put under grace with its space-rights paper removed; a
«Comprovativo de morada» requirement for Salas de conferência (Centro Kianda's
category); a last valid day on Centro Kianda's identity card.

- **/procurar (visitor):** five cards; Centro Kianda listed without the
  «✓ Verificado» pill, the other four with it (Casa da Baía under grace). No
  horizontal overflow.
- **/fornecedor/centro-kianda-conferencias:** no «✓ Parceiro verificado» seal;
  Salão Horizonte's page has it.
- **/admin/documentos (admin, aal2):** the rule card with 1 under grace,
  1 without the badge, 1 pending with papers to accept, each linking to its
  filter; five requirement rows, the category one reading «Todos os parceiros
  em Salas de conferência (e subcategorias) · 1 parceiro»; long kind names
  truncate in the select without overflow. Asking for «Outro documento» for
  venues through the form saved it with `created_by` the admin, showed the
  confirmation, and took the badge from every venue but Casa da Baía (under
  grace); «Deixar de pedir…» removed it and the badges came back.
- **/admin/fornecedores/<Casa da Baía>:** checklist pills (space rights
  «em falta»), «Selo: Mostra «Verificado» por tolerância…», the one-parceiro
  «Aplicar a regra…» box naming the missing paper. Pressing it ended the grace
  («Regra aplicada…»; selo now «Visível, mas sem «Verificado»…»).
- **/admin/fornecedores/<Centro Kianda>:** «aceite até 31/03/2031» on the
  identity pill; each document has a «Válido até (opcional)» date field
  pre-filled with its current date; recording 30/06/2030 through the form
  saved it. «Abrir» was stretching to the form's height: fixed
  (`alignSelf: flex-start`).
- **/painel/<Centro Kianda> (owner):** the Estado card says «O seu perfil
  continua visível, mas sem «Verificado» até estes 3 documentos serem aceites:
  …» and lists the five owed papers, the category one included without
  «(opcional)»; «Válido até 30/06/2030» under the identity card. With that
  date moved into the past, the identity line turned red, «Fora da validade.
  Envie um documento actual.», with «Enviar outro».
- **/painel/<Salão Horizonte>:** «O seu perfil mostra «Verificado»: todos os
  documentos pedidos estão aceites.»
- **/admin/fornecedores?estado=sem_selo:** lists Centro Kianda and Casa da
  Baía (after its grace ended), with the «Sem selo» and «Em tolerância»
  filter tabs.
