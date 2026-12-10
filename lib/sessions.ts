// Server-only. Importing this from a client component is a BUILD
// ERROR, not a code-review question. Reads and ends auth sessions.
import 'server-only'

import { asSystem, asUser, claimsOf, type SessionIdentity } from '@/lib/db'
import type { SessionVerdict } from '@/lib/session-policy'

/**
 * Sessions (slice 40b): the devices signed in to an account.
 *
 * Every call runs as the signed-in person (`authenticated`, with the
 * session in the JWT claims), never as the service role. The functions in
 * 0059 decide whose sessions a caller may see or end: their own, or, for
 * an administrator, anyone's.
 */

export interface SessionRow {
  id: string
  createdAt: Date
  lastActiveAt: Date
  userAgent: string | null
  /** The full address. Mask it (maskIp) before showing it. */
  ip: string | null
  aal: string | null
  /** The session this request's token belongs to. */
  isCurrent: boolean
}

interface DbRow {
  id: string; created_at: Date; last_active_at: Date
  user_agent: string | null; ip: string | null; aal: string | null; is_current: boolean
}

const toRow = (r: DbRow): SessionRow => ({
  id: r.id,
  createdAt: r.created_at,
  lastActiveAt: r.last_active_at,
  userAgent: r.user_agent,
  ip: r.ip,
  aal: r.aal,
  isCurrent: r.is_current,
})

const VERDICTS: readonly SessionVerdict[] = ['ok', 'missing', 'idle', 'expired']

/**
 * Whether this person's session is still good, and records the request as
 * activity (at most once a minute). A token without a session id cannot
 * be checked, so it is 'missing'. An idle or expired session is ended by
 * the database before this returns.
 */
export async function checkSession(who: SessionIdentity): Promise<SessionVerdict> {
  if (!who.sessionId) return 'missing'
  const verdict = await asUser(claimsOf(who), async (c) => {
    const { rows } = await c.query<{ v: string }>(`select session_check($1) as v`, [who.sessionId])
    return rows[0]?.v
  })
  return VERDICTS.includes(verdict as SessionVerdict) ? (verdict as SessionVerdict) : 'missing'
}

/** How many sessions my_sessions() and admin_user_sessions() return at
 *  most (sessions_of in 0059). A list this long may be cut short. */
export const SESSION_LIST_LIMIT = 100

/** The person's own live sessions, most recently active first. */
export async function mySessions(who: SessionIdentity): Promise<SessionRow[]> {
  return asUser(claimsOf(who), async (c) => {
    const { rows } = await c.query<DbRow>(`select * from my_sessions()`)
    return rows.map(toRow)
  })
}

/** Ends one of the person's own sessions. False when it is not theirs, or
 *  had already ended. */
export async function endMySession(who: SessionIdentity, sessionId: string): Promise<boolean> {
  return asUser(claimsOf(who), async (c) => {
    const { rows } = await c.query<{ ended: boolean }>(`select end_my_session($1) as ended`, [sessionId])
    return rows[0]?.ended === true
  })
}

/** Every session but this one. How many ended. */
export async function endMyOtherSessions(who: SessionIdentity): Promise<number> {
  if (!who.sessionId) return 0
  return asUser(claimsOf(who), async (c) => {
    const { rows } = await c.query<{ n: number }>(`select end_my_other_sessions($1) as n`, [who.sessionId])
    return rows[0]?.n ?? 0
  })
}

/** Every session, this one included. The caller clears this device's
 *  cookies. How many ended. */
export async function endAllMySessions(who: SessionIdentity): Promise<number> {
  return asUser(claimsOf(who), async (c) => {
    let n = 0
    if (who.sessionId) {
      const others = await c.query<{ n: number }>(`select end_my_other_sessions($1) as n`, [who.sessionId])
      n += others.rows[0]?.n ?? 0
      const here = await c.query<{ ended: boolean }>(`select end_my_session($1) as ended`, [who.sessionId])
      if (here.rows[0]?.ended) n += 1
    }
    return n
  })
}

/** Administrators: any account's live sessions. Throws 42501 for anyone else. */
export async function adminUserSessions(admin: SessionIdentity, userId: string): Promise<SessionRow[]> {
  return asUser(claimsOf(admin), async (c) => {
    const { rows } = await c.query<DbRow>(`select * from admin_user_sessions($1)`, [userId])
    return rows.map(toRow)
  })
}

/** The scheduled job (app/api/cron/expire): ends every session past its
 *  limits, including those the app never sees because they are used only
 *  against Supabase's own API. How many ended. Service role: never a
 *  browser path. */
export async function sweepEndedSessions(): Promise<number> {
  return asSystem(async (c) => {
    const { rows } = await c.query<{ n: number }>(`select sweep_ended_sessions() as n`)
    return rows[0]?.n ?? 0
  })
}

/** Administrators: ends every session of an account, recorded in the audit
 *  log. How many ended. Throws 42501 for anyone else. */
export async function adminEndUserSessions(admin: SessionIdentity, userId: string): Promise<number> {
  return asUser(claimsOf(admin), async (c) => {
    const { rows } = await c.query<{ n: number }>(`select admin_end_user_sessions($1) as n`, [userId])
    return rows[0]?.n ?? 0
  })
}
