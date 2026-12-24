import { NextResponse } from 'next/server'
import { completePastBookings, expireStaleBookings } from '@/lib/booking'
import { expireStaleQuoteRequests } from '@/lib/quotes'
import { pruneRateLimits } from '@/lib/rate-limit'
import { pruneJobRuns, recordRun } from '@/lib/jobs'
import { sweepEndedSessions } from '@/lib/sessions'
import { purgeReportData } from '@/lib/reports'
import { refreshExpiredDocuments } from '@/lib/document-requirements'

export const dynamic = 'force-dynamic'

/**
 * §26 — releases dates held by unanswered or unpaid bookings.
 *
 * Guarded by a shared secret rather than a user session: this runs as the
 * service role and must not be reachable from a browser.
 *
 * GET and POST both work, and that is deliberate. Vercel Cron invokes the
 * path with a GET and supplies `Authorization: Bearer $CRON_SECRET`
 * automatically. POST exists for any other scheduler — including a cron
 * container on the Portainer host, which is the fallback when the Vercel
 * plan will not run a job every five minutes.
 */
async function run(request: Request): Promise<NextResponse> {
  const secret = process.env.CRON_SECRET?.trim()

  // No secret configured means no way to authenticate the caller, so the
  // endpoint stays shut rather than defaulting open.
  if (!secret) {
    return NextResponse.json({ error: 'CRON_SECRET is not configured' }, { status: 503 })
  }
  if (request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  }

  // Every run is logged (0037), so /api/saude can tell when the sweep
  // has stopped — a held date nobody paid for is otherwise silent.
  try {
    const summary = await recordRun('expire', async () => ({
      released: await expireStaleBookings(),
      completed: await completePastBookings(),
      quotesExpired: await expireStaleQuoteRequests(),
      rateLimitsPruned: await pruneRateLimits(),
      jobRunsPruned: await pruneJobRuns(),
      // Sessions past their limits that the app never saw (slice 40b).
      sessionsEnded: await sweepEndedSessions(),
      // Pending visitor reports past their link, and visitor emails on
      // reports resolved past retention (slice 58).
      reports: await purgeReportData(),
      // Accepted papers past their last valid day stop counting towards
      // «Verificado» (slice 54a).
      documentsExpired: await refreshExpiredDocuments(),
    }))
    return NextResponse.json(summary)
  } catch (error) {
    console.error('cron expire failed', error)
    return NextResponse.json({ error: 'expire failed' }, { status: 500 })
  }
}

export const GET = run
export const POST = run
