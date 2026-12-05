/**
 * How long a signed-in session may live (slice 40b). Pure: no I/O, so the
 * screens, the tests and anything else can import it.
 *
 * The database enforces these numbers in session_check() (0059), which
 * keeps its own copy in session_policy(). Two copies, one rule:
 * tests/integration/sessions.test.ts asks the database for its numbers
 * and fails if they differ from these.
 *
 * Owner's decision, OWASP ASVS-style defaults:
 *   - a regular account: 14 days without activity, 30 days in all;
 *   - an administrator: 30 minutes without activity, 12 hours in all.
 */

const MINUTE = 60
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

export interface SessionLimits {
  /** Ended after this long without a request. */
  idleSeconds: number
  /** Ended this long after signing in, however active. */
  absoluteSeconds: number
}

export const SESSION_POLICY: { readonly user: SessionLimits; readonly admin: SessionLimits } = {
  user: { idleSeconds: 14 * DAY, absoluteSeconds: 30 * DAY },
  admin: { idleSeconds: 30 * MINUTE, absoluteSeconds: 12 * HOUR },
}

/** Activity is written at most once per session in this many seconds. */
export const ACTIVITY_WRITE_EVERY_SECONDS = 60

export type AccountRole = 'client' | 'provider' | 'admin'

export function limitsFor(role: AccountRole): SessionLimits {
  return role === 'admin' ? SESSION_POLICY.admin : SESSION_POLICY.user
}

/** What session_check() answers. */
export type SessionVerdict = 'ok' | 'missing' | 'idle' | 'expired'

/**
 * The same judgement session_check() makes, for one session. The database
 * is what enforces it; this exists so the rule is written down where it
 * can be read and unit-tested, and so a screen can say when a session
 * will end.
 */
export function judgeSession(input: {
  role: AccountRole
  createdAt: Date | null
  lastSeenAt: Date | null
  notAfter?: Date | null
  now: Date
}): Exclude<SessionVerdict, 'missing'> {
  const { createdAt, lastSeenAt, notAfter, now } = input
  if (!createdAt) return 'expired'
  if (notAfter && now.getTime() >= notAfter.getTime()) return 'expired'
  const limits = limitsFor(input.role)
  const since = (d: Date) => (now.getTime() - d.getTime()) / 1000
  if (since(createdAt) > limits.absoluteSeconds) return 'expired'
  const last = lastSeenAt && lastSeenAt > createdAt ? lastSeenAt : createdAt
  if (since(last) > limits.idleSeconds) return 'idle'
  return 'ok'
}

/** "14 dias", "30 minutos", "12 horas": a limit as a person reads it. */
export function describeSeconds(seconds: number): string {
  const unit = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
  if (seconds % DAY === 0) return unit(seconds / DAY, 'dia', 'dias')
  if (seconds % HOUR === 0) return unit(seconds / HOUR, 'hora', 'horas')
  return unit(Math.round(seconds / MINUTE), 'minuto', 'minutos')
}
