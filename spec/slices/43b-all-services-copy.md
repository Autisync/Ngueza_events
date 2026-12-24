# Slice 43b — NGUEZA speaks as a marketplace for every service; one email domain

**Status:** in review.
**Migration:** none. No label this slice changes is held in the database
(see decision 4).
**Owner decisions:** «parceiro» is the umbrella word (plan §7, decision 10,
1 December 2026). On 17 December 2026: every service vertical is bookable
and marketed at launch; no commission on bookings, ever, and revenue comes
from parceiro subscriptions (three months free from launch day); every
email address is on `ngueza.co.ao`.

**Changes for visitors, clients and parceiros:** the site, its emails and
the admin speak of «parceiros» and of services in general, not of
«fornecedores» and event venues only. Booking and newsletter mail is sent
from `ngueza.co.ao`. Nothing changes in what anyone can do.

## The problem

- About 100 user-facing strings still said «fornecedor(es)»: the header's
  «Para fornecedores», «Painel do fornecedor», the home page's «Procurar
  fornecedores», every admin title, booking and quote emails, help topics,
  report labels (readiness audit E13, `.claude/uxplan/readiness.md`).
- The site described itself as a venue finder: the home and site title
  «encontre e reserve espaços para o seu evento», the meta and OpenGraph
  description «Salões de festas, casas de eventos e salas de conferência»,
  the app manifest, `/procurar` titled «Procurar espaços em Luanda» and
  counting «espaços» when no category was chosen, the footer, the waitlist
  and the parceiro call to action. Smaller labels assumed an event too:
  cancellation tiers «Até ao início do evento», «Dias antes do evento»,
  «Dicas para o seu evento», «Ver espaços livres nesse dia» for a lost
  date of any category, the photo guidance «a sala montada para uma festa».
- The home page's trust strip said **«0% Comissão»**. True of bookings,
  but it reads as «free», and parceiros will pay a subscription after the
  launch period.
- Mail defaulted to `reservas@ngueza.com` and `novidades@ngueza.com`.
  `ngueza.com` has no MX and is not the domain the owner uses; admin and
  legal texts use `ngueza.co.ao` (readiness O5).
- Nothing stopped the old word or the old domain coming back.

## Decisions

1. **Copy, not code.** Every user-facing string, page title, meta
   description, email, notification and admin label says «parceiro(s)»,
   with articles, adjectives and pronouns agreeing («o parceiro
   confirma», «Parceiros verificados», «Rever parceiro»). Identifiers,
   database columns, stored keys, routes and URLs keep their names:
   renaming a public URL needs redirects and breaks links already shared.
   **URLs that still say fornecedor** (left on purpose, listed for a later
   slice with redirects):
   - `/fornecedor/<slug>`, every public parceiro page, in the sitemap and
     robots;
   - `/admin/fornecedores` and `/admin/fornecedores/<id>`;
   - `/condicoes-fornecedores`, a legal document;
   - `/denunciar?tipo=fornecedor` and `/ajuda?assunto=fornecedor` (the
     second is also the topic key stored in `support_requests.topic`, under
     a CHECK from 0038).
2. **All-services wording that still reads naturally for events.** Site
   and home title «NGUEZA — encontre e reserve serviços em Angola»; hero
   «Encontre e reserve serviços em Luanda»; one concrete range, «Do salão
   de festas ao canalizador», in the meta, OpenGraph and manifest
   descriptions and under the hero; button «Procurar serviços»;
   `/procurar` is «Procurar serviços em Luanda» and counts «parceiros»
   unless a venue category is chosen (then «espaços»). The parceiro call
   is «Presta serviços em Luanda?» and names several verticals. Quote
   requests ask «Data pretendida». Booking tips, cancellation tiers and the
   lost-date email speak of the booking or the day, not of an event. Event
   examples (placeholders, the waitlist's «Salão de festas em Talatona,
   disponível a 15 de Dezembro?») stay: they are examples, and events are
   the first vertical.
3. **«Sem comissão», precisely.** The trust strip says «Sem comissão nas
   reservas»; the parceiro call says «Sem comissão sobre as reservas: a
   NGUEZA vive de uma assinatura dos parceiros, não do que os clientes lhe
   pagam.» No «0%» is left. No price or free period is promised in copy:
   that belongs to the subscription terms (below).
4. **No migration.** Checked: no category, document kind or price unit
   in `seed/reference` says «fornecedor». Database-held texts that still
   carry the word: the legal drafts (the lawyer's), the
   `support_requests.topic` key `fornecedor` (a key; its label in
   `lib/support.ts` is «Sou parceiro»), and the notes of the platform
   default cancellation policy (`seed/reference/00_taxonomy.sql`, row
   `30000000-…-0001`: «Aplicada quando o fornecedor não define uma política
   própria.»). Those notes are copied into each booking's
   `policy_snapshot` but no screen or email shows them (the parceiro's
   cancellation page shows only the parceiro's own policy notes), so they
   stay. Live already holds the row and the seed inserts with `on conflict
   do nothing`, so editing the seed would change only fresh databases;
   if the notes are ever displayed, change them with a data migration.
5. **Not changed, on purpose.**
   - The newsletter consent text (`lib/newsletter.ts CONSENT_TEXT`,
     «…novidades da NGUEZA sobre fornecedores e datas disponíveis…») is
     recorded word for word with every subscription
     (`newsletter_consent_events`). A new wording is a new consent text,
     the owner's to approve; listed below.
   - Legal documents (Termos, Privacidade, Condições para Fornecedores and
     their drafts in `seed/reference/04_legal_drafts.sql`) and the title
     «Condições para Fornecedores» are the lawyer's.
6. **One email domain.** Defaults in code: booking, account and report
   mail from `NGUEZA <no-reply@ngueza.co.ao>` (`EMAIL_FROM_TRANSACTIONAL`),
   newsletter from `NGUEZA <novidades@ngueza.co.ao>`
   (`EMAIL_FROM_MARKETING`, still a separate identity so an unsubscribe
   cannot stop booking mail), people write to `suporte@ngueza.co.ao`
   (upload fallbacks, the suspension email), data requests to
   `privacidade@ngueza.co.ao`. `.env.example`, docs, deploy files, seeds
   and tests follow; nothing says `ngueza.com`. A Reply-To is not added
   here: slice 35b (PR #85) adds `Mail.replyTo` and `SUPPORT_EMAIL`, and
   this slice keeps out of `lib/email.ts` beyond the two defaults to merge
   cleanly. Instead the owner's checklist makes `no-reply@` an alias to
   `suporte@`, so a reply to a booking email reaches a person.
7. **`docs/email-domain.md`**, the owner's checklist: the mailboxes, the
   DNS records for Resend (DKIM as Resend issues it, the `send.` MX and
   SPF), MX and SPF for the mail host, DMARC `p=none` then `p=quarantine`,
   verifying the domain in Resend, two Resend keys, Supabase Auth's custom
   SMTP (the built-in mailer sends a few emails an hour, only to the team,
   and lands in spam), its rate limit and URL settings, the Vercel
   variables (and the warning that an old `EMAIL_FROM_*` set to
   `@ngueza.com` overrides the new default), and how to check SPF, DKIM
   and DMARC pass. No DNS record or secret was changed by this slice.
8. **A CI check keeps it so.** `scripts/check-copy.mjs`, in the forbidden
   patterns job and in the unit suite (`tests/unit/copy-check.test.ts`),
   fails on «fornecedor» in `app/` and `lib/*.ts` (which includes every
   `lib/*-labels.ts`), on `ngueza.com` there and in `.env.example`, and on
   «serviço(s) verificado(s)»: NGUEZA verifies who the parceiro is, not
   the service (`/ajuda#verificado`), so the claim is «parceiros
   verificados». Allowed without a mark: comments (a comment line, a
   doc-comment line, and a `/* … */`, `{/* … */}` or trailing `// …` span;
   only the span is skipped, so copy after `{/* note */}` on the same line
   is still checked), URL paths (`/fornecedor/…`, `/admin/fornecedores`,
   `/condicoes-fornecedores`), identifiers (`ReservasFornecedor`,
   `function Fornecedores`), the admin sidebar's route key, a
   `?tipo=fornecedor` query value, the stored key quoted in lower case
   (`'fornecedor'`, the support topic and report target, as in #85's
   `appealLines('fornecedor')`), and the legal title «Condições para
   Fornecedores». Anything else needs a
   `copy-allow: <why>` comment on the line or `copy-allow-next-line:
   <why>` above it; today six lines carry one (two for the admin route keys, report URL
   value, slug fallback, support topic key, consent text).

## Accepted trade-offs

- Public URLs keep «fornecedor» until a slice adds redirects. A visitor
  sees it only in the address bar.
- The check is a word test, not a parser: copy split so that «fornece» and
  «dor» sit on two lines would pass. Nobody writes that by accident.
- Placeholders and examples still name events (a salão, a casamento):
  events are the first vertical and the examples read naturally.

## Rollout

No migration and no data change, so it can deploy at any time relative to
the owner's migration runs. Merge after #82, #85 and #86 (58c). Those PRs
touch the same files, so this branch must be rebased onto main once they
are in, and re-swept before it goes green:

- **#85** conflicts in `.env.example` (keep this branch's `ngueza.co.ao`
  senders; #85 still has `reservas@ngueza.com` and `novidades@ngueza.com`),
  `app/admin/utilizadores/[id]/page.tsx` (#85 adds «<h2>Fornecedores</h2>»
  and «Esta conta não tem fornecedores.»: write «Parceiros» and «Esta
  conta não tem parceiros.»), `docs/runbooks.md`, `lib/notify.ts` and
  `tests/unit/notify.test.ts` (keep #85's appeal lines and this branch's
  wording), plus the shared `scripts/db-test.sh`, `spec/schema.sql`,
  `scripts/live-migration-status.sh` and `tests/integration/booking.test.ts`
  (take #85's side: this branch does not change them). Checked on the
  merge tree of this head with #85: after the review fixes the copy check
  flags only those two admin lines and the two `.env.example` senders.
  #85's `appealLines('fornecedor')` passes as a quoted key.
- **#86 (58c)** conflicts only in the shared files and
  `tests/integration/admin.test.ts`; the copy check passes on the merge
  tree.
- **#82 (58b)** merges cleanly; the copy check passes on the merge tree.

- **#88 (43c), #89 (72), #90 (54a), #91 (47b)** merged into this branch
  on 24 December 2026 (merge, not rebase). Conflicts and how they were
  resolved: the home page's metadata, hero, button and parceiro call,
  `/procurar`'s title and description, «Data pretendida» and the footer
  lede keep this slice's wording inside main's structure (the taken-day
  empty state, the prefilled quote form); the dashboard top bar keeps
  43c's business title and this slice's search label. 43c's shell labels
  «Registar negócio», «O meu negócio» and «Os meus negócios» (the
  `/painel` page is now the list of businesses) and its footer link
  «Condições para parceiros» are kept: none says «fornecedor». `/ajuda`'s
  «Verificado» paragraph is 54a's; the parceiro booking page is 43c's
  layout, already with «Cancelamentos pelo parceiro»; the parceiro
  cancellation email's subject is 47b's «Reserva cancelada — …». Slice
  72's unit test asserted «0% Comissão» and «Sem comissão sobre nenhuma
  reserva»; it now pins decision 3's wording and no «0%». Every string
  #88 to #91 added under `app/` and `lib/` was read: none says
  «fornecedor» or assumes an event outside examples, so no further copy
  changed.

Then rerun every gate. After the deploy, by the owner, in this order
(`docs/email-domain.md`):

1. Mailboxes `suporte@`, `privacidade@`, aliases `no-reply@` → `suporte@`
   and `dmarc@`, at a mail host.
2. DNS for Resend, the mail host's MX and SPF, DMARC `p=none`.
3. Verify `ngueza.co.ao` in Resend; two sending keys.
4. Supabase Auth custom SMTP through Resend; pt-PT auth email templates.
5. Vercel: `RESEND_API_KEY`; remove or correct any `EMAIL_FROM_*` still on
   `@ngueza.com`; redeploy.
6. After 2 to 4 weeks of clean DMARC reports, `p=quarantine`.

Until step 5, production keeps whatever `EMAIL_FROM_*` Vercel holds today
(a set variable overrides the new default).

## What the owner/lawyer must add (not written here)

- **Newsletter consent text** in «parceiros» wording, e.g. replacing
  «sobre fornecedores e datas disponíveis». A new text is a new consent
  version; existing subscribers keep the text they accepted.
- **Legal documents**: Termos, Privacidade and the drafts in
  `seed/reference/04_legal_drafts.sql` say «fornecedor» throughout and
  describe the launch as events first; «Condições para Fornecedores» may
  become «Condições para Parceiros» (then a new route with a redirect).
- **Subscription terms**: the parceiro subscription, the three months free
  from launch day (or from a later parceiro's own sign-up), what happens
  after, and that no commission is taken on bookings.
- **Supabase Auth email templates** in pt-PT (confirm sign-up, reset
  password, change email).

## Acceptance

- [x] No «fornecedor» in user-facing copy under `app/` or `lib/` outside
      URLs, identifiers, stored keys, the legal title and the consent text
      (`node scripts/check-copy.mjs` passes; the unit test runs it on the
      tree).
- [x] The check fails on the word in any case and number, on the old
      domain, and when a route sits on the same line as copy; a mark
      covers only its own line or the next (unit tests).
- [x] Site, home, `/procurar`, OpenGraph and manifest titles and
      descriptions speak of services, not venues only, and claim
      «parceiros verificados», never verified services (the check fails
      on «serviços verificados»; unit test).
- [x] The check skips only a comment span, not copy after it on the same
      line, and allows the quoted support-topic key but not wording
      around it (unit tests).
- [x] No «0%» claim; «Sem comissão nas reservas», and the parceiro call
      says the revenue is a subscription.
- [x] Every default sender and contact address is on `ngueza.co.ao`;
      nothing in code, `.env.example`, docs, deploy or tests says
      `ngueza.com` except where the history of the change is told
      (unit test `tests/unit/email.test.ts` pins the senders).
- [x] `docs/email-domain.md` covers DNS (SPF, DKIM, DMARC, MX), Resend
      verification, Supabase Auth SMTP and the Vercel variables.
- [x] The CI forbidden patterns job runs the check.
- [x] No migration; no DNS or secret changed.
- [x] Up to date with main after #82, #85, #86 and #88 to #91 (merged, not
      rebased), conflicts resolved as in Rollout, gates green again.
- [x] Gates green: typecheck, lint, unit, integration, db:test.
- [x] Changed screens checked by hand at 390px (below).

## Hand check at 390px

22 December 2026, against a local database built from the migrations with
reference and demo data, no `.env.local` in the worktree, every Supabase,
mail and image key blank, signed-in pages through a mock JWKS and a
session row (the local verification recipe). The dev server, mock, tokens
and database were removed afterwards. Viewport emulated at 390×844; facts
read from page text and measured in the page, with screenshots for layout.

- **Home** (`/`): title and OpenGraph «NGUEZA — encontre e reserve
  serviços em Angola»; hero «Encontre e reserve / serviços em Luanda»,
  «Do salão de festas ao canalizador: preços reais, disponibilidade
  verdadeira, parceiros verificados.»; button «Procurar serviços». Trust
  strip «✓ Verificados · 48h Resposta · Sem comissão nas reservas» fits
  on one row; «Parceiros verificados»; the parceiro call reads in full.
  No horizontal scroll (`scrollWidth` 390). The manifest's name and
  description match.
- **Public pages** (`/procurar`, `/fornecedor/salao-horizonte-talatona`,
  `/ajuda`, `/lista-de-espera`, `/denunciar`, `/entrar`, 404): the only
  «fornecedor» on screen is the footer's legal link «Condições para
  fornecedores» and, on the waitlist, the consent text, both left on
  purpose. `/procurar` is «Procurar serviços em Luanda»; the parceiro
  page's cancellation note says «Conta a partir da hora de início da
  reserva».
- **Client** (`/reservas`, `/reservas/<id>`, `/conta`, `/conta/pedidos`,
  `/pedir-orcamento`): no «fornecedor». The booking's tips card is «Dicas
  para o dia», ending «…(telefone ou WhatsApp) para o dia marcado.»; it
  wraps cleanly at 390px.
- **Parceiro** (`/painel`, `/painel/<id>`, `/fotos`, `/cancelamento`,
  `/pedidos`, `/registar-negocio`): titles «Painel do parceiro»; the
  photo guidance speaks to a space and to a service; the cancellation form
  labels each tier «Dias antes do início»; the monthly chart note says
  «pela data reservada». `/registar-negocio` still names «Condições para
  Fornecedores» (legal title).
- **Admin** (`/admin`, `/admin/fornecedores`, `/admin/fornecedores/<id>`,
  `/admin/categorias`, `/admin/registo`, `/admin/metricas`,
  `/admin/denuncias`, `/admin/utilizadores/<id>`, `/admin/comodidades`):
  titles «Parceiros», «Rever parceiro»; the parceiro review card lays out
  at 390px without overflow. The audit log shows «Condições para
  Fornecedores» as data, and a user's page shows the `/fornecedor/<slug>`
  URL.
- **After review** (same day, same set-up, dev server on a local
  database, 390×844): the home page's meta, OpenGraph and Twitter
  descriptions, the `/procurar` description and the manifest's
  description all read «Do salão de festas ao canalizador: parceiros
  verificados em Luanda.»; no «serviço(s) verificado(s)» on the home
  page; hero and search card unchanged, no horizontal scroll
  (`scrollWidth` 390). Nothing else on screen changed in the review.
- Not checked by hand: emails (covered by `tests/unit/notify.test.ts`
  and the integration suite), the 180KB and LCP budgets (no client JS was
  added; CI measures them).

## Review (adversarial, after the first draft)

- **Fixed.** The site, home and manifest descriptions said «serviços
  verificados»; NGUEZA verifies the parceiro, not the service. Now
  «parceiros verificados», and the copy check fails on the old claim.
- **Fixed.** The copy check skipped any line starting like a comment, so
  copy after `{/* … */}` on the same line went unchecked. It now strips
  only comment spans (unit test).
- **Fixed.** The quoted key `'fornecedor'` (#85's `appealLines`) was a
  false positive; it is allowed, wording around it is not (unit test).
- **Fixed.** `docs/email-domain.md` §6.3 said a reply to `no-reply@`
  bounces, against §1's alias to `suporte@`; it now tells the owner to
  check the reply arrives at `suporte@`. `docs/supabase.md` gave SMTP port
  587 and the owner guide 465; both say 465.
- **Fixed.** Decision 4 claimed no `seed/reference` row says
  «fornecedor»; the default cancellation policy's notes do. Corrected,
  with why they stay (not shown anywhere; live already has the row).
- **Not fixed, waits on other PRs.** Conflicts with #85 and #86 and #85's
  two new admin strings can only be resolved once those merge; the
  Rollout section lists each file and how to resolve it.
- **Not fixed, owner's.** The newsletter consent text still says
  «fornecedores»: it is recorded with every consent, so a new wording is
  a new consent version for the owner to approve (listed above).
