# Slice 73 — browser smoke and accessibility suite (V0 + S0)

**Status:** in review (branch `slice/73-browser-smoke`).
**Migration:** none.
**Source:** `readiness.md` row E9; `ux-visitors.md` V0; the smoke part of `ux-signed-in.md` S0.
**Owner decision (24 Dec 2026):** the S0 smoke suite leaves slice 43c (PR #88) and is built
here, together with V0 (the browser runner, the CI job and seeded sign-in) and the axe
accessibility checks. 43c does not wait for it.
**Effort:** M.

**Changes for people:** small ones. This slice adds a safety net, not a screen, but its first run
found more than 25 kinds of control under 44 px and four serious accessibility faults on today's pages; the
small ones are fixed here and listed under «What the first run found». One is left as an
exception for V4.

## The problem

- **No end-to-end suite exists.** Every screen is checked by hand at 390 px against a seeded
  database, and CLAUDE.md says so. Every UX slice ahead (P2, P3, V4, then V2, V5 and S1)
  changes screens that nothing but a person looks at.
- **Accessibility is not tested at all.** Nothing measures contrast, labels, landmarks or
  target size. The UX audits counted 11 kinds of control under 44 px on the routes they
  looked at.
- **Signed-in routes are outside the JS budget.** `scripts/check-js-budget.sh` measures `/`,
  `/procurar` and one parceiro page. Signed-in routes sit at 176.7–179.2 KB gzipped, a few KB
  under 180 KB, and nothing stops them from crossing it.
- **43c checked its own fixes by hand.** «Entrar» at 390 px, the parceiro's deadline and
  Aceitar/Rejeitar inside the first 844 px, and «no green-filled primary button» are facts a
  browser can assert on every PR. Today they are asserted once, by a person.

## Decisions

1. **Runner.** `@playwright/test` and `@axe-core/playwright` as devDependencies only, Chromium
   only. Tests live in `tests/e2e/`, run with `npm run test:e2e`, and have their own Vitest-free
   config (`playwright.config.ts`). No client code changes to make tests pass beyond real
   fixes: no `data-testid` on pages unless a role or label cannot name the element. 0 KB client.
2. **What it runs against.** The production build (`next build`, then `next start`) on the
   seeded local database (`WITH_REFERENCE=1 WITH_DEMO=1`), the same one the integration tests
   and the budget scripts use. Never `next dev`: its markup and JS differ from production.
3. **Where it runs in CI.** In the existing `database` job, after «Production build» and the
   JS budget step, so it reuses the build and the database instead of building twice. If it
   adds more than 5 minutes, it moves to its own job that downloads the build artifact; the
   PR reports the measured time either way.
4. **Viewports.** 390 × 844 for every route. Visitor routes also at 1440 × 900 (V0). The
   header check also runs at 360 and 320 px (43c's one-line rule).
5. **Routes.**
   - **Visitors (V0):** `/`; `/procurar` with results; `/procurar` dated and empty because the
     space is taken (Salões · Talatona on 15 Dec 2037, the seeded confirmed booking); `/procurar`
     with no match at all; the seeded Salão Horizonte profile; `/entrar?next=/registar-negocio`;
     `/ajuda`.
   - **Signed in (S0):** `/conta`, `/conta/projectos/[id]`, `/reservas/[id]` (client João);
     `/painel`, `/painel/[id]`, `/painel/[id]/reservas/[bookingId]` on a pending request
     (owner of Salão Horizonte); `/admin` (administrator).
6. **Checks on every route and viewport.**
   - The page answers 200, and no uncaught page error or console error is logged.
   - axe, tags `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`, `wcag22aa` (2.1 level A added: it
     holds 2.5.3, label in name): no `serious` or `critical` violation.
   - Every visible interactive element (links, buttons, inputs, selects, textareas, summaries,
     and anything with a button, link, tab, checkbox or radio role) is at least 44 × 44 px.
     Links inside running text are exempt, as WCAG 2.5.8 allows; the check finds them by their
     containing block of text (an inline link in a paragraph, list item, definition, table cell
     or quote that has words of its own), not by a list of selectors. A footer list item that
     holds only its link is not running text and is measured. A radio, checkbox or field is
     measured together with its `<label>`, because tapping the label works the control. What
     is not painted is not a target: hidden, zero-size, inside a closed `<details>`, `inert` or
     `aria-hidden`, or a skip link parked off-screen until focused.
   - Checks run once the page is complete: after the load event the suite waits until React has
     revealed every streamed Suspense boundary, because the dashboards swap a loading skeleton
     for their content after load, and checking the skeleton checks nothing.
   - The one console error ignored is Vercel's own scripts (`/_vercel/insights/…`,
     `/_vercel/speed-insights/…`), which only Vercel's edge serves; `next start` answers 404.
     Matched by path, so any other failed script or resource still fails.
   - No horizontal scroll: `document.documentElement.scrollWidth` ≤ the viewport width.
7. **Checks that carry 43c's hand check.**
   - Signed out at 390 px, «Entrar» is reachable in at most one tap, and the header stays on one
     line at 390, 360 and 320 px (no element of the bar is taller than 44 px).
   - On the pending request, the response deadline and both «Aceitar» and «Rejeitar» are inside
     the first 844 px at 390 px, above «Pagamento». A request made through the booking form
     carries no price until the parceiro asks for payment, so its page has no «Pagamento» card;
     the order is asserted whenever the card is there.
   - Before acceptance, no parceiro page shows «Total acordado».
   - On signed-in routes, no primary button's computed background is the green state colour
     (`--bom`).
8. **Seeded sign-in, never a real key.** The suite generates an ES256 key pair per run, in
   memory, and serves its public half as a JWKS on `127.0.0.1` at
   `/auth/v1/.well-known/jwks.json`. The server under test starts with
   `NEXT_PUBLIC_SUPABASE_URL` pointing at that address, so `lib/auth.ts` verifies the suite's
   tokens. Each test mints a short-lived token for a seeded profile (owner Horizonte, client
   João, administrator) and sets it as the `ngz_at` cookie. This is the local verification
   recipe, made a script. The token's `session_id` must name a live row in `auth.sessions`
   (slice 40b), so the suite opens one per persona, as Supabase Auth does on sign-in, and
   deletes them when the run ends. The service role key, live Supabase, Google and SMTP are
   never set: the server starts with an environment built from nothing (process basics, then
   every variable the app's source or `.env.example` names set to empty, so Next's `.env`
   loader cannot fill one in from a `.env.local`, then the suite's own values), and refuses an
   override that names a secret family. A guard refuses to start unless `DATABASE_URL` points
   at this machine and the auth URL at `127.0.0.1`. Next inlines `NEXT_PUBLIC_*` into server
   code at build time, so a build made in a checkout with a `.env.local` would verify tokens
   against live Supabase whatever the run sets: the suite refuses a build that carries a live
   Supabase URL or Sentry DSN, and before any test proves the server accepts its token. The
   administrator's token carries the second-factor claim the MFA gate reads, so `/admin` is
   tested with `ADMIN_REQUIRE_MFA=1`, as on live.
9. **Data the routes need comes from the demo seed or from the app.** The demo seed holds no
   pending request (its one booking is Ana's, confirmed) and no projecto. A setup project
   (`tests/e2e/setup.e2e.ts`) signs in as João and asks Salão Horizonte for a day through the
   profile's booking form, as a person would; that request is both João's `/reservas/[id]` and
   the owner's pending request. The day is drawn at random from 2041–2049, so repeated runs on
   one database do not queue on one day and stay clear of the 2037 days the integration tests
   read; a taken day comes back as «data_indisponivel» and the next day is tried. If João has
   no projecto, the setup makes one through «Novo projecto». No seed file gains rows that exist
   only for this suite. The suite runs after the integration tests and only adds rows
   (bookings cannot be deleted), so it never changes what those tests see.
10. **Signed-in routes join the JS budget.** `scripts/check-js-budget.sh` adds the seven
    signed-in routes above at the same 180 KB limit. It reads the build's per-route chunk list
    (`scripts/route-chunks.mjs`: the runtime and polyfill in `build-manifest.json`, plus the
    route's `entryJSFiles` in its client reference manifest), so it needs no sign-in. Before
    trusting it, every run checks that it gives exactly the chunks the rendered HTML of
    `/procurar` and the parceiro page carries; if Next changes its manifests, the budget fails
    instead of measuring the wrong thing.
11. **Exceptions are written down, never silent.** An axe rule or a 44 px exception that cannot
    be fixed in this slice goes in `tests/e2e/exceptions.ts` with the route, the selector, the
    reason and what removes it: the UX-plan stage that redraws the element (V2–V7, S1, P2–P4,
    C2–C5, A1–A3) or an issue number; a unit test refuses an entry without one. An allowed
    finding is printed as an annotation on the test, so it stays visible. The PR lists each one
    for review. A violation the first run finds is fixed here when the fix is small (a label, a
    contrast token, a padding); anything larger gets an exception.
12. **Failures are readable.** Every check reports all its findings at once (one line per
    element, with its size, the axe rule and its fix, or the elements that stick out of the
    page), not the first. On failure CI uploads the Playwright traces, screenshots, HTML report
    and the server's log as an artifact. One retry in CI; `scripts/e2e-summary.mjs` writes
    passed, failed and flaky (passed only on retry) to the job summary, and a flaky test is
    fixed or given an issue before the next slice relies on it.
13. **CLAUDE.md is updated.** `test:e2e` joins the Gates table (CI) and `npm run gates` locally,
    as `npm run build && npm run test:e2e` after the integration tests and before `db:test`
    (which rebuilds its own database).
    The sentence «There is no end-to-end browser suite yet…» is replaced by when a slice must
    add a route to the suite (every new route, or a changed screen the suite does not reach),
    and by the rule that a hand check at 390 px is still described in the PR for what the suite
    does not assert (how it looks).
14. **The checks are tested too.** `tests/e2e/checks.e2e.ts` sets small pages in the browser
    that must fail each check (a 40 px button, an input without a label, 1.97:1 text, a page
    484 px wide, an exception applied to the wrong route) and pages that must pass (a link in a
    sentence, a checkbox inside a 44 px label, a closed `<details>`, a parked skip link). A
    change that blinds a check fails on every run, not only on the day a page breaks.

## Accepted trade-offs and what is not here

- **No visual diff.** Screenshots are kept on failure only. Pixel baselines belong to the
  redesign (V2 tokens), where they are worth their noise.
- **Chromium only.** Most users arrive on Android Chrome. WebKit and Firefox add CI time for
  little at this stage.
- **No real-device performance.** That is readiness E12, measured on a phone over an Angolan
  4G network, not in CI.
- **The Google sign-in round trip** (`ux-visitors.md` V1, `[A-2]`) needs a mock OAuth provider.
  It is left for a later addition to this suite; the email path and the `next` carried through
  sign-in are covered here.
- **axe finds what it can.** It catches about a third of WCAG failures. Keyboard order, focus
  visibility and screen-reader wording still need a person; this slice does not claim WCAG
  conformance.
- **Signed-in routes are checked at 390 px only**, as decision 4 says. At 1440 px the dashboard
  sidebar links are about 38 px tall and the top bar's search and account links name
  themselves differently from what they show; S1 redraws that shell and should add 1440 px.
- **The suite cannot run on a build made with a `.env.local`.** That is the point of the
  refusal, but it means `npm run gates` does not pass in a checkout that has one (the owner's
  main checkout). Gates run in a worktree, as CI does; CLAUDE.md says so.
- **Rows accumulate on a local database.** Each run adds one pending request and, the first
  time, a projecto; run `db-reset.sh` before integration tests that count João's or the
  owner's requests. CI builds its database fresh each time.
- **Exceptions point at stages, not issues.** No issue was opened from this slice; the one
  exception names V4. The owner may prefer an issue per exception.

## Rollout

- No migration, no live data, no secret. The key pair exists only for the length of a run, and
  the auth sessions it opens on the local database are deleted when the run ends.
- CI time: locally the whole suite (33 tests, 4 workers) takes 23 s after a 40 s build it
  shares with the budget step; in CI it adds the Chromium install (cached by
  `package-lock.json`) and runs with 2 workers. The PR reports the measured CI time.
- Merges like any CI change. The first green run on main is the baseline; from then on CI fails
  any PR that breaks a check.
- When merged, readiness E9 and 43c's moved S0 item are closed.

## What the owner/lawyer must add

Nothing.

## Acceptance

- [x] `npm run test:e2e` runs Playwright (Chromium) against `next start` on the seeded local
      database, with devDependencies only and no change to any route's client JS (no client
      component touched; routes measure 177 KB public, 177–179 KB signed-in, all under 180).
- [ ] CI runs it in the `database` job (or its own job if it adds more than 5 minutes) and
      fails the build on any failed check; the PR states the time it adds. (Wired in the
      `database` job after the JS budget; the time is measured on the PR's first run.)
- [x] Visitor routes (decision 5) pass at 390 × 844 and 1440 × 900; signed-in routes pass at
      390 × 844.
- [x] On every tested route: status 200, no page or console error, no axe `serious` or
      `critical` violation, no visible interactive element under 44 × 44 px outside running
      text, no horizontal scroll.
- [x] «Entrar» reachable in one tap at 390 px signed out; the header on one line at 390, 360 and
      320 px (`tests/e2e/header.e2e.ts`).
- [x] On a pending request at 390 px: the deadline, «Aceitar» and «Rejeitar» inside the first
      844 px, above «Pagamento» when the card shows; no «Total acordado» on any parceiro page
      before acceptance.
- [x] No green-filled primary button on signed-in routes (any button, link or summary whose
      computed background is `--bom`).
- [x] Sign-in uses a per-run key pair and a local JWKS; no service role key, live URL or
      production key is read; the guard refuses a non-local database or auth URL (tested by
      starting the suite with a non-local `DATABASE_URL` and seeing it refuse; unit tests in
      `tests/unit/e2e-guard.test.ts`).
- [x] The administrator route is tested with `ADMIN_REQUIRE_MFA=1`.
- [x] `scripts/check-js-budget.sh` gates the seven signed-in routes at 180 KB.
- [x] `tests/e2e/exceptions.ts` lists every exception with route, reason and the stage (or
      issue) that removes it, and the PR lists them: one, below.
- [ ] A deliberately broken check (a 40 px button, a removed label) fails CI with a trace
      artifact; the break is reverted before merge. (Done locally, below, and kept permanently
      as `tests/e2e/checks.e2e.ts`; the CI half needs the PR's CI run.)
- [x] CLAUDE.md's Gates table and slice workflow describe the suite (decision 13).
- [x] `npm run gates` green on fresh local databases.

## What the first run found

On today's pages, before any fix. Fixed here unless marked.

**Visitor routes**

- Footer links 17 px tall, «Ajuda» 38 px wide: 44 px rows and a 44 px minimum width (the row
  height `ux-visitors.md` §4.1 asks for; the band and groups stay V5's).
- Desktop header links («Pedir orçamento», «Registar negócio») 39.5 px: 44 px.
- Home «Ver todos» 22 px; `/procurar` «Mais filtros» 33 px (V3 names it); `/entrar`
  «Esqueceu-se da palavra-passe?» 22.5 px; `/ajuda` section chips 38 px: 44 px each.
- Parceiro profile: «← Todos os fornecedores» 15 px, month arrows 36 × 36 (V4 names them),
  «Denunciar este fornecedor» 28.5 px, «Se tiver de cancelar» 23.5 px at 1440: 44 px each.
- Parceiro profile, axe serious `color-contrast`: past calendar days at 1.97:1 (`--tinta-3` at
  45 % opacity). The opacity is gone; past days read in `--tinta-3`, 6:1, still without a fill.
- **Exception:** the «Parceiro verificado ⓘ» pill, a 33 px link to its explanation. Grown alone
  to 44 px it reads as a button beside the other seals; V4 redraws the trust block.

**Signed-in routes**

- Dashboard shell: brand 38 px, search, bell and account 42 × 42, phone strip pills 40 px:
  44 px each (the strip itself is S1's to replace).
- Shared parts: row links 24 px, «Ver todos/todas» 22 px, buttons 35.5 px, the projecto tick
  circles 30 × 30, «Actualizar»/«Editar» summaries 21.5 px, «Procurar parceiros →» 21 px, the
  remove/undo link buttons 21.5 px: 44 px each.
- Painel: «Nesta página» chips 36 px, amenity, service-area and address chips 38.5 px,
  «Ficheiros enviados» and «Editar» 22 px: 44 px each. Projecto questions: «Sim»/«Não»
  labels 25.6 px: 44 px.
- `/reservas/[id]`: the parceiro's name link in the details 17 px: a 44 px target that keeps
  the row's height. Axe serious `color-contrast` on links (`--azul-500` on the dashboard ground,
  4.23:1): links are `--azul-600`, the colour the plan gives them (§3.1), everywhere.
- `/admin`, axe serious `aria-prohibited-attr`: `aria-label` on the menu's `<label>`. The name
  moved to the checkbox it works.
- `/admin` scrolled sideways at 390 px (484 px): the chart's screen-reader table was hidden
  with a class that cannot clip a table box, so its cells spilled out. The class is on a
  wrapper now.
- Axe serious `label-content-name-mismatch`, only on a database with ten or more unread
  notifications (CI's, after the integration tests): the bell showed «9+» and was named «12 por
  ler». The name now says what the badge shows, in the dashboard and the public header.

## Hand check at 390px

Production build (`next start`, as the suite runs it) on fresh seeded local databases
(`ngz_v0_e2e`, then `ngz_v0_it` after the integration tests), signed in with the suite's own
tokens, 24–25 Dec 2026. Full-page screenshots at 390 × 844 and 1440 × 900 of home, `/procurar`
(with results and the taken day), the Salão Horizonte profile, `/entrar?next=/registar-negocio`,
`/ajuda`, `/conta`, João's projecto, his booking, `/painel/[id]`, the pending request and
`/admin`:

- No horizontal scroll on any of them at either width (`scrollWidth` 390 and 1440).
- Footer: links in 44 px rows on one column at 390, three columns at 1440; the band reads as
  before, longer by about 260 px at 390.
- Profile at 390: month arrows 44 px circles, past days plain grey, free days green, the policy
  box keeps its disclosure triangle, «Denunciar este fornecedor» with room around it. At 1440
  the header links sit centred in 44 px.
- `/entrar`: «Esqueceu-se da palavra-passe?» on its own 44 px line under «Criar conta».
- `/ajuda`: the six section chips wrap onto three rows at 390.
- `/conta` (after the streamed skeleton): the alert rows taller, each title a 44 px line;
  the projecto's tick circles 44 px; «Sim»/«Não» stacked as before, now 44 px each.
- Pending request at 390: «Por responder», the deadline, the details and «Aceitar»/«Rejeitar»
  all inside 844 px. `/admin` at 390: the menu button, the queues and the chart, no sideways
  scroll.
- A deliberate break on `/entrar` (the email field without its label, «Entrar» forced to 40 px)
  failed with «axe critical label» and «button «Entrar» is 350×40», a screenshot and a trace;
  reverted.
- Started with `DATABASE_URL=postgresql://postgres@db.example.com:5432/postgres` the suite
  refused before anything ran: «DATABASE_URL points at db.example.com; the browser suite runs
  only against a local database». A build file carrying a `supabase.co` URL was refused the
  same way.
- LCP budget run locally after the fixes: `/` 1966 ms, `/procurar` 1812 ms, the parceiro page
  1967 ms (medians of 3).
