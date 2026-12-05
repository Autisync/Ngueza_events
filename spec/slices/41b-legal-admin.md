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
  `audit_log.actor_id`, so an administrator can still be erased.
- `legal_current` gains `title` and `body`. It still filters
  `published_at <= now()`, so a version scheduled for a later date is
  stored but not in force.

**`legal_drafts`**: `kind` (primary key, same six), `title`, `body`,
`updated_by`, `updated_at`.
- RLS: administrators select, insert and update. There is no delete policy:
  a draft is emptied, not removed. `anon` has no privilege at all.
- `updated_by` and `updated_at` come from a trigger (`auth.uid()`,
  `now()`), never from the row. An update that changes neither title nor
  body changes neither column, except when ON DELETE SET NULL detaches an
  erased administrator.

**`legal_acceptances.context`** gains `supplier_signup`.

**`audit_log.target_type`** gains `legal_document`. The migration rebuilds
the CHECK from the values the database holds now, so it composes with any
other slice that adds a type, in either order.

**`session_aal()`** (SQL, not SECURITY DEFINER) reads `aal` from
`request.jwt.claims`; absent means `aal1`. PostgREST sets the claim from
Supabase's verified JWT. The app's own connection sets it in `asRole()`
from the token `lib/auth.ts` verified (`ExtraClaims`). It is never taken
from a form.

**`legal_placeholders(text)`** (SQL, immutable) returns every distinct
`\[[A-ZÀ-Ý]{2,}[^]\n]*\]` match. That is the pattern of
`lib/legal-markdown.ts` `PLACEHOLDER`. Both are tested on the same examples.
Markdown links (`[Termos](/termos)`) and code such as `a[0]` do not match.

**`publish_legal_document(p_kind, p_version, p_effective_at default now())`**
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
| no draft, or empty title or body | 23514 | `legal_publish_empty` |
| a placeholder in title or body | 23514 | `legal_publish_placeholder` |
| version label already used for that kind | 23505 | `legal_documents_kind_version_key` |

If every check passes, it inserts the version with
`published_at = greatest(p_effective_at, now())`, the page's URL, the
draft's title and body, and `published_by = auth.uid()`. It then writes one
`audit_log` row with kind, version, effective date, title and the body's md5
and length. The text itself is in `legal_documents`, so audit_log does not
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
- «Guardar rascunho».
- «Pré-visualizar» saves, then shows the saved draft rendered exactly as
  the public page will render it.
- The placeholder warning lists each one.
- **Publicar**: version label and effective date (today means now; a later
  day means 00:00 in Luanda). «Rever antes de publicar» shows what will be
  published and when, then «Confirmar e publicar» or «Cancelar».
- Without an aal2 session the publish card links to `/conta/seguranca`.
- The history lists every version, and each past text can be viewed.

**Supplier registration** (`/registar-negocio`):
- With a `supplier_terms` version in force, a required checkbox reads «Li e
  aceito as Condições para Fornecedores».
- `createProvider` refuses without it (`terms_required`) before writing
  anything. With it, the acceptance is recorded in the same transaction as
  the business (`context = 'supplier_signup'`).
- With none in force, the informational line stays and nothing is recorded.

## Removed

`app/LegalPage.tsx`, `app/legal-meta.ts` (`LEGAL_DRAFT`, `LEGAL_VERSION`,
`OPERATOR`) and the TSX bodies of the six pages. The database replaces
them. The placeholders now live in the drafts, and the publish function is
what stops a draft with one.

## Rollout (a person, on live)

1. **Before merging,** apply **0061** (`./scripts/apply-migrations-from.sh
   0061 0061`).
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

## Tests

- `tests/sql/19_legal_admin.sql`, per role (anon, client, admin aal1,
  admin aal2, service_role):
  - drafts are invisible to non-administrators;
  - each publish refusal by name: placeholder, empty, missing draft,
    backdated, blank version, aal1, client, service role;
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
    acceptance, recorded with it.
- `tests/integration/legal.test.ts`: the slice-41 acceptance tests. Their
  fixtures now insert versions as the table owner, as migrations do.

## Acceptance criteria

- [ ] 0061: six kinds; `title`, `body`, `published_by`; 0042 rows still
      valid; `legal_documents` insert-only for anon, authenticated and
      service_role; `legal_drafts` with admin-only RLS; `supplier_signup`
      context; `legal_document` audit target.
- [ ] `publish_legal_document` requires admin + aal2, refuses placeholders,
      an empty draft, a past date and a blank label, writes audit_log, and
      allows a future effective date that `legal_current` ignores until then.
- [ ] `/admin/legal` in the admin nav. It lists the six with the version in
      force and whether the draft differs.
- [ ] Edit page: Guardar rascunho, server-rendered Pré-visualizar,
      placeholder list, Publicar with label, date and an in-page
      confirmation, and every past version viewable. Zero client JS.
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
      when none is.
- [ ] `spec/schema.sql` regenerated; `scripts/live-migration-status.sh`
      knows 0061.
- [ ] `npm run gates` green on a local database.
- [ ] Checked by hand at 390px against a seeded local database:
      `/admin/legal`, the edit page (preview, warnings, confirmation,
      history), a public page with and without a published text,
      `/registar-negocio` with terms in force.
