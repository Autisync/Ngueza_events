// Server-only. Reads through the database pool, as a visitor and, for the
// job log, through the service role.
import 'server-only'

import * as Sentry from '@sentry/nextjs'
import { amenitiesInUse } from '@/lib/amenities'
import { publicOpeningHours } from '@/lib/appointments'
import { publicPolicy } from '@/lib/cancellation-policy'
import { cancellationRate } from '@/lib/cancellations'
import { comingSaturday } from '@/lib/date-state'
import { asVisitor, withDeadline } from '@/lib/db'
import { homeCatalogue } from '@/lib/home'
import { jobHealth, type HealthCheck } from '@/lib/jobs'
import { landingPage } from '@/lib/landing'
import { availability, getProvider, nextFreeDays, trustFacts } from '@/lib/provider'
import { providerReviews } from '@/lib/reviews'
import { todayInLuanda } from '@/lib/safe'
import { search, takenThatDay } from '@/lib/search'

/**
 * Is the site up for a visitor (slice 83)?
 *
 * On 30 December 2026 the home page, /procurar and /categorias answered
 * 500 because the live database lacked migrations the build needed, while
 * /api/saude said all was well: it only looked at the scheduled jobs. So
 * these checks call the functions the public pages call, through the same
 * pool and as the same role (asVisitor). None repeats a page's SQL: a copy
 * would keep working after the page's own query broke.
 *
 * An empty catalogue is healthy: every query still ran.
 */
export type SiteCheck = Pick<HealthCheck, 'check' | 'healthy' | 'detail'>

/** How long one result answers everyone. The URL is public, so however
 *  often it is asked, an instance reads the database once per this. */
export const HEALTH_TTL_MS = 45_000

/** A failure is kept for less: a monitor asks again to confirm before it
 *  wakes anyone, and must get a new answer, not the first one repeated. */
export const FAILURE_TTL_MS = 15_000

/** How long one check may take. They run side by side, so this is also
 *  about how long the endpoint takes at worst. */
export const CHECK_LIMIT_MS = 4_000

class TooSlow extends Error {}

/** Once more if it fails, because one failed read is not an outage: a
 *  pooled connection the server had closed, a listing taken down between
 *  two queries. Something missing fails twice. Too slow is not retried,
 *  nor anything once the limit has passed. */
async function twice<T>(read: () => Promise<T>): Promise<T> {
  const until = Date.now() + CHECK_LIMIT_MS
  try {
    return await read()
  } catch (error) {
    if (tooSlow(error) || Date.now() >= until) throw error
    return read()
  }
}

/** The database cancels the statement (withDeadline); the timer answers
 *  even when the connection itself hangs. Both attempts share the limit. */
async function bounded<T>(read: () => Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TooSlow(`no answer in ${CHECK_LIMIT_MS} ms`)), CHECK_LIMIT_MS)
  })
  try {
    return await Promise.race([withDeadline(CHECK_LIMIT_MS, () => twice(read)), late])
  } finally {
    clearTimeout(timer)
  }
}

const QUERY_CANCELED = '57014'
const tooSlow = (error: unknown) =>
  error instanceof TooSlow || (error as { code?: string } | null)?.code === QUERY_CANCELED

/** The real error stays on the server; the public detail never carries it. */
function report(check: string, error: unknown): void {
  console.error(`health check ${check} failed`, error)
  Sentry.captureException(error, { tags: { area: 'health', check } })
}

/** An id and a slug nobody has. With nothing listed the checks ask for
 *  these, so the pages' queries still run. */
const NOBODY = { id: '00000000-0000-0000-0000-000000000000', slug: '', category: '' }

/** One parceiro whose page and category page a visitor can open. RLS
 *  leaves only public listings and active categories: a listing whose
 *  category was retired has no page (a 404, as intended), so it is not
 *  picked. */
async function someListing(): Promise<{ slug: string; category: string }> {
  return asVisitor(async (c) =>
    (await c.query<{ slug: string; category: string }>(
      `select p.slug, cat.slug as category
         from providers p join categories cat on cat.id = p.category_id limit 1`)).rows[0] ?? NOBODY)
}

/** What a parceiro's page reads (app/fornecedor/[slug]/page.tsx), one
 *  after another so the check holds one connection. No profile is a 404,
 *  not a failure: the listing can be taken down between the two queries. */
async function oneProfile(day: string): Promise<void> {
  const profile = await getProvider((await someListing()).slug)
  const id = profile?.id ?? NOBODY.id
  await providerReviews(id)
  await availability(id, day, 31)
  await nextFreeDays([profile?.resources[0]?.id ?? NOBODY.id], day)
  await publicPolicy(id)
  await cancellationRate(id)
  await trustFacts(id)
  await publicOpeningHours(id)
}

/** `subject` opens the detail: «… não funciona», «… demora demasiado a responder». */
const VISITOR_CHECKS: { check: string; subject: string; read: (day: string) => Promise<unknown> }[] = [
  { check: 'home', subject: 'a página inicial', read: homeCatalogue },
  { check: 'search', subject: 'a pesquisa', read: async () => { await search({}); await amenitiesInUse() } },
  { check: 'search_date', subject: 'a pesquisa com data', read: (day) => search({ date: day }) },
  // What /procurar asks when a dated search finds nothing.
  { check: 'nearest_days', subject: 'a procura dos dias livres mais próximos', read: (day) => takenThatDay({ date: day }) },
  { check: 'category', subject: 'uma página de categoria', read: async () => landingPage({ slug: (await someListing()).category }) },
  { check: 'profile', subject: 'o perfil de um parceiro', read: oneProfile },
]

async function visitorChecks(): Promise<SiteCheck[]> {
  const today = todayInLuanda()
  const day = comingSaturday(today) ?? today
  return Promise.all(VISITOR_CHECKS.map(async ({ check, subject, read }) => {
    try {
      await bounded(() => read(day))
      return { check, healthy: true, detail: 'a funcionar' }
    } catch (error) {
      report(check, error)
      return {
        check, healthy: false,
        detail: tooSlow(error) ? `${subject} demora demasiado a responder` : `${subject} não funciona`,
      }
    }
  }))
}

async function jobChecks(): Promise<SiteCheck[]> {
  try {
    const jobs = await bounded(jobHealth)
    return jobs.map(({ check, healthy, detail }) => ({ check, healthy, detail }))
  } catch (error) {
    report('database', error)
    return [{ check: 'database', healthy: false, detail: 'sem resposta' }]
  }
}

let latest: { until: number; checks: Promise<SiteCheck[]> } | null = null

/**
 * The scheduled jobs' checks, then the visitor's. Never rejects: whatever
 * fails is a check that says so. Concurrent callers share one run, and its
 * result answers for HEALTH_TTL_MS from when the run started, or for
 * FAILURE_TTL_MS if something failed. The pages' own memo (lib/memo.ts) is
 * not used: its five-minute answer would hide a failure, and it may drop an
 * entry early to make room.
 */
export function siteHealth(): Promise<SiteCheck[]> {
  const now = Date.now()
  if (latest && now < latest.until) return latest.checks
  const run = {
    until: now + HEALTH_TTL_MS,
    checks: Promise.all([jobChecks(), visitorChecks()]).then(([jobs, visitor]) => {
      const checks = [...jobs, ...visitor]
      if (checks.some((c) => !c.healthy)) run.until = now + FAILURE_TTL_MS
      return checks
    }),
  }
  latest = run
  return run.checks
}

/** For tests: forget the last result. */
export function clearSiteHealth(): void {
  latest = null
}
