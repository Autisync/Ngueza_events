# Slice legal-texts-v1 — the six legal documents (drafts for review)

**Status:** superseded by slice 41b (`spec/slices/41b-legal-admin.md`).
The six texts below are now drafts in the database
(`seed/reference/04_legal_drafts.sql`), edited and published at
`/admin/legal`. `app/LegalPage.tsx`, `app/legal-meta.ts` and `LEGAL_DRAFT`
no longer exist; `publish_legal_document()` refuses a draft that still has
a placeholder. Where this file names them, read "the draft in the admin
area". The owner decisions, placeholders, review to-do and follow-ups
still apply.
**Why it needs a person:** CLAUDE.md lists legal text under "Never
automate". These are generic drafts written to match what the code really
does; a human decides what NGUEZA promises.

## Purpose

Replace the provisional Termos, Privacidade and Cancelamento with a
complete first set, add the three documents a marketplace needs
(Condições para Fornecedores, Cookies, Regras de Avaliações e Conteúdos),
and link them all from one place. Every sentence describes what the system
actually does today. Where the system does not do something yet (account
closure, data export, review moderation), the text says the request is
handled by the team by hand, or does not promise it.

## The six routes

| Route | Document |
|---|---|
| `/termos` | Termos de Utilização |
| `/privacidade` | Política de Privacidade |
| `/cancelamento` | Política de Cancelamento |
| `/condicoes-fornecedores` | Condições para Fornecedores |
| `/cookies` | Política de Cookies |
| `/regras-de-conteudo` | Regras de Avaliações e Conteúdos |

All six are server components with zero client JS, rendered through
`app/LegalPage.tsx` (title, version line, draft notice, `LegalNav`).
`app/LegalNav.tsx` lists the six and Ajuda. Shared facts (operator,
version, draft flag, contact email) live in `app/legal-meta.ts`.
The JS budget script checks the three new routes.

Links: footer (all six), sign-up (`/termos`, `/privacidade`; the checkbox
now also states "Tenho 18 anos ou mais"), supplier registration
(`/condicoes-fornecedores`, informational only — no acceptance is recorded).

## Owner decisions (2026-12-02), binding for every document

- Operator: a NGUEZA company being registered — `[DENOMINAÇÃO SOCIAL]`
  (sociedade em constituição), `[NIF]`, `[SEDE]`. Never invented.
- The client pays the supplier directly. NGUEZA is an intermediary, never
  receives or holds the client's money, and is not a party to the contract
  between client and supplier.
- Free for suppliers during launch; fees later with at least 30 days'
  notice, never retroactive.
- Contact for data and legal matters: `privacidade@ngueza.co.ao`.
- The APD has not been notified. The texts claim no notification,
  registration or authorisation; they state the right to complain to the APD.
- Minimum age 18 to create an account.
- Disputes: NGUEZA helps but does not decide, and guarantees no refund or
  outcome.
- Launch in Luanda, events first, opening to every kind of service.
  Physical products are not live; only one sentence says new features will
  have their own terms.
- Angolan law; courts of the Comarca de Luanda, without prejudice to
  mandatory consumer rules.
- Laws cited, without article numbers: Lei n.º 22/11 (dados pessoais),
  Lei n.º 15/03 (defesa do consumidor). Lei n.º 23/11 is not cited.

## Placeholders still in the texts

`tests/unit/legal-placeholders.test.ts` fails if `LEGAL_DRAFT` is set to
false while any of these remains.

| Placeholder | Where | Note |
|---|---|---|
| `[DENOMINAÇÃO SOCIAL]`, `[NIF]`, `[SEDE]` | `app/legal-meta.ts` (all documents) | After the company is registered |
| `[DATA DE ENTRADA EM VIGOR]` | `app/legal-meta.ts` | Same string as the new `legal_documents` version |
| `[PAÍS DO SENTRY]` | Privacidade §4 | Sentry data region (EU or US) |
| `[FORNECEDOR DE EMAIL E PAÍS]` | Privacidade §4 | SMTP provider behind nodemailer, and its country |
| `[CONFIRMAR: SERVIDOR PRÓPRIO DE MEDIA]`, `[PAÍS DO SERVIDOR]` | Privacidade §4 | Self-hosted MinIO/imgproxy (`deploy/media`, media.ngueza.com). Keep with its country if it holds real photos; otherwise purge it and delete the row |
| `[FUNDAMENTO DA TRANSFERÊNCIA INTERNACIONAL]` | Privacidade §5 | Basis under Lei n.º 22/11 for data in Ireland/EU and with US companies — lawyer |
| `[PRAZO: CONTA FECHADA]` | Privacidade §6 | Suggested: 30 dias |
| `[PRAZO: RESERVAS E COMPROVATIVOS]` | Privacidade §6 | Suggested: 5 anos após a data do evento (check against tax-record rules) |
| `[PRAZO: DOCUMENTOS DE VERIFICAÇÃO]` | Privacidade §6 | Suggested: 1 ano após o fecho do anúncio |
| `[PRAZO: DADOS DE NAVEGAÇÃO]` | Privacidade §6 | Suggested: 13 meses |
| `[PRAZO: PEDIDOS DE AJUDA E NOTIFICAÇÕES]` | Privacidade §6 | Suggested: 2 anos |
| `[PRAZO: REGISTO DE CONSENTIMENTO]` | Privacidade §6 | Suggested: 3 anos após cancelar a subscrição |
| `[PRAZO DE RESPOSTA]` | Privacidade §8 | Suggested: 30 dias |

The suggested periods are only suggestions. Fill each with a period the
operator can actually meet, by hand, today.

## Owner to-do before publishing

1. **Fill every placeholder** above, then set `LEGAL_DRAFT = false`.
2. **Lawyer review** of all six texts, in particular:
   - the international transfer basis (Privacidade §5);
   - whether the `ngz_sid` measurement cookie, set without consent, is
     acceptable under Lei n.º 22/11 / Lei n.º 23/11, or must wait for
     consent (Cookies §1);
   - whether the default policy's last tier (0% under 14 days) is
     acceptable under Lei n.º 15/03, or should keep a minimum refund;
   - the unilateral-change clauses (Termos §15, Fornecedores §13) and the
     liability clauses (Termos §12, Fornecedores §12).
3. **Decide the refund rules NGUEZA has not set**, then update Cancelamento
   §4–§5, Fornecedores §6, Termos §5 and the `cancelled_provider` copy in
   `app/reservas/[id]/page.tsx` together:
   - supplier cancels after the client paid (reviewer proposed: 100%);
   - a booking expires or becomes unavailable after the client paid;
   - what a «não compareceu» mark means for the money (Cancelamento §8).
   Until decided, the texts say the policy does not apply and the parties
   agree the return, with NGUEZA's help.
4. **APD**: notify the Agência de Protecção de Dados and obtain any
   transfer authorisation the lawyer says is needed. Do not change the
   texts to claim it until it exists.
5. **Create the mailbox** `privacidade@ngueza.co.ao` and make sure someone
   reads it.
6. **Write the manual runbook** for requests the product cannot do yet:
   close an account (clear `full_name`, `email`, `phone`; set
   `status = 'deleted'`; delete the waitlist row; decide on documents and
   proofs), export a person's data, delete a newsletter row, and hide or
   remove a review. Privacidade §6 relies on clearing `full_name`, which is
   what makes a review show as «Cliente NGUEZA».
7. **Migration: legal versions.** Insert `legal_documents` rows for
   `terms`, `privacy` and `cancellation` with the version string used in
   `LEGAL_VERSION`; until then every acceptance records
   `provisorio-2026-11` (and `tests/integration/legal.test.ts` expects it).
   `legal_documents.kind` allows only `terms | privacy | cancellation` and
   acceptance `context` only `signup | booking`, so recording a supplier's
   acceptance of the Condições (a `seller_onboarding` context, as
   `spec/pivot/plan.md` §8 anticipates) needs a later migration.

## Follow-ups the review found in the code (not in this slice)

These made the texts softer than they would otherwise be. Each is its own
slice:

- **Google sign-up records no acceptance and asks no age.** Add a one-time
  acceptance step after the first OAuth callback that calls
  `recordSignupAcceptance`, with the 18+ statement.
- **Reviews:** `reviews_author_insert` lets any signed-in user insert a
  published review with `booking_id` null. Tighten it to require a
  completed booking of the author's own; then Regras §1 can say "só o
  cliente de uma reserva concluída pode avaliar".
- **Provider columns:** `owner_id`, `email`, `social`, `verified_by` and
  `rejection_reason` are granted to every `authenticated` user (0052).
  Revoke them, or read them through a SECURITY DEFINER function.
- **Verification floor:** `providers_guard_verification` accepts any single
  accepted document. Require every document kind whose `required_for`
  matches the supplier type; then the texts can say "identidade".
- **Account suspension** sends no reason and no email.
- **Moderation:** no admin action hides or removes a review; upholding a
  report has no effect.
- **Analytics:** `<Analytics />` sends page paths that contain tokens
  (`/confirmar/<token>`, `/cancelar/<token>`, `/reservas/<uuid>`). Add a
  `beforeSend` that redacts them (needs a small client wrapper).
- **Analytics join:** `booking_requested` stores `profile_id` next to
  `session_id`, so a visit's events can be tied to an account. Disclosed
  in Privacidade §2; drop it if not needed.
- **Newsletter:** unsubscribed rows are kept forever; add a job that
  deletes them after the stated period.

## Acceptance criteria

- [ ] The six routes render through `LegalPage`, with the version line,
      the draft notice and `LegalNav` (six documents + Ajuda).
- [ ] Footer links all six; sign-up links Termos and Privacidade; supplier
      registration links the Condições as information only.
- [ ] Sign-up checkbox states "Tenho 18 anos ou mais".
- [ ] No text claims APD notification, registration or authorisation.
- [ ] No text says NGUEZA receives, holds or refunds money.
- [ ] No text promises a feature the code lacks (in-app deletion, data
      export, automatic moderation, products or checkout).
- [ ] Every change to terms, privacy, cookies or fees promises at least 30
      days' notice.
- [ ] Brand spelled NGUEZA throughout; copy in pt-AO with the pre-1990
      spelling the codebase uses.
- [ ] Zero client JS on the six routes (all server components); the JS
      budget script checks them.
- [ ] `npm run typecheck`, `npm run lint`, `npm run test:unit` green;
      `tests/unit/legal-placeholders.test.ts` passes.
- [ ] Checked by hand at 390px against a seeded database.
- [ ] Owner and lawyer review done, placeholders filled, `LEGAL_DRAFT`
      false, legal_documents version migration written (before merge).
