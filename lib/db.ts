// Server-only. Importing this from a client component is a BUILD
// ERROR, not a code-review question. Holds the pooled connection and can adopt service_role.
import 'server-only'

import { AsyncLocalStorage } from 'node:async_hooks'
import { Pool, type PoolClient } from 'pg'

/**
 * Row-level security only protects anything if the application connects as
 * a restricted role. Every query runs inside a transaction that adopts
 * `anon` or `authenticated` and sets the JWT claims the policies read, so
 * the policies in migration 0011 are enforced on real traffic and not only
 * in tests.
 *
 * `service_role` bypasses RLS. It exists for webhooks and scheduled jobs.
 * Nothing reachable from a browser may use it.
 */

declare global {
  var __nguezaPool: Pool | undefined
}

/** How long to wait for a connection, new or from the pool. Without a
 *  limit, one opened while the server is silent keeps its place in the
 *  pool until the network gives up, long after the server is back. */
const CONNECT_LIMIT_MS = 10_000

function pool(): Pool {
  if (!globalThis.__nguezaPool) {
    const connectionString = process.env.DATABASE_URL
    if (!connectionString) throw new Error('DATABASE_URL is not set')
    globalThis.__nguezaPool = new Pool({ connectionString, max: 10, connectionTimeoutMillis: CONNECT_LIMIT_MS })
    // The pool drops an idle connection the server closed, and says so with
    // an 'error' event; with nobody listening, Node ends the process.
    globalThis.__nguezaPool.on('error', (error) => console.warn('idle database connection lost', error.message))
  }
  return globalThis.__nguezaPool
}

export type AppRole = 'anon' | 'authenticated' | 'service_role'

/**
 * The JWT claims the policies and functions read, as Supabase puts them in
 * an access token: the user (`sub`), the session the token belongs to
 * (`session_id`, which 0059's session functions use) and its assurance
 * level (`aal`). A bare user id becomes `{ sub }`.
 */
export interface JwtClaims {
  sub: string
  session_id?: string
  aal?: 'aal1' | 'aal2'
}

/** A signed-in person on one of their sessions. AuthedUser and Profile
 *  (lib/auth.ts) both carry it. */
export interface SessionIdentity {
  id: string
  sessionId: string | null
  aal: 'aal1' | 'aal2'
}

export const claimsOf = (who: SessionIdentity): JwtClaims => ({
  sub: who.id,
  ...(who.sessionId ? { session_id: who.sessionId } : {}),
  aal: who.aal,
})

function claimsJson(who: string | JwtClaims | null): string {
  if (!who) return ''
  return JSON.stringify(typeof who === 'string' ? { sub: who } : who)
}

const deadline = new AsyncLocalStorage<number>()

/** Room for Postgres to cancel the statement and for the rollback, which
 *  keep the connection, before it is closed instead. */
const DEADLINE_GRACE_MS = 1_000

/**
 * Runs `fn` with a limit on its database work (slice 83, the health
 * check): every statement asRole runs inside it is cancelled by Postgres
 * once it has run `ms`, and a transaction that only gets its connection
 * after the limit does nothing. DEADLINE_GRACE_MS after the limit, asRole
 * closes a connection still in use: several statements each within the
 * limit, or a server that stopped answering, do not keep it. Waiting for a
 * connection has only the pool's own, longer limit, so a caller that must
 * answer in time also races this with a timer.
 */
export const withDeadline = <T>(ms: number, fn: () => Promise<T>): Promise<T> =>
  deadline.run(Date.now() + ms, fn)

export async function asRole<T>(
  role: AppRole,
  who: string | JwtClaims | null,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool().connect()
  let cut: ReturnType<typeof setTimeout> | undefined
  try {
    const until = deadline.getStore()
    const left = until === undefined ? null : until - Date.now()
    if (left !== null && left <= 0) throw new Error('no database connection before the deadline')
    // end() destroys the socket under a running query, which then rejects;
    // release() below drops the closed client from the pool.
    if (left !== null) cut = setTimeout(() => { client.end().catch(() => {}) }, left + DEADLINE_GRACE_MS)
    await client.query('begin')
    if (left !== null) await client.query(`set local statement_timeout = ${Math.ceil(left)}`)
    // SET LOCAL is scoped to the transaction, so the connection returns to
    // the pool clean whether we commit or roll back.
    await client.query(`set local role ${role}`)
    await client.query('select set_config($1, $2, true)', ['request.jwt.claims', claimsJson(who)])
    const result = await fn(client)
    await client.query('commit')
    return result
  } catch (error) {
    await client.query('rollback').catch(() => {})
    throw error
  } finally {
    clearTimeout(cut)
    client.release()
  }
}

/** Public, unauthenticated traffic. The default for anything a visitor does. */
export const asVisitor = <T>(fn: (c: PoolClient) => Promise<T>) => asRole('anon', null, fn)

/**
 * The claims of the person this request is signed in as, when their id is
 * `sub`; null otherwise (no request, no token, someone else's id).
 * lib/auth.ts registers it, reading the verified access token once per
 * request, so a call that passes a bare user id still forwards the
 * token's session_id and aal (slice 40b). Kept as a hook so this module
 * never imports lib/auth, which imports it.
 */
type RequestClaims = (sub: string) => Promise<JwtClaims | null>
let requestClaims: RequestClaims | null = null

export function setRequestClaims(resolver: RequestClaims | null): void {
  requestClaims = resolver
}

async function fullClaims(who: string | JwtClaims): Promise<string | JwtClaims> {
  if (typeof who !== 'string' || !requestClaims) return who
  try {
    return (await requestClaims(who)) ?? who
  } catch {
    // Outside a request (a job, a test) there are no cookies to read.
    return who
  }
}

/** Signed-in traffic. Policies resolve against this user. A bare user id
 *  that is the signed-in person's gets the request's session_id and aal
 *  too; pass the claims (claimsOf) to be explicit. */
export const asUser = async <T>(who: string | JwtClaims, fn: (c: PoolClient) => Promise<T>) =>
  asRole('authenticated', await fullClaims(who), fn)

/** Bypasses RLS. Webhooks and scheduled jobs only — never a browser path. */
export const asSystem = <T>(fn: (c: PoolClient) => Promise<T>) => asRole('service_role', null, fn)

function hasCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error &&
    (error as { code?: string }).code === code
}

/** Postgres raises this for both the venue exclusion constraint and the
 *  service concurrency trigger, so callers handle one code path. */
export const SLOT_TAKEN = '23P01'
export const ALREADY_EXISTS = '23505'
export const CHECK_VIOLATION = '23514'
export const INSUFFICIENT_PRIVILEGE = '42501'

export const isSlotTaken = (error: unknown) => hasCode(error, SLOT_TAKEN)
export const isAlreadyExists = (error: unknown) => hasCode(error, ALREADY_EXISTS)
export const isCheckViolation = (error: unknown) => hasCode(error, CHECK_VIOLATION)
export const isInsufficientPrivilege = (error: unknown) => hasCode(error, INSUFFICIENT_PRIVILEGE)

/** A check violation raised under a named constraint, by a CHECK or by a
 *  guard trigger that names one (`raise ... using constraint = '...'`). */
export const isConstraint = (error: unknown, name: string) =>
  hasCode(error, CHECK_VIOLATION) && (error as { constraint?: string }).constraint === name

/** An error raised under a named constraint, whatever its SQLSTATE: the
 *  exclusion constraint, or a trigger that names one (slice 56 names the
 *  capacity, held-date and shape refusals on bookings). */
export const isNamed = (error: unknown, code: string, name: string) =>
  hasCode(error, code) && (error as { constraint?: string }).constraint === name

/**
 * The request rules of an appointment (0078, slice 59b) and of a home
 * service's address (0079, slice 59c), by the constraint
 * name the database raises them under (SQLSTATE 23514), and the reason the
 * app reports. bookings_minute is a hand-made start off a five-minute mark:
 * the form never sends one, so it reads as bad input.
 */
export const APPOINTMENT_REFUSALS = {
  bookings_outside_hours: 'outside_hours',
  bookings_time_off: 'time_off',
  bookings_notice: 'notice',
  bookings_minute: 'invalid',
  // A home service (0079, slice 59c): no address by commit (or home visits
  // not open), an address outside the parceiro's areas, or not an active
  // município. All three read «Indique uma morada numa zona onde o
  // parceiro atende» next to the address fields.
  bookings_address_required: 'address_required',
  booking_address_outside_area: 'address_required',
  booking_addresses_location: 'address_required',
} as const

export type AppointmentRefusal = (typeof APPOINTMENT_REFUSALS)[keyof typeof APPOINTMENT_REFUSALS]

/** The appointment rule a request broke, or null when it is not one. */
export function appointmentRefusal(error: unknown): AppointmentRefusal | null {
  if (!hasCode(error, CHECK_VIOLATION)) return null
  const name = (error as { constraint?: string }).constraint ?? ''
  return Object.hasOwn(APPOINTMENT_REFUSALS, name)
    ? APPOINTMENT_REFUSALS[name as keyof typeof APPOINTMENT_REFUSALS]
    : null
}
