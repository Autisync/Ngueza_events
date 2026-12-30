// Server-only. Reads through the database pool, as a visitor and, for the
// job log, through the service role.
import 'server-only'

import * as Sentry from '@sentry/nextjs'
import { comingSaturday } from '@/lib/date-state'
import { asVisitor, withDeadline } from '@/lib/db'
import { homeCatalogue } from '@/lib/home'
import { jobHealth, type HealthCheck } from '@/lib/jobs'
import { getProvider } from '@/lib/provider'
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
 *  often it is asked, an instance reads the database once per this. A
 *  failure is kept as long as a success, for the same reason. */
export const HEALTH_TTL_MS = 45_000

/** How long one check may take. They run side by side, so this is also
 *  about how long the endpoint takes at worst. */
export const CHECK_LIMIT_MS = 4_000

class TooSlow extends Error {}

/** The database cancels the statement (withDeadline); the timer answers
 *  even when the connection itself hangs. */
async function bounded<T>(read: () => Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TooSlow(`no answer in ${CHECK_LIMIT_MS} ms`)), CHECK_LIMIT_MS)
  })
  try {
    return await Promise.race([withDeadline(CHECK_LIMIT_MS, read), late])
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

/** One listed parceiro's profile. With nothing listed, a slug nobody has:
 *  the page's main query still runs. */
async function oneProfile(): Promise<void> {
  const slug = await asVisitor(async (c) =>
    // RLS leaves only public listings, as in the sitemap.
    (await c.query<{ slug: string }>(`select slug from providers limit 1`)).rows[0]?.slug)
  const profile = await getProvider(slug ?? '')
  if (slug && !profile) throw new Error('a listed parceiro has no public profile')
}

/** `subject` opens the detail: «… não funciona», «… demora demasiado a responder». */
const VISITOR_CHECKS: { check: string; subject: string; read: (day: string) => Promise<unknown> }[] = [
  { check: 'home', subject: 'a página inicial', read: homeCatalogue },
  { check: 'search', subject: 'a pesquisa', read: () => search({}) },
  { check: 'search_date', subject: 'a pesquisa com data', read: (day) => search({ date: day }) },
  // What /procurar asks when a dated search finds nothing.
  { check: 'nearest_days', subject: 'a procura dos dias livres mais próximos', read: (day) => takenThatDay({ date: day }) },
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

let latest: { at: number; checks: Promise<SiteCheck[]> } | null = null

/**
 * The scheduled jobs' checks, then the visitor's. Never rejects: whatever
 * fails is a check that says so. Concurrent callers share one run, and its
 * result answers for HEALTH_TTL_MS from when the run started. The pages'
 * own memo (lib/memo.ts) is not used: its five-minute answer would hide a
 * failure, and it may drop an entry early to make room.
 */
export function siteHealth(): Promise<SiteCheck[]> {
  const now = Date.now()
  if (!latest || now - latest.at >= HEALTH_TTL_MS) {
    latest = {
      at: now,
      checks: Promise.all([jobChecks(), visitorChecks()]).then(([jobs, visitor]) => [...jobs, ...visitor]),
    }
  }
  return latest.checks
}

/** For tests: forget the last result. */
export function clearSiteHealth(): void {
  latest = null
}
