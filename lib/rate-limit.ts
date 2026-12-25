// Server-only. Counts hits through the service role.
import 'server-only'

import { createHash } from 'node:crypto'
import { asSystem } from '@/lib/db'

/**
 * Rate limits for the forms anyone can submit (slice 33, 0036).
 *
 * Fixed windows in Postgres — no Redis to run. Keys are hashed before they
 * leave this file, so the table never holds a raw IP or email address;
 * and windows are pruned after a day by the cron sweep.
 *
 * Fails OPEN: if the database cannot count, the request goes ahead. Being
 * unable to sign in because a throttle's own storage hiccuped is worse
 * than a few unthrottled attempts.
 */

export interface Limit {
  bucket: string
  limit: number
  windowSeconds: number
}

export const LIMITS = {
  signInIp: { bucket: 'signin:ip', limit: 20, windowSeconds: 600 },
  signInEmail: { bucket: 'signin:email', limit: 8, windowSeconds: 600 },
  signUpIp: { bucket: 'signup:ip', limit: 5, windowSeconds: 3600 },
  resetIp: { bucket: 'reset:ip', limit: 5, windowSeconds: 3600 },
  resetEmail: { bucket: 'reset:email', limit: 3, windowSeconds: 3600 },
  waitlistIp: { bucket: 'waitlist:ip', limit: 10, windowSeconds: 3600 },
  supportIp: { bucket: 'support:ip', limit: 5, windowSeconds: 3600 },
  // A six-digit second factor (slice e11): Supabase limits MFA per IP, and
  // every call reached it from this server's one address, so one person
  // guessing could spend everybody's budget. Counted here, per account and
  // per visitor, before any code reaches Supabase.
  mfaUser: { bucket: 'mfa:user', limit: 10, windowSeconds: 600 },
  mfaIp: { bucket: 'mfa:ip', limit: 30, windowSeconds: 600 },
  // The contact-reveal beacon (slice e11): the §32 leakage numerator, one
  // event per call. A person taps a number a few times; nobody taps it
  // twenty times in ten minutes.
  contactIp: { bucket: 'contact:ip', limit: 20, windowSeconds: 600 },
  // Reports (slice 58). An account's limit (5 an hour, 20 a day) is held
  // by file_report() itself, in the database, and a visitor mailbox's
  // (3 / 10, buckets report:email:h and :d) by request_report_confirmation()
  // (REPORT_RULES). An IP is looser (10 / 40): Angolan mobile networks put
  // many people behind one address.
  reportIpHour: { bucket: 'report:ip:h', limit: 10, windowSeconds: 3600 },
  reportIpDay: { bucket: 'report:ip:d', limit: 40, windowSeconds: 86400 },
  // Confirmation mails SENT per IP (slice 58b, 0064): 3 an hour, 10 a day.
  // Counted by request_report_confirmation() in the database, never by
  // allow() here, because only a call that mails may count and the
  // decision to mail is the database's. Listed so the bucket names and
  // numbers live beside the others; REPORT_RULES.mailPerIpHour / Day
  // mirror them. tests/sql/21_reports.sql pins the function's literals,
  // and tests/integration/reports.test.ts drives the function to both
  // numbers through REPORT_RULES.
  reportMailIpHour: { bucket: 'report:mailip:h', limit: 3, windowSeconds: 3600 },
  reportMailIpDay: { bucket: 'report:mailip:d', limit: 10, windowSeconds: 86400 },
} satisfies Record<string, Limit>

/** The key a limit stores: sha256 of the bucket, a zero byte and the
 *  trimmed, lower-cased value. Functions that count in the database
 *  (file_report, request_report_confirmation) hash the same way, so both
 *  sides count in the same rate_limit_hits rows. */
export const rateLimitKey = (bucket: string, raw: string) =>
  createHash('sha256').update(`${bucket}\u0000${raw.trim().toLowerCase()}`).digest('hex')

/** true = go ahead. Each call counts as one hit. */
export async function allow(limit: Limit, rawKey: string | null | undefined): Promise<boolean> {
  if (!rawKey) return true            // nothing to key on (no IP in a local dev request)
  try {
    return await asSystem(async (c) => {
      const { rows } = await c.query<{ ok: boolean }>(
        `select rate_limit_hit($1, $2, $3, $4) as ok`,
        [limit.bucket, rateLimitKey(limit.bucket, rawKey), limit.limit, limit.windowSeconds],
      )
      return rows[0]?.ok ?? true
    })
  } catch (error) {
    console.error(`rate limit ${limit.bucket}: could not count, allowing`, error)
    return true
  }
}

/** All must allow; every one is counted either way, so a blocked
 *  attempt still uses up its window. */
export async function allowAll(checks: Array<[Limit, string | null | undefined]>): Promise<boolean> {
  const results = await Promise.all(checks.map(([l, k]) => allow(l, k)))
  return results.every(Boolean)
}

/**
 * The visitor's IP as Vercel reports it. Vercel overwrites these headers
 * at its edge, so they are not client-forgeable there; elsewhere (local
 * dev) they are usually absent and limits simply do not apply.
 */
export function clientIp(h: Headers): string | null {
  return h.get('x-real-ip')?.trim()
    || h.get('x-forwarded-for')?.split(',')[0]?.trim()
    || null
}

export async function pruneRateLimits(): Promise<number> {
  return asSystem(async (c) => {
    const { rows } = await c.query<{ n: number }>(`select prune_rate_limits() as n`)
    return rows[0]?.n ?? 0
  })
}
