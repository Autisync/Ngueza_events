import { NextResponse } from 'next/server'
import { siteHealth } from '@/lib/health'

export const dynamic = 'force-dynamic'

/**
 * Health for an external uptime monitor (slices 34 and 83). 200 when the
 * scheduled jobs have succeeded recently, email is going out, and what the
 * public pages read can be read as a visitor; 503 otherwise, naming which
 * check failed, so the monitor's alert already says where to look
 * (docs/runbooks.md).
 *
 * Public on purpose: a monitor has no session. It reveals job names, how
 * long ago they last succeeded and which public page is broken, nothing
 * about any booking or person, and no error text. One result is shared for
 * 45 seconds (a failure for 15), so calling it often does not load the database.
 */
export async function GET(): Promise<NextResponse> {
  const checks = await siteHealth()
  const ok = checks.every((c) => c.healthy)
  return NextResponse.json(
    { ok, checks },
    { status: ok ? 200 : 503, headers: { 'cache-control': 'no-store' } },
  )
}
