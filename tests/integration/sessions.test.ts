import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { asSystem, asUser, INSUFFICIENT_PRIVILEGE, setRequestClaims, type SessionIdentity } from '@/lib/db'
import { ACTIVITY_WRITE_EVERY_SECONDS, SESSION_POLICY } from '@/lib/session-policy'
import {
  adminEndUserSessions, adminUserSessions, checkSession, endAllMySessions, endMyOtherSessions,
  endMySession, mySessions, sweepEndedSessions,
} from '@/lib/sessions'
import { setAccountStatus } from '@/lib/admin'

/**
 * Slice 40b — sessions (0059), through lib/sessions.ts, as the person each
 * call runs for in the app: `authenticated`, with the session in the JWT
 * claims. Sessions are inserted the way Supabase Auth leaves them.
 */

const ADMIN = '40000000-0000-0000-0000-000000000099'
const JOAO = '40000000-0000-0000-0000-000000000091'
// A throwaway account, so suspending it touches no seeded person.
const SUSPENDABLE = '30000000-0000-0000-0000-0000000040b1'

// Every session this file creates starts with this prefix.
const sid = (n: number) => `40b00000-0000-0000-0000-${String(n).padStart(12, '0')}`
const on = (id: string, sessionId: string | null, aal: 'aal1' | 'aal2' = 'aal1'): SessionIdentity =>
  ({ id, sessionId, aal })

async function session(id: string, userId: string, opts: { age?: string; seenAgo?: string; ua?: string; ip?: string } = {}) {
  await asSystem(async (c) => {
    await c.query(
      `insert into auth.sessions (id, user_id, created_at, updated_at, aal, user_agent, ip)
       values ($1, $2, now() - $3::interval, now() - $3::interval, 'aal1', $4, $5::inet)`,
      [id, userId, opts.age ?? '1 hour', opts.ua ?? null, opts.ip ?? null],
    )
    await c.query(
      `insert into auth.refresh_tokens (token, user_id, revoked, created_at, session_id)
       values (md5($3), $2, false, now(), $1)`,
      [id, userId, id],
    )
    if (opts.seenAgo) {
      await c.query(
        `insert into session_activity (session_id, user_id, last_seen_at) values ($1, $2, now() - $3::interval)`,
        [id, userId, opts.seenAgo],
      )
    }
  })
}

const exists = (id: string) =>
  asSystem(async (c) => (await c.query(`select 1 from auth.sessions where id = $1`, [id])).rowCount === 1)

async function reset() {
  await asSystem(async (c) => {
    await c.query(`delete from auth.sessions where id::text like '40b00000-%'`)
    await c.query(`delete from session_activity where session_id::text like '40b00000-%'`)
    await c.query(`delete from profiles where id = $1`, [SUSPENDABLE])
    await c.query(`delete from auth.users where id = $1`, [SUSPENDABLE])
  })
}

beforeEach(reset)
afterAll(reset)

describe('the limits', () => {
  it('are the same numbers in the database as in lib/session-policy.ts', async () => {
    const db = await asSystem(async (c) => {
      const { rows } = await c.query<{ is_admin: boolean; idle_seconds: number; absolute_seconds: number; touch_every_seconds: number }>(
        `select a as is_admin, p.* from (values (false), (true)) v(a), lateral session_policy(a) p`,
      )
      return rows
    })
    const user = db.find((r) => !r.is_admin)!
    const admin = db.find((r) => r.is_admin)!
    expect({ idleSeconds: user.idle_seconds, absoluteSeconds: user.absolute_seconds }).toEqual(SESSION_POLICY.user)
    expect({ idleSeconds: admin.idle_seconds, absoluteSeconds: admin.absolute_seconds }).toEqual(SESSION_POLICY.admin)
    expect(user.touch_every_seconds).toBe(ACTIVITY_WRITE_EVERY_SECONDS)
    expect(admin.touch_every_seconds).toBe(ACTIVITY_WRITE_EVERY_SECONDS)
  })
})

describe('checkSession', () => {
  it('accepts a live session and records it as activity', async () => {
    await session(sid(1), JOAO)
    expect(await checkSession(on(JOAO, sid(1)))).toBe('ok')
    const seen = await asSystem(async (c) =>
      (await c.query(`select user_id from session_activity where session_id = $1`, [sid(1)])).rows[0])
    expect(seen?.user_id).toBe(JOAO)
  })

  it('treats an ended session, a token without one, and someone else\'s as missing — and leaves theirs alone', async () => {
    await session(sid(2), ADMIN)
    expect(await checkSession(on(JOAO, sid(99)))).toBe('missing')
    expect(await checkSession(on(JOAO, null))).toBe('missing')
    expect(await checkSession(on(JOAO, sid(2)))).toBe('missing')
    expect(await exists(sid(2))).toBe(true)
  })

  it('ends a regular session past 14 days idle or 30 days old, and keeps one inside both', async () => {
    await session(sid(3), JOAO, { age: '20 days', seenAgo: '15 days' })
    await session(sid(4), JOAO, { age: '31 days', seenAgo: '1 minute' })
    await session(sid(5), JOAO, { age: '20 days', seenAgo: '13 days' })
    expect(await checkSession(on(JOAO, sid(3)))).toBe('idle')
    expect(await checkSession(on(JOAO, sid(4)))).toBe('expired')
    expect(await checkSession(on(JOAO, sid(5)))).toBe('ok')
    expect([await exists(sid(3)), await exists(sid(4)), await exists(sid(5))]).toEqual([false, false, true])
  })

  it('ends an administrator\'s session after 30 minutes idle or 12 hours', async () => {
    await session(sid(6), ADMIN, { age: '1 hour', seenAgo: '31 minutes' })
    await session(sid(7), ADMIN, { age: '13 hours', seenAgo: '1 minute' })
    await session(sid(8), ADMIN, { age: '11 hours', seenAgo: '29 minutes' })
    expect(await checkSession(on(ADMIN, sid(6)))).toBe('idle')
    expect(await checkSession(on(ADMIN, sid(7)))).toBe('expired')
    expect(await checkSession(on(ADMIN, sid(8)))).toBe('ok')
  })
})

describe('a person\'s own sessions', () => {
  it('lists only theirs, newest activity first, marking this one, with the device and address', async () => {
    await session(sid(10), JOAO, { age: '2 days', seenAgo: '1 day', ip: '102.218.10.20',
      ua: 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36' })
    await session(sid(11), JOAO, { age: '1 hour', seenAgo: '5 minutes' })
    await session(sid(12), ADMIN)
    const rows = await mySessions(on(JOAO, sid(10)))
    const mine = rows.filter((r) => r.id.startsWith('40b00000-'))
    expect(mine.map((r) => r.id)).toEqual([sid(11), sid(10)])
    expect(mine.find((r) => r.id === sid(10))).toMatchObject({ isCurrent: true, ip: '102.218.10.20' })
    expect(mine.find((r) => r.id === sid(10))?.userAgent).toContain('Android')
    expect(mine.find((r) => r.id === sid(11))?.isCurrent).toBe(false)
    expect(rows.some((r) => r.id === sid(12))).toBe(false)
  })

  it('ends one of theirs, never someone else\'s', async () => {
    await session(sid(20), JOAO)
    await session(sid(21), JOAO)
    await session(sid(22), ADMIN)
    expect(await endMySession(on(JOAO, sid(20)), sid(22))).toBe(false)
    expect(await exists(sid(22))).toBe(true)
    expect(await endMySession(on(JOAO, sid(20)), sid(21))).toBe(true)
    expect(await exists(sid(21))).toBe(false)
    // The refresh token went with it.
    const tokens = await asSystem(async (c) =>
      (await c.query(`select 1 from auth.refresh_tokens where session_id = $1`, [sid(21)])).rowCount)
    expect(tokens).toBe(0)
  })

  it('ends every other session but this one, or all of them', async () => {
    await session(sid(30), JOAO)
    await session(sid(31), JOAO)
    await session(sid(32), JOAO)
    await session(sid(33), ADMIN)
    expect(await endMyOtherSessions(on(JOAO, sid(30)))).toBeGreaterThanOrEqual(2)
    expect([await exists(sid(30)), await exists(sid(31)), await exists(sid(32)), await exists(sid(33))])
      .toEqual([true, false, false, true])
    expect(await endMyOtherSessions(on(JOAO, null))).toBe(0)

    await session(sid(34), JOAO)
    expect(await endAllMySessions(on(JOAO, sid(30)))).toBeGreaterThanOrEqual(2)
    expect([await exists(sid(30)), await exists(sid(34)), await exists(sid(33))]).toEqual([false, false, true])
  })
})

describe('administrators', () => {
  it('list and end anyone\'s sessions, recorded in the audit log', async () => {
    await session(sid(40), ADMIN)
    await session(sid(41), JOAO, { ua: 'curl/8' })
    const listed = await adminUserSessions(on(ADMIN, sid(40)), JOAO)
    expect(listed.find((r) => r.id === sid(41))).toMatchObject({ isCurrent: false, userAgent: 'curl/8' })

    const n = await adminEndUserSessions(on(ADMIN, sid(40)), JOAO)
    expect(n).toBeGreaterThanOrEqual(1)
    expect(await exists(sid(41))).toBe(false)
    expect(await exists(sid(40))).toBe(true)
    const audit = await asSystem(async (c) => (await c.query(
      `select actor_id, before from audit_log
        where target_type = 'profile' and target_id = $1 and note = 'sessions_ended'
        order by id desc limit 1`, [JOAO])).rows[0])
    expect(audit).toMatchObject({ actor_id: ADMIN, before: { sessions: n } })
    // Looking was recorded too: the rows hold someone's addresses and devices.
    const viewed = await asSystem(async (c) => (await c.query(
      `select count(*)::int as n from audit_log
        where target_type = 'profile' and target_id = $1 and actor_id = $2 and note = 'sessions_viewed'`,
      [JOAO, ADMIN])).rows[0].n)
    expect(viewed).toBeGreaterThanOrEqual(1)
  })

  it('are the only ones who can', async () => {
    await session(sid(50), JOAO)
    await session(sid(51), ADMIN)
    await expect(adminUserSessions(on(JOAO, sid(50)), ADMIN)).rejects.toMatchObject({ code: INSUFFICIENT_PRIVILEGE })
    await expect(adminEndUserSessions(on(JOAO, sid(50)), ADMIN)).rejects.toMatchObject({ code: INSUFFICIENT_PRIVILEGE })
    expect(await exists(sid(51))).toBe(true)
  })
})

describe('sensitive changes', () => {
  it('suspending an account (lib/admin setAccountStatus) ends all its sessions at once', async () => {
    await asSystem((c) => c.query(
      `insert into auth.users (id, email, email_confirmed_at) values ($1, 'sessoes-40b@teste.ao', now())`, [SUSPENDABLE]))
    await session(sid(60), SUSPENDABLE)
    await session(sid(61), SUSPENDABLE)
    await session(sid(62), ADMIN)
    expect(await checkSession(on(SUSPENDABLE, sid(60)))).toBe('ok')

    await setAccountStatus(ADMIN, SUSPENDABLE, 'suspended', 'Teste de suspensão.')
    expect([await exists(sid(60)), await exists(sid(61)), await exists(sid(62))]).toEqual([false, false, true])
    expect(await checkSession(on(SUSPENDABLE, sid(60)))).toBe('missing')
  })
})

describe('the scheduled sweep (app/api/cron/expire)', () => {
  it('ends sessions past their limits that the app never saw, and keeps the rest', async () => {
    // Used only against Supabase's API: no activity in the app at all.
    await session(sid(70), JOAO, { age: '15 days' })
    await session(sid(71), JOAO, { age: '15 days', seenAgo: '1 day' })
    await session(sid(72), ADMIN, { age: '40 minutes' })
    await session(sid(73), ADMIN, { age: '40 minutes', seenAgo: '5 minutes' })
    await session(sid(74), JOAO, { age: '31 days', seenAgo: '1 minute' })
    expect(await sweepEndedSessions()).toBeGreaterThanOrEqual(3)
    expect([await exists(sid(70)), await exists(sid(71)), await exists(sid(72)), await exists(sid(73)), await exists(sid(74))])
      .toEqual([false, true, false, true, false])
    const tokens = await asSystem(async (c) =>
      (await c.query(`select 1 from auth.refresh_tokens where session_id = any($1::uuid[])`, [[sid(70), sid(72), sid(74)]])).rowCount)
    expect(tokens).toBe(0)
  })
})

describe('the claims every signed-in query carries', () => {
  const claims = (who: string) =>
    asUser(who, async (c) => (await c.query<{ j: Record<string, string> }>(
      `select current_setting('request.jwt.claims', true)::jsonb as j`)).rows[0]?.j)

  it('add the request\'s session_id and aal to a bare user id, for that user only', async () => {
    setRequestClaims(async (sub) => (sub === JOAO ? { sub, session_id: sid(80), aal: 'aal2' } : null))
    try {
      expect(await claims(JOAO)).toEqual({ sub: JOAO, session_id: sid(80), aal: 'aal2' })
      expect(await claims(ADMIN)).toEqual({ sub: ADMIN })
      // And current_session_id() reads it, as the session functions do.
      const current = await asUser(JOAO, async (c) => (await c.query(`select current_session_id() as s`)).rows[0].s)
      expect(current).toBe(sid(80))
    } finally {
      setRequestClaims(null)
    }
  })

  it('fall back to the bare id outside a request', async () => {
    setRequestClaims(async () => { throw new Error('cookies() outside a request') })
    try {
      expect(await claims(JOAO)).toEqual({ sub: JOAO })
    } finally {
      setRequestClaims(null)
    }
    expect(await claims(JOAO)).toEqual({ sub: JOAO })
  })
})
