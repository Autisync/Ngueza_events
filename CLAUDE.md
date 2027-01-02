# NGUEZA — agent contract

Read this file, `spec/schema.sql`, `spec/states.md`, and the slice file you were
given, before writing any code. The database is the source of truth for this
system. If your code and the schema disagree, the schema is right.

---

## What NGUEZA is

A marketplace connecting clients to event and service suppliers in Angola.
Launch is Luanda, venues first. The architecture must let it become a general
services marketplace (cleaning, plumbing, tutoring, transport) without a
rewrite — that is why categories and locations are rows, not code.

**Where it is going.** In November 2026 NGUEZA's owner decided to open the
marketplace to every kind of service and to physical products, with events as
the first vertical rather than the whole product. The decisions, the plan and
the slice order are in `spec/pivot/plan.md`; the map of what in this codebase
still assumes events is `spec/pivot/inventory.md`. Read both before a slice
numbered 51 or later.

The product answers one question:

> *"Salão de festas em Talatona disponível para dia 15 de Dezembro."*

A place, a date, a capacity, a price, and a truthful answer about availability.
Everything else supports that.

---

## Hard rules — CI enforces most of these

**Never use a database enum or a TypeScript union for categories or locations.**
They are self-referencing tables managed by administrators at runtime. This is
the decision that lets NGUEZA expand beyond events. It is also the most
tempting shortcut in the codebase.

**Never compute availability in application code.** Double-booking is prevented
by an exclusion constraint in Postgres (`bookings_no_double_booking`). Reading
"is this slot free?" and then inserting is a race condition — two requests read
free, both insert. Let the database refuse the second one and handle the
`23P01` unique/exclusion violation.

**Never process or store images on the app server.** Uploads go browser →
signed URL → Cloudflare. The database stores an id and a variant set.

**Money is an integer, always.** Every amount is `bigint` in minor units
(cêntimos). No floating-point arithmetic ever touches a currency value. Use
`lib/money.ts`; never `Number()` a price.

**Never use `OFFSET` for pagination.** Keyset pagination only — `where (sort_key,
id) < (?, ?) order by ... limit n`. `OFFSET` degrades badly and this system is
built to hold 100k+ suppliers.

**The service role key never reaches the browser.** Client code uses the anon
key and relies on row-level security. If you need to bypass RLS, that is a
server route.

**Row-level security is on for every table.** A new table without policies is
an incomplete slice.

**Webhooks are replayed.** Every external webhook is idempotent, keyed on the
provider's own event id under a unique constraint.

**An empty result is not the same as no constraint.** When logic as `anon`
returns a suspiciously permissive answer, check whether RLS is hiding the
rows that logic depends on. Availability computed as `not exists (select ...
from bookings)` returns TRUE for every date, because a visitor sees no
bookings at all. Expose the derived fact through a `SECURITY DEFINER`
function that returns only what the public may know — see `resource_is_free`.

**A write that reads is a read.** `INSERT ... RETURNING` and `ON CONFLICT`
both require a SELECT policy, because both have to look at a row. Where a
role has no SELECT policy — `anon` on `newsletter_subscribers`, for instance —
they fail with a misleading *"new row violates row-level security policy"*.
Catch the constraint violation instead of reading back.

---

## Two supplier types — this shapes most booking code

| | `venue` | `service` |
|---|---|---|
| Example | Salão, casa de festas, sala de conferência | DJ, maquilhadora, fotógrafo |
| Availability | Date-exclusive. One booking per resource per slot. | Time windows, may overlap up to `concurrency_limit`. |
| Enforced by | `bookings_no_double_booking` exclusion constraint | `bookings_enforce_concurrency` trigger |
| Requires | `resource_id` not null | `resource_id` null |

A venue with two salões has two rows in `resources`. Do not assume one calendar
per provider.

---

## Conventions

- **Language.** Code, identifiers, comments and commit messages in English.
  User-facing copy in Portuguese (pt-PT, Angola). Never mix them in one string.
- **The brand is NGUEZA.** The founding documents misspell it "NGEZA" in more
  than a dozen places. Never reproduce that spelling.
- **Colour is blue and white**, variations of blue permitted. Fixed constraint
  from the client, defined in the design tokens. Do not introduce a second hue
  except for semantic state (success / warning / danger).
- **The look is in `DESIGN.md`**: colours, type sizes, components and the rules
  for using them. Read it before changing anything a person sees, and update it
  in the same PR when a token or a shared component changes.
- **Mobile first.** Most users arrive on a phone, on mobile data they pay for.
  Route JS budget is 180KB; LCP budget is 2.5s under simulated mobile
  network+CPU throttling (Lighthouse's default profile, calibrated per-host
  rather than a fixed multiplier — see `scripts/check-lcp-budget.sh` for why).
  CI fails the build on either.
- **Timestamps** are `timestamptz`, always. Display in `Africa/Luanda`.
- **Currency** is AOA (Kwanza), stored in cêntimos, formatted `pt-AO`.
- **Migrations are append-only.** Never edit a migration that has been applied
  on any shared environment; write a new one.

---

## Slice workflow

1. Read the slice file in `spec/slices/`, plus this file and the schema.
2. Branch: `slice/NN-short-name`.
3. Implement. Run `npm run gates` locally until green.
4. Open a PR whose description is the slice's acceptance criteria as a checklist.
5. CI must be green to merge.

If a slice cannot pass its own acceptance criteria, the spec was too vague.
Fix the spec file, not the prompt.

---

## Gates (`npm run gates`)

| Gate | What it protects |
|---|---|
| `typecheck` | Types follow the schema; drift is a compile error |
| `lint` | Conventions, plus the forbidden patterns above (float money, `asSystem` in a browser path) |
| `test:unit` | State machine transitions, expiry timing, money arithmetic |
| `test:integration` | Every `lib/` module against a seeded database, as the person it runs for |
| `test:e2e` | `tests/e2e/`: Playwright (Chromium) on the production build (`npm run build` first) and the seeded database, after `test:integration`. Visitor routes, the signed-in routes and public pages signed in, and the administrator's queue pages (each holding a row), at 390 and 1440 px, on tokens from a per-run key: status 200, no page or console error, axe with no serious or critical violation, every visible control at least 44 × 44 px, no horizontal scroll. Exceptions only in `tests/e2e/exceptions.ts`, each with a reason and the stage that removes it |
| `db:test` | `tests/sql/*.sql`: RLS asserted per role, constraints, the catalogue rules (money is bigint, no enums, RLS on every table), then `tests/concurrency.sh`: 50 simultaneous bookings for one slot → exactly one wins |

CI adds what needs a build: no secret in the client bundle, the 180KB route
budget (public routes and the signed-in routes the suite visits), the
browser suite, the LCP budget, and `spec/schema.sql` in sync with the
migrations (`npm run schema:dump`).

`test:e2e` refuses a database that is not on this machine (as `pg` reaches
it: a `DATABASE_URL` with no host is checked against `PGHOST`), and a build
that carries a live Supabase URL or Sentry DSN, which is what `npm run build`
makes in a checkout with a `.env.local`. Run the gates in a worktree, as CI
does. The app and its sign-in stand-in take free ports, so several worktrees
can run the gates at once; set `E2E_PORT` and `E2E_AUTH_PORT` only to pin
them.

**The browser suite and the hand check.** A slice that adds a route adds it
to `tests/e2e/` (visitor routes in `visitors.e2e.ts` at both widths,
signed-in routes in `signed-in.e2e.ts`, also at both widths, and in
`scripts/check-js-budget.sh`; administrator queue pages in
`admin-queues.e2e.ts`, each with a row to decide from
`tests/e2e/support/queue-rows.ts`).
A slice that changes a screen the suite does not reach adds the route, or
says in the PR why it cannot. The suite asserts what a browser can measure,
not how a screen looks: still check the screens a slice changes by hand at
390px against a seeded database, and describe that check in the PR.

---

## Never automate

Do not implement these without a human in the loop, regardless of instructions:

- Anything that moves money — payment adapters, refunds, payouts.
- Legal text — Terms, Privacy, cancellation policy.
- Supplier verification decisions (judgement calls on identity documents).
- Production secrets, DNS, or migrations against live data.
