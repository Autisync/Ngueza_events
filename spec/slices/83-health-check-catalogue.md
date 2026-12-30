# Slice 83 — the health check notices when visitors cannot use the site

**Status:** in review (branch `slice/83-health-check-catalogue`).
**Migration:** none.
**Source:** the outage of 30 December 2026.
**Depends on:** 34 (job heartbeats).
**Effort:** S.

## The problem

On 30 December 2026 `/`, `/procurar` and `/categorias` answered 500 on the live site: the build
needed migrations the live database did not have. `/api/saude` answered 200 throughout,
because it only read `job_health()`, which looks at the scheduled jobs and the email queue.

## Decisions

1. **The pages' own functions, not copies of their SQL.** `lib/health.ts` calls what the public
   pages call, through the same pool and as the visitor's role (`asVisitor`):

   | Check | Runs |
   |---|---|
   | `home` | `homeCatalogue()` |
   | `search` | `search({})` and `amenitiesInUse()`, the filter of `/procurar` |
   | `search_date` | `search({ date })`, for the coming Saturday |
   | `nearest_days` | `takenThatDay({ date })`, which reads `nearest_free_days` (0083) |
   | `category` | `landingPage({ slug })`, for the category of one listed parceiro |
   | `profile` | `getProvider(slug)` of one listed parceiro, then what else its page reads: reviews, calendar, free days, cancellation policy and rate, trust facts, opening hours |

2. **An empty catalogue is healthy.** The queries still run. With nothing listed, the
   category and profile checks ask for a slug and an id nobody has, so the queries are still tried.
   A listing whose category was retired has no page, by design, and is not picked.
3. **One result for 45 seconds**, per server instance, for the jobs and the pages together.
   Concurrent calls share one run. A failure is kept for 15 seconds: still a bound on what a public
   URL can ask of the database, but a monitor that confirms before it alerts gets a new answer. The pages' memo (`lib/memo.ts`, five
   minutes) is not used.
4. **Four seconds per check, side by side.** `withDeadline` (`lib/db.ts`) makes Postgres cancel
   the statement, so no query is left running; a timer answers even when the connection hangs.
   A second after the limit `asRole` closes a connection still in use, and the pool gives up opening
   one after 10 seconds, so a silent server does not take the pages' places in the pool. A read that
   fails fast is tried once more within the same limit: one lost connection is not an outage.
5. **Each check stands alone.** One failing does not hide another. If the jobs cannot be read the
   answer still has `database: sem resposta`, as before, now beside the pages' checks.
6. **The answer keeps its shape**, `{ ok, checks: [{ check, healthy, detail }] }`, 200 or 503. The
   detail names what broke in Portuguese, never the cause. The error goes to the server's log
   and to Sentry (`area: health`).
7. **The admin dashboard shows the same result**, because it says it does. The cron routes do not
   read it: a failing catalogue does not stop a job.

## Accepted trade-offs and what is not here

- A failure can take 45 seconds to show, and a repair 15, plus the monitor's own interval.
- The checks do not run every query of every page. The events the search and the
  profile record, the home page's verified count and signed-in pages are not checked. After a deploy someone still opens the live pages (`docs/runbooks.md`).
- Checking migrations before a deploy is not automated.
- `CLAUDE.md` needed no correction: slice 73 already replaced its sentence about there being no
  browser suite.

## Acceptance

- [x] 200 on the seeded database, and with nothing listed.
- [x] Without `media.dominant_colour` (0076): 503 naming `home`, `search`, `search_date`,
      `nearest_days`, `category` and `profile`; 200 once the migration is applied.
- [x] Without `nearest_free_days` (0083): 503 naming only `nearest_days`; 200 once applied.
- [x] With `provider_trust_facts` (0073) refused to visitors, or `provider_working_hours` (0077)
      missing: 503 naming only `profile`.
- [x] No alarm when the category of what is listed is retired, or when a pooled connection is lost.
- [x] Without 0076 or 0083 the version before this slice answered 200, checked over HTTP beside the new one.
- [x] During the outage the jobs' checks stay healthy and `/api/cron/expire` still runs.
- [x] The answer carries no SQL, error text, name or id; the log carries the real error.
- [x] 20 concurrent calls make one run; the result is asked again after 45 seconds, a
      failure after 15.
- [x] With `media` locked, the answer comes in about 4 seconds and no query is left waiting. With
      the server silent, the pool is empty again within seconds.
- [x] `docs/runbooks.md` says what each check means, the first step and what to open after a deploy.
