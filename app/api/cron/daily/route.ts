import { NextResponse } from 'next/server'
import { recordRun } from '@/lib/jobs'
import { purgeUnsubscribed } from '@/lib/newsletter'

export const dynamic = 'force-dynamic'

/**
 * Once a day (slice 35b): retention that does not need minutes.
 *
 * Today one task: delete newsletter rows unsubscribed more than 30 days
 * ago (owner decision, 17 Dec 2026). Same shared-secret guard and the
 * same heartbeat as /api/cron/expire and /api/cron/notify: every run is
 * in job_runs, and job_health() calls 'daily' unhealthy after 49 hours
 * without a success, so /api/saude says when the schedule stopped.
 *
 * Scheduled by deploy/cloudflare-cron (03:30 in Luanda). Safe to call by
 * hand, twice, or on an empty table.
 */
async function run(request: Request): Promise<NextResponse> {
  const secret = process.env.CRON_SECRET?.trim()
  if (!secret) {
    return NextResponse.json({ error: 'CRON_SECRET is not configured' }, { status: 503 })
  }
  if (request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  }

  try {
    const summary = await recordRun('daily', async () => ({
      newsletterDeleted: await purgeUnsubscribed(),
    }))
    return NextResponse.json(summary)
  } catch (error) {
    console.error('cron daily failed', error)
    return NextResponse.json({ error: 'daily failed' }, { status: 500 })
  }
}

export const GET = run
export const POST = run
