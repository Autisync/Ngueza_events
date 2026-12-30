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
   | `search` | `search({})` |
   | `search_date` | `search({ date })`, for the coming Saturday |
   | `nearest_days` | `takenThatDay({ date })`, which reads `nearest_free_days` (0083) |
   | `profile` | `getProvider(slug)` of one listed parceiro |

2. **An empty catalogue is healthy.** The queries still run. With nothing listed, the profile
   check asks for a slug nobody has, so its main query is still tried.
3. **One result for 45 seconds**, per server instance, for the jobs and the pages together.
   Concurrent calls share one run. A failure is kept as long as a success, so a public URL
   cannot load the database during an outage either. The pages' memo (`lib/memo.ts`, five
   minutes) is not used.
4. **Four seconds per check, side by side.** `withDeadline` (`lib/db.ts`) makes Postgres cancel
   the statement, so no query is left running; a timer answers even when the connection hangs.
5. **Each check stands alone.** One failing does not hide another. If the jobs cannot be read the
   answer still has `database: sem resposta`, as before, now beside the pages' checks.
6. **The answer keeps its shape**, `{ ok, checks: [{ check, healthy, detail }] }`, 200 or 503. The
   detail names what broke in Portuguese, never the cause. The error goes to the server's log
   and to Sentry (`area: health`).
7. **The admin dashboard shows the same result**, because it says it does. The cron routes do not
   read it: a failing catalogue does not stop a job.

## Accepted trade-offs and what is not here

- A failure or a repair can take 45 seconds to show, plus the monitor's own interval.
- The checks do not run every query of every page. The category pages' own counts
  (`lib/landing.ts`), the profile's calendar, reviews and opening hours, and signed-in pages are
  not checked. After a deploy someone still opens the live pages (`docs/runbooks.md`).
- Checking migrations before a deploy is not automated.
- `CLAUDE.md` needed no correction: slice 73 already replaced its sentence about there being no
  browser suite.

## Acceptance

- [x] 200 on the seeded database, and with nothing listed.
- [x] Without `media.dominant_colour` (0076): 503 naming `home`, `search`, `search_date`,
      `nearest_days` and `profile`; 200 once the migration is applied.
- [x] Without `nearest_free_days` (0083): 503 naming only `nearest_days`; 200 once applied.
- [x] In both cases the version before this slice answered 200, checked over HTTP beside the new one.
- [x] During the outage the jobs' checks stay healthy and `/api/cron/expire` still runs.
- [x] The answer carries no SQL, error text, name or id; the log carries the real error.
- [x] 20 concurrent calls make one run; the result is asked again after 45 seconds.
- [x] With `media` locked, the answer comes in about 4 seconds and no query is left waiting.
- [x] `docs/runbooks.md` says what each check means, the first step and what to open after a deploy.
