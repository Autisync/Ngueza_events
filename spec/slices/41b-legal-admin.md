# Slice 41b — legal documents edited and published by administrators

**Status:** in review.
**Supersedes:** the page drafts of slice legal-texts-v1 (PR #75). Their six
texts become drafts in the database; the TSX pages and `app/legal-meta.ts`
are gone.
**Why it needs a person:** CLAUDE.md lists legal text under "Never
automate". This slice builds the place where people write, review and
publish the texts. It publishes nothing. An administrator publishes, after
the owner and a lawyer have reviewed the text.

## Owner decisions (2026-12-05)

1. The texts live in the database, written by administrators.
   `legal_documents` rows are immutable published versions with their text.
2. One working draft per document, administrators only. Publishing copies
   the draft into a new version. It needs an administrator whose session
   passed a second factor (aal2). It is refused while the draft still has a
   placeholder or is empty. Every publication is written to `audit_log`.
3. `/admin/legal` lists the six documents. Each one has an edit page:
   draft, server-rendered preview, placeholder warnings, publish with an
   in-page confirmation step, and every past version.
4. The six public pages render the version in force from the database
   through a small server-side Markdown-subset renderer.
5. The six drafted texts from PR #75 are seeded as drafts, never published.
6. Registering a business requires accepting the Condições para
   Fornecedores once a version of them is in force, and records it.

## Review changes (2026-12-08)

The review of PR #77 found ways round the rules above. These close them:

- **Writing a draft needs aal2 too.** A draft becomes a published text, so
  a stolen password alone (aal1) must not be able to change what the next
  publication says. The `legal_drafts` insert and update policies require
  `session_aal() = 'aal2'`.
- **Publishing is bound to the reviewed text.** The confirmation step shows
  the whole text and carries its fingerprint (`legal_draft_fingerprint()`,
  md5 of title and body). `publish_legal_document()` locks the draft and
  refuses (`legal_publish_draft_changed`) if it no longer has that
  fingerprint, e.g. another administrator saved it after the review.
- **One version per kind per instant** (`legal_documents_kind_effective_key`,
  and `legal_publish_same_instant` by name). Two versions at one instant
  would leave «the version in force» to chance, and the page and the
  acceptance records could disagree. `legal_current` and the public page
  order alike (`published_at desc, id desc`).
- **Within a year.** A date more than a year ahead, or `infinity`, is
  refused (`legal_publish_too_far`): a version cannot be withdrawn.
- **A scheduled version cannot be withdrawn.** It is replaced only by a
  version with a later date. The admin page says so before publishing.
- **The database requires the supplier acceptance.** A trigger on
  `providers` refuses a business registered by an end user while
  `supplier_terms` are in force unless that person accepted that version
  with `context = 'supplier_signup'`. `createProvider` records the
  acceptance first, in the same transaction, so a direct PostgREST insert
  cannot skip it.
- **Draft changes are audited** (`legal_draft` target): who, the kind, and
  before/after fingerprints and lengths, not the text.
- **Who published is private.** `published_by` is not readable by `anon`
  or `authenticated` (column grants). The admin history reads the
  publisher from `audit_log`.
- **Public pages read one body.** The version list carries no text; only
  the version shown has its body read. Registration asks only whether a
  version is in force (`legalInForce`).
- **Claims API aligned with slice 40b.** `lib/db.ts` is 40b's: `asUser(who:
  string | JwtClaims, fn)`. `lib/legal.ts` passes `{ sub, aal }` from the
  verified token (`AdminSession`).
- The inline parser no longer rescans to the end of a paragraph for every
  unclosed `[` or `**` (it was quadratic: 200,000 unmatched brackets took
  about a minute).

## Data (0061)

**`legal_documents`** gains `title`, `body` and `published_by`.
- `kind` widens to six: `terms`, `privacy`, `cancellation`,
  `supplier_terms`, `cookies`, `content_rules`. The list lives in the CHECK
  and in `lib/legal-docs.ts` `LEGAL_KINDS`. A unit test keeps the two in step.
- `title` and `body` are both set or both null
  (`legal_documents_text_complete`). The `provisorio-2026-11` rows from 0042
  have neither and stay valid. A page whose version in force has no body
  says the text is being prepared, as these pages always have.
- **Insert-only for every application role, the service role included.**
  The 0042 admin insert policy is dropped, and INSERT, UPDATE, DELETE and
  TRUNCATE are revoked from `anon`, `authenticated` and `service_role`.
  Only `publish_legal_document()` (owned by the migration role) inserts.
  Only migrations can change or remove a row.
- `published_by` references `profiles` with ON DELETE SET NULL, like
  `audit_log.actor_id`, so an administrator can still be erased. It is not
  readable by `anon` or `authenticated`: they hold SELECT on every other
  column only.
- `unique (kind, published_at)`: two versions of one kind never take effect
  at the same instant.
- `legal_current` gains `title` and `body`. It still filters
  `published_at <= now()`, so a version scheduled for a later date is
  stored but not in force.

**`legal_drafts`**: `kind` (primary key, same six), `id` (uuid, for
`audit_log`), `title`, `body`, `updated_by`, `updated_at`.
- RLS: administrators select; administrators on an aal2 session insert and
  update (an aal1 update is refused, not silently ignored). There is no
  delete policy: a draft is emptied, not removed. `anon` has no privilege
  at all.
- Every change to the title or body writes an `audit_log` row
  (`legal_draft`): the kind, the title, and before/after fingerprints and
  lengths.
- `updated_by` and `updated_at` come from a trigger (`auth.uid()`,
  `now()`), never from the row. An update that changes neither title nor
  body changes neither column, except when ON DELETE SET NULL detaches an
  erased administrator.

**`legal_acceptances.context`** gains `supplier_signup`.

**`audit_log.target_type`** gains `legal_document` and `legal_draft`. The migration rebuilds
the CHECK from the values the database holds now, so it composes with any
other slice that adds a type, in either order.

**`session_aal()`** (SQL, not SECURITY DEFINER) reads `aal` from
`request.jwt.claims`; absent means `aal1`. PostgREST sets the claim from
Supabase's verified JWT. The app's own connection sets it in `asRole()`
from the token `lib/auth.ts` verified (`JwtClaims`). It is never taken
from a form.

**`legal_draft_fingerprint(title, body)`** (SQL, immutable): md5 of title,
newline, body. The review step carries it; publishing checks it.

**`legal_placeholders(text)`** (SQL, immutable) returns every distinct
`\[[A-ZÀ-Ý]{2,}[^]\n]*\]` match. That is the pattern of
`lib/legal-markdown.ts` `PLACEHOLDER`. Both are tested on the same examples.
Markdown links (`[Termos](/termos)`) and code such as `a[0]` do not match.

**`publish_legal_document(p_kind, p_version, p_draft_fingerprint, p_effective_at default now())`**
is SECURITY DEFINER with `search_path = public`. It is revoked from
`public` and `anon` and granted to `authenticated`, and is checked in
`tests/sql/06_function_grants.sql`. It refuses, each by name so the app
can say why:

| Check | errcode | constraint name |
|---|---|---|
| not an administrator | 42501 | — |
| session not aal2 | 42501 | `legal_publish_needs_aal2` |
| version label blank or over 40 | 23514 | `legal_publish_version` |
| effective date more than a minute in the past | 23514 | `legal_publish_backdated` |
| effective date more than a year ahead, or not finite | 23514 | `legal_publish_too_far` |
| no draft, or empty title or body | 23514 | `legal_publish_empty` |
| draft changed since review (fingerprint differs or is missing) | 23514 | `legal_publish_draft_changed` |
| a placeholder in title or body | 23514 | `legal_publish_placeholder` |
| another version of that kind at the same instant | 23514 | `legal_publish_same_instant` (backed by 23505 `legal_documents_kind_effective_key`) |
| version label already used for that kind | 23505 | `legal_documents_kind_version_key` |

The draft is read `for update`, so no save slips in between the checks and
the copy.

If every check passes, it inserts the version with
`published_at = greatest(p_effective_at, now())`, the page's URL, the
draft's title and body, and `published_by = auth.uid()`. It then writes one
`audit_log` row with kind, version, effective date, title, the reviewed
fingerprint and the body's md5 and length.

**`providers_require_supplier_terms`** (trigger, INVOKER, before insert on
`providers`): when an end user (`acting_as_end_user()`) registers a
business while a `supplier_terms` version is in force, that person must
have a `legal_acceptances` row for that version with `context =
'supplier_signup'`; otherwise 23514 `providers_supplier_terms_accepted`.
The service role, migrations and seeds pass. The text itself is in `legal_documents`, so audit_log does not
copy it.

## The Markdown subset (`lib/legal-markdown.ts`, `app/LegalMarkdown.tsx`)

`## h2`, `### h3` (`#` reads as h2, deeper as h3; no h1), paragraphs,
`-`/`*` bullets, `1.` numbered lists (with `start`), `**bold**`, links and
simple pipe tables with a `| --- |` rule.
- A blank line ends a bullet list, so two groups of points stay two lists.
  A numbered list carries on across one.
- A backslash escapes `\ * [ ] ( ) | # - .`.
- Links are kept only for a path on the site (`/…`, not `//`), `#anchor`,
  `https://` (no credentials) and `mailto:` with a plain address. Anything
  else (`javascript:`, `data:`, `http:`, `//host`, quotes, whitespace,
  backslashes) keeps its text and loses the link. https links get
  `rel="noopener noreferrer nofollow"`.
- The parser produces a tree. The component turns it into React elements,
  so every piece of text is a React text child: no `dangerouslySetInnerHTML`,
  no HTML from the text. A server component, zero client JS.

## Screens

**Public pages** `/termos`, `/privacidade`, `/cancelamento`,
`/condicoes-fornecedores`, `/cookies`, `/regras-de-conteudo`:
- They render through `app/LegalDocumentPage.tsx`, with
  `force-dynamic` so a scheduled version takes effect on time.
- Under the title: «Versão X · em vigor desde <data, Africa/Luanda>».
- «Outras versões» links each other published version with text
  (`?versao=`). An old or upcoming version says it is not in force and
  links the current one.
- With no text in force, the page keeps today's «a ser preparado» message.
- `LegalNav` lists the six and Ajuda.

**`/admin/legal`** (admin nav, group «Textos»): the six documents. Each
shows the version in force, a scheduled one, whether the draft differs from
what is published, and how many fields are still to fill.

**`/admin/legal/[kind]`**: plain server-rendered forms, no client JS.
- Title and body textarea with a short formatting guide.
- «Guardar rascunho». Without an aal2 session the buttons are disabled and
  the page links to `/conta/seguranca` (the database would refuse anyway).
- «Pré-visualizar» saves, then shows the saved draft rendered exactly as
  the public page will render it.
- The placeholder warning lists each one.
- **Publicar**: version label and effective date (today means now; a later
  day means 00:00 in Luanda, at most a year ahead). «Rever antes de
  publicar» shows the whole text that will be published and when, then
  «Confirmar e publicar» or «Cancelar». The confirmation carries the text's
  fingerprint; if the draft changed in between, publishing is refused with
  «O rascunho foi alterado desde a revisão».
- The page says a scheduled version cannot be withdrawn, only replaced by
  one with a later date.
- Without an aal2 session the publish card links to `/conta/seguranca`.
- The history lists every version, and each past text can be viewed.

**Supplier registration** (`/registar-negocio`):
- With a `supplier_terms` version in force, a required checkbox reads «Li e
  aceito as Condições para Fornecedores».
- `createProvider` refuses without it (`terms_required`) before writing
  anything. With it, the acceptance is recorded first, in the same
  transaction as the business (`context = 'supplier_signup'`), and the
  database refuses any business without it.
- With none in force, the informational line stays and nothing is recorded.

## Removed

`app/LegalPage.tsx`, `app/legal-meta.ts` (`LEGAL_DRAFT`, `LEGAL_VERSION`,
`OPERATOR`) and the TSX bodies of the six pages. The database replaces
them. The placeholders now live in the drafts, and the publish function is
what stops a draft with one.

## Rollout (a person, on live)

1. **Before merging,** apply **0061** (`./scripts/apply-migrations-from.sh
   0061 0061`).
   - 0061 changed during review (8 Dec 2026). If an earlier version of it
     was ever applied to a shared database, stop: do not apply it again,
     say so, and a follow-up migration will carry the difference.
     `scripts/live-migration-status.sh` reports 0061 as applied only for
     the reviewed version (the fingerprint parameter and the providers
     trigger).
   - The build live today only reads `legal_current`'s old columns and
     inserts into `legal_acceptances`, so it keeps working.
   - The 41b build reads `title` and `body`, so it needs 0061 first.
   - `scripts/live-migration-status.sh` knows 0061.
2. **Merge.** Vercel deploys.
3. **The owner loads the drafts:**
   `psql "$MIGRATION_DATABASE_URL" -v ON_ERROR_STOP=1 -f seed/reference/04_legal_drafts.sql`.
   - It is safe to run again: `on conflict (kind) do nothing` never
     overwrites a draft edited in the admin area.
4. **Later, by hand:** the owner and a lawyer review the drafts. An
   administrator fills the placeholders, then publishes each document from
   `/admin/legal` with a verified (aal2) session.
   - The open questions in `spec/slices/legal-texts-v1.md` still apply.
   - Until terms, privacy and cancellation have a version with text,
     acceptances keep recording `provisorio-2026-11`.
   - Publishing and saving drafts need an aal2 session even while
     `ADMIN_REQUIRE_MFA` is off: the administrator verifies the session at
     `/conta/seguranca` first.

**Rollback.** Revert the deploy only; leave 0061 in place. The previous
build works with it: its legal code only reads `legal_current`'s old
columns and inserts into `legal_acceptances`, and main's integration suite
passes on a database with 0061 except the fixtures in
`tests/integration/legal.test.ts` that insert versions as the service role
(test-only). Do not drop `legal_documents.title`/`body`, `legal_drafts` or
the providers trigger once anything is published: the published texts are
what people accepted. If the supplier-acceptance trigger must be lifted in
an emergency, that is a new migration, not an edit.

## Tests

- `tests/sql/19_legal_admin.sql`, per role (anon, client, admin aal1,
  admin aal2, service_role):
  - drafts are invisible to non-administrators;
  - writing a draft needs an administrator on aal2 (aal1 and a token with
    no aal claim are refused); every text change is in audit_log;
  - each publish refusal by name: placeholder, empty, missing draft,
    backdated, too far (a year and a day, infinity), blank version, draft
    changed since review (and no fingerprint), same instant, aal1, no aal
    claim, client, service role;
  - `published_by` not readable by anon or authenticated;
  - with supplier terms in force, a direct insert into `providers` is
    refused until the person accepted at supplier registration; acceptance
    at sign-up does not count; the service role passes;
  - the audit row is written;
  - a reused label is refused;
  - a future effective date is stored but not in force;
  - nobody can rewrite or delete a version, the service role included;
  - six kinds, title and body both or neither;
  - `supplier_signup` exists;
  - erasing a publisher keeps the versions.
- `tests/sql/06_function_grants.sql`: `publish_legal_document` is not
  callable by `anon`, and the helpers are not SECURITY DEFINER.
- `tests/unit/legal-markdown.test.ts`: every block and inline form, plus
  injection attempts (script/img/attribute HTML in text, headings, lists,
  tables, link labels; `javascript:`, `data:`, `//host`, `http:`,
  credentials, quote-breaking hrefs) and effective dates in Luanda.
- `tests/unit/legal-placeholders.test.ts`: the placeholder pattern, the
  seed holds six drafts with placeholders and publishes nothing, each page
  renders through `LegalDocumentPage`, and the kinds match the migration.
- `tests/integration/legal-admin.test.ts`:
  - drafts saved and summarised;
  - non-administrators refused;
  - each publish refusal through `lib/legal.ts`;
  - publish now, a second version, old versions readable, `?versao=`
    fallback;
  - a scheduled version;
  - supplier registration with no terms in force, refused without
    acceptance, recorded with it, rolled back with an unavailable
    category, and a direct insert refused by the database;
  - an aal1 administrator cannot save a draft; draft changes are audited;
  - a draft changed after review is not published; two versions at one
    instant and a date over a year ahead are refused.
- `tests/integration/legal.test.ts`: the slice-41 acceptance tests. Their
  fixtures now insert versions as the table owner, as migrations do.

## Acceptance criteria

- [ ] 0061: six kinds; `title`, `body`, `published_by` (not publicly
      readable); 0042 rows still valid; `legal_documents` insert-only for
      anon, authenticated and service_role; one version per kind per
      instant; `legal_drafts` readable by administrators and writable only
      on aal2, with every text change audited; `supplier_signup` context;
      `legal_document` and `legal_draft` audit targets.
- [ ] `publish_legal_document` requires admin + aal2 and the fingerprint of
      the reviewed draft; refuses placeholders, an empty draft, a past date,
      a date over a year ahead, a blank label and a second version at the
      same instant; writes audit_log; and allows a future effective date
      that `legal_current` ignores until then.
- [ ] `/admin/legal` in the admin nav. It lists the six with the version in
      force and whether the draft differs.
- [ ] Edit page: Guardar rascunho, server-rendered Pré-visualizar,
      placeholder list, Publicar with label, date and an in-page
      confirmation that shows the whole text and refuses it if it changed,
      and every past version viewable. Zero client JS.
- [ ] The six public pages render the version in force from the database
      with «Versão X · em vigor desde …» (Africa/Luanda) and links to other
      versions. They keep the «a ser preparado» message when no text is in
      force, and keep `LegalNav`.
- [ ] Renderer: the subset above; no `dangerouslySetInnerHTML`; links
      restricted to paths, https and mailto; unit-tested against injection.
- [ ] `LEGAL_DRAFT` / `app/legal-meta.ts` / `app/LegalPage.tsx` removed.
- [ ] `seed/reference/04_legal_drafts.sql`: the six texts as drafts,
      placeholders kept, `on conflict do nothing`, nothing published.
- [ ] Supplier registration requires and records acceptance when a
      `supplier_terms` version is in force, and keeps the informational line
      when none is. The database refuses a business registered by any other
      route without that acceptance.
- [ ] `spec/schema.sql` regenerated; `scripts/live-migration-status.sh`
      knows 0061.
- [ ] `npm run gates` green on a local database.
- [ ] Checked by hand at 390px against a seeded local database:
      `/admin/legal`, the edit page (preview, warnings, confirmation,
      history), a public page with and without a published text,
      `/registar-negocio` with terms in force.
