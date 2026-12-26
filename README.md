# NGUEZA

Plataforma de procura, reserva e gestão de serviços — Angola.

The product answers one question:

> *"Salão de festas em Talatona disponível para dia 15 de Dezembro."*

A place, a date, a capacity, a price, and a truthful answer about availability.

---

## Status

The wedge works end to end for an anonymous visitor, live at `/`: search by
zone, date and capacity, open a supplier, see prices and a truthful calendar,
make contact.

| | |
|---|---|
| Launch scope | Venues, Luanda, six categories — now discoverable across every category a listing actually offers (slice 22), not only the one it registered under |
| Stack | Next.js 16 · Supabase (Postgres) · self-hosted MinIO + imgproxy · Vercel |
| Verified | 42 migrations from empty · 411 tests · 59 database assertions |

### Done

| Slice | |
|---|---|
| 00 | Repo, CI gates, design tokens, money library |
| 00.5 | Waitlist with double opt-in and a consent trail — moved to `/lista-de-espera` once slice 24 gave `/` a real marketplace to show instead; supplier recruitment now links prospective clients there by hand, for zones and categories not covered yet |
| 01 | Schema, RLS, the double-booking constraint, seed |
| 06 | Public supplier page — own URL, schema.org, calendar |
| 07 | Search — trees, date availability, keyset pagination |
| 09 | Booking domain layer — state machine, exclusion constraint, audit trail |
| 08 | Booking screens — request, "as minhas reservas", supplier accept/reject, manual blocking |
| 13 | Event tracking, sessions, robots and sitemap |
| 05 | Media pipeline — presigned upload, on-delivery resize (`deploy/media/`) |
| 02 | Auth — three roles, local ES256 verification, transparent refresh |
| 04 | Supplier onboarding — register, price, attach paperwork, submit |
| 12 | Administration — verification queue, suspensions, reports, audit trail |
| 10 | Notifications — the outbox pattern, booking transitions, verification decisions |
| 03 | Categories and locations, administered at runtime — the CLAUDE.md rule, made real |
| 11 | Reviews — verified seal, sub-scores, supplier right of reply |
| 14 | Admin metrics — today/month activity, §32 leakage ratio, supplier health |
| 15 | Legal pages — accepted as final by NGUEZA. Placeholder text at `/termos`, `/privacidade`, `/cancelamento`, linked from the footer; see `spec/slices/15-legal-pages.md` |
| 16 | Payments — manual proof of payment via reference, decided as the permanent v1 model, not an interim one. NGUEZA never receives, holds, or moves money at any point; see `spec/slices/16-payment-proof.md` |
| 19 | Cancellation & refund policy engine — per-supplier tiers, bounded by the database, frozen at cancellation time. First Phase Two slice; see `spec/slices/19-cancellation-refund-engine.md` |
| 20 | Quote requests — a client describes what they need once, every matching verified supplier is notified and may respond with a priced offer; see `spec/slices/20-quote-requests.md` |
| 21 | Weather tips and event-planning advice on a booking's own page — a real forecast within Google Weather API's window, an honest seasonal outlook beyond it; see `spec/slices/21-weather-and-tips.md` |
| 22 | Multi-category discoverability — a provider matches search and quote requests through any category it lists an active service under, not only the one it registered as; see `spec/slices/22-multi-category-providers.md` |
| 23 | The marketplace redesign — image-forward cards, real photo rendering (wired up for the first time), rating badges — on `/procurar` and `/fornecedor/[slug]`; see `spec/slices/23-marketplace-ui.md` |
| 24 | The real homepage at `/`, replacing the pre-launch waitlist once there was enough live, verified supply to show instead of promise |
| 25 | Free-text "Outro" on the waitlist's category/zone fields, entrance and selection animation, and `/admin/lista-de-espera` — the read-only admin view of who asked for what, so recruitment and a future campaign know where to go; see `spec/slices/25-waitlist-admin-and-other.md` |
| 26 | Competitive-review fixes — 53 verified defects: a stored XSS, open redirects and on-domain scam text, fakeable verified reviews, paid dates that could expire, rewritable booking terms, 500s on mistyped links; see `spec/slices/26-review-fixes.md` |
| 27 | Supplier photo manager — upload (shrunk on the phone first), cover, order, captions, removal; a swipeable gallery on the supplier page; upload sizes now enforced by storage, not just the form; see `spec/slices/27-photo-manager.md` |
| 28 | Competing requests released honestly — when one booking takes a date, the others on that space close as "Data indisponível" with a same-day search link, instead of sitting on "Aceite" until they expire; see `spec/slices/28-release-competing-requests.md` |
| 29 | Services edited in place — every field prefilled, "O que inclui" descriptions shown on the supplier page, errors next to the service being edited; see `spec/slices/29-edit-services.md` |
| 30 | The two sides of a booking can reach each other — the client's +244 number on the request, name always and phone/email once accepted for the supplier, WhatsApp with a prefilled reference both ways; job functions closed to visitors; see `spec/slices/30-booking-contacts.md` |
| 31 | Payment terms on the booking — the supplier sets total, sinal and how to pay when asking for payment; both sides see what was declared and what is left; the supplier sees the proof before confirming; "Plausível" no longer reads as "Confirmado"; see `spec/slices/31-payment-terms.md` |
| 32 | The booking page as one hub — "Próximo passo" with the real deadline and the one action to take, venue and reference; cancellation tiers as dated steps on the booking and relative ones on the supplier page before booking; see `spec/slices/32-booking-hub.md` |
| 33 | Rate limits on sign-in, sign-up, password reset and the waitlist — per visitor and per address, in Postgres, hashed keys; the visitor's IP forwarded to Supabase Auth; see `spec/slices/33-rate-limits.md` |
| 34 | Heartbeats for the scheduled jobs — every run logged, `/api/saude` answers 503 when the expiry sweep or the mailer stops or email backs up, the same status on the admin dashboard; see `spec/slices/34-job-heartbeats.md` |
| 35 | Help centre and support inbox — `/ajuda` (how booking works, paying safely, what «Verificado» means, a form that works signed out), `/admin/apoio`, safety notes and help links in context; see `spec/slices/35-help-and-safety.md` |
| 36 | Actionable notifications — `/conta/notificacoes` with unread counts, every email and inbox item opens the screen where the person acts (the specific booking, not a dashboard or public page); see `spec/slices/36-notification-inbox.md` |
| 37 | Kill switches and runbooks — pause new bookings (enforced by the database) or sign-ups from the admin in seconds, with a public notice and an audit entry; `docs/runbooks.md` for each likely incident; see `spec/slices/37-kill-switches.md` |
| 38 | The support console — `/admin/consola` searches by reference, email, phone or name; each booking's full timeline (states, payments, emails, help requests, notes); append-only internal notes; see `spec/slices/38-support-console.md` |
| 39 | An example catalogue, honestly labelled — 24 fictional suppliers, flagged «Exemplo», never bookable or verified or indexed, sorted after real supply, removable in one script; see `spec/slices/39-example-catalogue.md` |
| 40 | Two-factor sign-in for administrators — authenticator app via Supabase Auth, enforced on every admin page and action with `ADMIN_REQUIRE_MFA=1`; see `spec/slices/40-admin-mfa.md` |
| 41 | Legal hooks — versioned Terms, Privacy and cancellation documents; who accepted which version, when and where, at sign-up and with each booking request; a "Pedido enviado" acknowledgement to the client; see `spec/slices/41-legal-acceptance.md` |
| 42 | Search: budget, sort (price, rating) exact across pages, price units on cards, only categories with supply in the filter; see `spec/slices/42-search-filters.md` |
| 43 | One site shell — a shared header (navigation, notifications, account) and footer on every page; a painel dashboard of tiles with live counts; category illustrations instead of grey placeholders; an expired session explained at sign-in; see `spec/slices/43-site-shell.md` |
| 44 | A month calendar on the supplier page — Monday first, month by month, a free day opens the form with that date and space; multi-day events ("Até ao dia"); errors shown next to the field; a sticky "Solicitar reserva" bar on phones; see `spec/slices/44-calendar-and-booking-form.md` |
| 45 | Amenities per space — admin-managed rows (Gerador, Estacionamento, Coberto…) ticked per space in the painel, shown on the profile, and a search filter that needs them all on the same space; see `spec/slices/45-amenities.md` |
| 46 | The verification document checklist — document kinds as rows, required per supplier type; the supplier sees what is missing, waiting, accepted or rejected and why, can withdraw a mistaken upload, and can only submit once everything required is sent; the database refuses to verify without an accepted document; two-step reject and suspend; see `spec/slices/46-document-checklist.md` |
| 47 | A supplier's cancellation says why (two steps, required reason, never edited afterwards); refunds on the record — the supplier states what they returned, the client confirms or disputes, each side is emailed; NGUEZA moves no money; see `spec/slices/47-supplier-cancellation-refunds.md` |
| 48 | "As minhas reservas" grouped into Precisa de si / Próximas / Anteriores, with date tiles and a next-step line per booking; see `spec/slices/48-reservas-list.md` |
| 49 | A "Saltar para o conteúdo" skip link on every page (review R056) |

### Infrastructure

| | |
|---|---|
| Database, auth | Supabase, deployed and verified. **Connect through the pooler** — `db.<ref>.supabase.co` is IPv6-only. See [`docs/supabase.md`](docs/supabase.md) |
| Media | Self-hosted MinIO + imgproxy via Portainer. See [`deploy/media/`](deploy/media/README.md) |
| Backup, restore | Schema from migrations (proven daily by CI), data from a data-only `pg_dump` (`scripts/backup-dump.sh`, `backup-restore.sh`, `backup-verify.sh`). A CI drill restores a seeded database into an empty server every week and on every migration change (`.github/workflows/restore-drill.yml`). Supabase's own backups and point-in-time recovery are the owner's to turn on — see [`docs/backup-restore.md`](docs/backup-restore.md) |
| Error monitoring | Sentry, server and client. `NEXT_PUBLIC_SENTRY_DSN` unset means it's a no-op everywhere. The client SDK is lazy-loaded (`instrumentation-client.ts`) rather than imported at the top level — it alone gzips to ~140KB, nearly the whole route JS budget, so a static import would blow every route's 180KB limit. Deferred past hydration instead: fetched in parallel, not on the critical path, costs nothing against LCP or the budget. |
| Security headers | `next.config.ts`: CSP, HSTS (2yr, no `preload` — that's a deliberate call for NGUEZA to make, not a default), plus the pre-existing `X-Content-Type-Options`/`Referrer-Policy`/`X-Frame-Options`. `script-src`/`style-src` carry `'unsafe-inline'` — verified live that a plain `'self'` breaks Next.js's own inline hydration scripts outright; which makes every inline script trusted, so the one inline script carrying user text (the supplier page's JSON-LD) is serialised with `jsonForScript()` from `lib/safe.ts`; per-request nonces would remove the need and are still the better end state. `connect-src`/`img-src` build the media host into the policy dynamically from `MEDIA_S3_PUBLIC_ENDPOINT`/`IMGPROXY_PUBLIC_URL`, so it doesn't need editing per environment. |

Media runs on your own host instead of Cloudflare. The §40 contract is
unchanged: the app server never handles image bytes, the browser uploads to
a presigned URL, and resizing happens on delivery. `lib/media.ts` keeps a
`MediaStore` interface, so moving to Cloudflare later is one new class.

Measured: a 1600×1067 PNG of 139 KB is delivered as a 640×427 WebP of
**3 078 bytes** — 45× smaller — and a 668-byte thumbnail.

### Blocked, and on what

| Slice | Blocked on |
|---|---|
| Real signups at volume | **SMTP for Supabase Auth** — a dashboard setting, separate from `lib/email.ts`'s own mailer (which already supports SMTP as of the entry below). The built-in mailer allows a few messages an hour and lands in spam; confirmed live — after 2 real signups in one session this hit "Demasiadas tentativas." Steps are at [`docs/supabase.md`](docs/supabase.md#point-supabase-auths-mailer-at-resend). |

Previously listed here: the Supabase project itself not resolving. Resolved — reachable and fully functional in every session since (live signups, Admin API calls, migrations applied), so removed rather than left as a stale blocker.

Per §45 every one of these is opened in NGUEZA's name, with NGUEZA's email
and card. Engineers receive access; engineers do not own accounts.

---

## Getting started

Requires PostgreSQL 17, Node 20+, and Docker for the media stack.

On macOS:

```bash
brew install postgresql@17 && brew services start postgresql@17
export PATH="/opt/homebrew/opt/postgresql@17/bin:$PATH"
```

Then:

```bash
createdb ngueza
npm run db:reset     # migrations + reference data + demo suppliers
npm run db:test      # every assertion, against a disposable database
```

Media stack (optional locally):

```bash
cd deploy/media && cp dev.env .env && ./wait-ready.sh
npm run test:media
```

`db:reset` applies a local-only `auth` shim so the schema runs on plain
Postgres. Deployed environments get the real `auth` schema from Supabase.

### First administrator on a fresh Supabase project — break glass, once

`profiles_guard_role` (0011) requires an existing admin to promote anyone
to `admin` — correct, and also a chicken-and-egg gap on a project that
has none yet. `scripts/bootstrap-admin.sh` is a **one-time, by-hand**
escape hatch for exactly that moment, not a repeatable command:

```bash
set -a; source .env.local; set +a
./scripts/bootstrap-admin.sh admin@ngueza.co.ao
```

It writes directly to `auth.users` in a single INSERT with a real bcrypt
password hash — not the Supabase Admin REST API, which does an
insert-then-update that `handle_new_auth_user` (0016) can race and
silently provision `client` instead. Verified end to end against a live
project, independently, twice: sign-in through the real `/entrar` form,
`/admin` (and `/admin/metricas`, `/admin/pagamentos`) load.

The script refuses outright unless you confirm explicitly when the
project already has an admin — that situation means someone is reaching
for the wrong tool, not that the tool needs a bigger hammer. See the
comments at the top of the script for the full "why" and see
[`spec/slices/14-admin-metrics.md`](spec/slices/14-admin-metrics.md) for
how the gap was found.

---

## Layout

```
app/                   Next.js routes
deploy/media/          MinIO + imgproxy stack for Portainer
docs/supabase.md       connecting to Supabase, and the IPv6 trap
docs/backup-restore.md schema from migrations, data from a dump — drilled weekly
lib/                   domain layer — money, db, search, booking, newsletter
proxy.ts               issues the pseudonymous session cookie
supabase/migrations/   the schema — source of truth for the whole system
spec/schema.sql        generated, flattened, read-only (npm run schema:dump)
spec/states.md         the booking state machine
spec/slices/           one file per unit of work, with acceptance criteria
seed/                  Luanda taxonomy + demo suppliers
tests/sql/             RLS and constraint assertions
tests/concurrency.sh   50 simultaneous bookings for one slot
CLAUDE.md              conventions and the forbidden list
```

---

## The four decisions that are expensive to reverse

**Availability is a database constraint.** `bookings_no_double_booking` is an
exclusion constraint over `(resource_id, tstzrange)`. Reading "is this free?"
and then inserting is a race; the database refuses the second write instead.
Application code catches SQLSTATE `23P01`.

**Venues and services are different products.** A salão is date-exclusive; a
maquilhadora can serve three clients in a day. `providers.supplier_type` splits
them, and each gets its own enforcement path — the constraint for venues, a
concurrency trigger for services. Modelling them as one calendar was the most
expensive mistake available in this schema.

**Categories and locations are rows, never enums.** Self-referencing trees
managed by an administrator at runtime. This is what lets NGUEZA add cleaning,
plumbing, tutoring or transport without a migration.

**Money is `bigint` in cêntimos.** No floating point ever touches a currency
value. CI fails the build otherwise.

---

## Ownership

Domain, repository, hosting, database and every third-party account are owned
by NGUEZA. Engineers receive access; engineers do not own accounts. The
departure of a developer must not risk the system.
