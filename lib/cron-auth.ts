// Server-only. Holds the comparison against CRON_SECRET.
import 'server-only'

import { createHash, timingSafeEqual } from 'node:crypto'
import { NextResponse } from 'next/server'

/**
 * The shared-secret guard every /api/cron route runs first (slice e11).
 * They run service-role jobs, so the comparison is constant-time: both
 * sides are hashed to 32 bytes first, so neither the length nor the first
 * differing byte of the secret shows in how long a refusal takes.
 *
 * Returns the refusal to send, or null when the caller holds the secret.
 * No secret configured means no way to authenticate the caller: 503, so a
 * missing variable is not mistaken for a wrong one.
 */
export function cronRefusal(request: Request): NextResponse | null {
  const secret = process.env.CRON_SECRET?.trim()
  if (!secret) {
    return NextResponse.json({ error: 'CRON_SECRET is not configured' }, { status: 503 })
  }
  if (!bearerMatches(request.headers.get('authorization'), secret)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  }
  return null
}

const digest = (value: string) => createHash('sha256').update(value, 'utf8').digest()

/** Whether `header` is exactly `Bearer <secret>`, compared in constant time. */
export function bearerMatches(header: string | null, secret: string): boolean {
  return timingSafeEqual(digest(header ?? ''), digest(`Bearer ${secret}`))
}
