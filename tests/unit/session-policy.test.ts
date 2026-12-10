import { describe, expect, it } from 'vitest'
import {
  ACTIVITY_WRITE_EVERY_SECONDS, SESSION_POLICY, describeSeconds, judgeSession, limitsFor,
} from '@/lib/session-policy'

/**
 * Slice 40b — how long a session may live. The database enforces the same
 * rule (session_check, 0059); tests/integration/sessions.test.ts checks
 * the numbers agree, tests/sql/17_sessions.sql that the database applies
 * them.
 */

const MIN = 60 * 1000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
const now = new Date('2026-12-05T12:00:00Z')
const ago = (ms: number) => new Date(now.getTime() - ms)

describe('the limits', () => {
  it('are the owner\'s decision: 14 days idle and 30 in all for an account, 30 minutes and 12 hours for an administrator', () => {
    expect(SESSION_POLICY.user).toEqual({ idleSeconds: 14 * 86400, absoluteSeconds: 30 * 86400 })
    expect(SESSION_POLICY.admin).toEqual({ idleSeconds: 30 * 60, absoluteSeconds: 12 * 3600 })
    expect(ACTIVITY_WRITE_EVERY_SECONDS).toBe(60)
  })

  it('apply the administrator\'s to administrators only', () => {
    expect(limitsFor('admin')).toBe(SESSION_POLICY.admin)
    expect(limitsFor('client')).toBe(SESSION_POLICY.user)
    expect(limitsFor('provider')).toBe(SESSION_POLICY.user)
  })
})

describe('judgeSession', () => {
  const judge = (role: 'client' | 'admin', createdAgo: number, seenAgo: number | null, notAfter?: Date) =>
    judgeSession({ role, createdAt: ago(createdAgo), lastSeenAt: seenAgo === null ? null : ago(seenAgo), notAfter, now })

  it('keeps an account active within 14 days, and cuts it after', () => {
    expect(judge('client', 20 * DAY, 13 * DAY)).toBe('ok')
    expect(judge('client', 20 * DAY, 14 * DAY)).toBe('ok')
    expect(judge('client', 20 * DAY, 14 * DAY + 1000)).toBe('idle')
  })

  it('ends an account 30 days after sign-in, however active', () => {
    expect(judge('client', 30 * DAY, 0)).toBe('ok')
    expect(judge('client', 30 * DAY + 1000, 0)).toBe('expired')
  })

  it('cuts an administrator after 30 minutes idle, and 12 hours in all', () => {
    expect(judge('admin', 2 * HOUR, 29 * MIN)).toBe('ok')
    expect(judge('admin', 2 * HOUR, 31 * MIN)).toBe('idle')
    expect(judge('admin', 13 * HOUR, 1 * MIN)).toBe('expired')
    // What a regular account may do, an administrator may not.
    expect(judge('client', 2 * DAY, 1 * DAY)).toBe('ok')
    expect(judge('admin', 2 * DAY, 1 * DAY)).toBe('expired')
  })

  it('counts from sign-in when there is no activity yet', () => {
    expect(judge('client', 13 * DAY, null)).toBe('ok')
    expect(judge('client', 15 * DAY, null)).toBe('idle')
    expect(judge('admin', 31 * MIN, null)).toBe('idle')
  })

  it('honours Supabase\'s own not_after, and fails closed without a sign-in time', () => {
    expect(judge('client', HOUR, 0, ago(1000))).toBe('expired')
    expect(judge('client', HOUR, 0, new Date(now.getTime() + HOUR))).toBe('ok')
    expect(judgeSession({ role: 'client', createdAt: null, lastSeenAt: now, now })).toBe('expired')
  })
})

describe('describeSeconds', () => {
  it('says each limit the way a person reads it', () => {
    expect(describeSeconds(SESSION_POLICY.user.idleSeconds)).toBe('14 dias')
    expect(describeSeconds(SESSION_POLICY.user.absoluteSeconds)).toBe('30 dias')
    expect(describeSeconds(SESSION_POLICY.admin.idleSeconds)).toBe('30 minutos')
    expect(describeSeconds(SESSION_POLICY.admin.absoluteSeconds)).toBe('12 horas')
    expect(describeSeconds(86400)).toBe('1 dia')
    expect(describeSeconds(3600)).toBe('1 hora')
    expect(describeSeconds(60)).toBe('1 minuto')
  })
})
