# Slice 73 — browser smoke and accessibility suite (V0 + S0)

**Status:** not started.
**Migration:** none.
**Source:** `readiness.md` row E9; `ux-visitors.md` V0; the smoke part of `ux-signed-in.md` S0.
**Owner decision (24 Dec 2026):** the S0 smoke suite leaves slice 43c (PR #88) and is built
here, together with V0 (the browser runner, the CI job and seeded sign-in) and the axe
accessibility checks. 43c does not wait for it.
**Effort:** M.

**Changes for people:** none they can see. This slice adds a safety net, not a screen. Where
the first run finds a serious accessibility fault or a control under 44 px, fixing it is a
small visible change and is listed in the PR.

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
   - axe, tags `wcag2a`, `wcag2aa`, `wcag21aa`, `wcag22aa`: no `serious` or `critical`
     violation.
   - Every visible interactive element (links, buttons, inputs, selects, summaries) is at least
     44 × 44 px. Links inside running text are exempt, as WCAG 2.5.8 allows; the check finds
     them by their containing paragraph, not by a list of selectors.
   - No horizontal scroll: `document.documentElement.scrollWidth` ≤ the viewport width.
7. **Checks that carry 43c's hand check.**
   - Signed out at 390 px, «Entrar» is reachable in at most one tap, and the header stays on one
     line at 390, 360 and 320 px (no element of the bar is taller than 44 px).
   - On the pending request, the response deadline and both «Aceitar» and «Rejeitar» are inside
     the first 844 px at 390 px, above «Pagamento».
   - Before acceptance, no parceiro page shows «Total acordado».
   - On signed-in routes, no primary button's computed background is the green state colour
     (`--bom`).
8. **Seeded sign-in, never a real key.** The suite generates an ES256 key pair per run, in
   memory, and serves its public half as a JWKS on `127.0.0.1` at
   `/auth/v1/.well-known/jwks.json`. The server under test starts with
   `NEXT_PUBLIC_SUPABASE_URL` pointing at that address, so `lib/auth.ts` verifies the suite's
   tokens. Each test mints a short-lived token for a seeded profile (owner Horizonte, client
   João, administrator) and sets it as the `ngz_at` cookie. This is the local verification
   recipe, made a script. The service role key, live Supabase, Google and SMTP are never set;
   a guard refuses to start unless `DATABASE_URL` points at `localhost` and the auth URL at
   `127.0.0.1`. The administrator's token carries the second-factor claim the MFA gate reads,
   so `/admin` is tested with `ADMIN_REQUIRE_MFA=1`, as on live.
9. **Data the routes need comes from the demo seed or from the app.** The pending request and
   the client's booking already exist in the demo seed. If no projecto exists for João, a setup
   step creates one through «Novo projecto» as a person would. No seed file gains rows that
   exist only for this suite. The suite runs after the integration tests and only adds rows
   (bookings cannot be deleted), so it never changes what those tests see.
10. **Signed-in routes join the JS budget.** `scripts/check-js-budget.sh` adds the seven
    signed-in routes above at the same 180 KB limit. It reads the build's per-route chunk list,
    so it needs no sign-in.
11. **Exceptions are written down, never silent.** An axe rule or a 44 px exception that cannot
    be fixed in this slice goes in `tests/e2e/exceptions.ts` with the route, the reason and an
    issue number, and the PR lists each one for review. The file starts empty. A violation the
    first run finds is fixed here when the fix is small (a label, a contrast token, a padding);
    anything larger gets an exception and an issue.
12. **Failures are readable.** On failure CI uploads the Playwright trace and a screenshot as
    an artifact. One retry in CI; a test that passes only on retry is reported as flaky in the
    job summary, and fixed or given an issue before the next slice relies on it.
13. **CLAUDE.md is updated.** `test:e2e` joins the Gates table (CI) and `npm run gates` locally.
    The sentence «There is no end-to-end browser suite yet…» is replaced by when a slice must
    add a route to the suite (every new route, or a changed screen the suite does not reach),
    and by the rule that a hand check at 390 px is still described in the PR for what the suite
    does not assert (how it looks).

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

## Rollout

- No migration, no live data, no secret. The key pair exists only for the length of a run.
- Merges like any CI change. The first green run on main is the baseline; from then on CI fails
  any PR that breaks a check.
- When merged, readiness E9 and 43c's moved S0 item are closed.

## What the owner/lawyer must add

Nothing.

## Acceptance

- [ ] `npm run test:e2e` runs Playwright (Chromium) against `next start` on the seeded local
      database, with devDependencies only and no change to any route's client JS.
- [ ] CI runs it in the `database` job (or its own job if it adds more than 5 minutes) and
      fails the build on any failed check; the PR states the time it adds.
- [ ] Visitor routes (decision 5) pass at 390 × 844 and 1440 × 900; signed-in routes pass at
      390 × 844.
- [ ] On every tested route: status 200, no page or console error, no axe `serious` or
      `critical` violation, no visible interactive element under 44 × 44 px outside running
      text, no horizontal scroll.
- [ ] «Entrar» reachable in one tap at 390 px signed out; the header on one line at 390, 360 and
      320 px.
- [ ] On a pending request at 390 px: the deadline, «Aceitar» and «Rejeitar» inside the first
      844 px, above «Pagamento»; no «Total acordado» on any parceiro page before acceptance.
- [ ] No green-filled primary button on signed-in routes.
- [ ] Sign-in uses a per-run key pair and a local JWKS; no service role key, live URL or
      production key is read; the guard refuses a non-local database or auth URL (tested by
      starting the suite with a non-local `DATABASE_URL` and seeing it refuse).
- [ ] The administrator route is tested with `ADMIN_REQUIRE_MFA=1`.
- [ ] `scripts/check-js-budget.sh` gates the seven signed-in routes at 180 KB.
- [ ] `tests/e2e/exceptions.ts` lists every exception with route, reason and issue number, and
      the PR lists them (or says there are none).
- [ ] A deliberately broken check (a 40 px button, a removed label) fails CI with a trace
      artifact; the break is reverted before merge.
- [ ] CLAUDE.md's Gates table and slice workflow describe the suite (decision 13).
- [ ] `npm run gates` green on fresh local databases.
