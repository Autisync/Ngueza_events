import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { blockDate, bookingDetail, completePastBookings, expireStaleBookings, providerBookings, requestBooking, transition } from '@/lib/booking'
import { asUser } from '@/lib/db'
import { asSystem } from '@/lib/db'
import { truncateBookings } from './signup-fixtures'

/**
 * The booking loop. Every guarantee here is enforced by the database, so
 * these assert that the application layer surfaces them correctly rather
 * than re-implementing them.
 */

const HORIZONTE = '50000000-0000-0000-0000-000000000001'
const SALAO = '60000000-0000-0000-0000-000000000001'
const OWNER = '40000000-0000-0000-0000-000000000001'
const ANA = '40000000-0000-0000-0000-000000000090'
const JOAO = '40000000-0000-0000-0000-000000000091'

const at = (iso: string) => new Date(iso)

const clean = () =>
  asSystem(async (c) => {
    // TRUNCATE, not DELETE: booking_events is append-only by design, so a
    // cascading delete from bookings is refused. Separate statements
    // because a parameterised query cannot carry two commands.
    // No RESTART IDENTITY: that needs ownership of the sequence, which the
    // service role deliberately does not have.
    await truncateBookings(c)
    // Restore BOTH seeded bookings, not just the one this file uses.
    // Integration files share a database, and search/provider tests assert
    // against the seeded confirmation and the seeded manual block.
    await c.query(
      `insert into bookings (id, provider_id, client_id, resource_id, status, starts_at, ends_at)
       values ('80000000-0000-0000-0000-000000000001', $1, $2, $3, 'confirmed',
               '2037-12-15 10:00+01', '2037-12-15 23:59+01')`,
      [HORIZONTE, ANA, SALAO],
    )
    await c.query(
      `insert into bookings (id, provider_id, client_id, resource_id, status, starts_at, ends_at)
       values ('80000000-0000-0000-0000-000000000002',
               '50000000-0000-0000-0000-000000000002', null,
               '60000000-0000-0000-0000-000000000002', 'blocked',
               '2037-12-20 08:00+01', '2037-12-21 02:00+01')`,
    )
  })

beforeEach(clean)
afterEach(clean)

describe('booking', () => {
  it('accepts a request for a free date', async () => {
    const result = await requestBooking(JOAO, {
      providerId: HORIZONTE,
      resourceId: SALAO,
      startsAt: at('2039-02-10T09:00:00Z'),
      endsAt: at('2039-02-10T22:00:00Z'),
      partySize: 120,
    })
    expect(result.ok).toBe(true)
  })

  it('snapshots the cancellation policy at booking time (§29)', async () => {
    const result = await requestBooking(JOAO, {
      providerId: HORIZONTE,
      resourceId: SALAO,
      startsAt: at('2039-02-11T09:00:00Z'),
      endsAt: at('2039-02-11T22:00:00Z'),
    })
    expect(result.ok).toBe(true)

    const snapshot = await asSystem(async (c) => {
      const { rows } = await c.query<{ policy_snapshot: { name: string } | null }>(
        `select policy_snapshot from bookings where id = $1`,
        [(result as { bookingId: string }).bookingId],
      )
      return rows[0]!.policy_snapshot
    })
    // A supplier changing terms later cannot rewrite this booking's terms.
    expect(snapshot?.name).toBe('Política padrão NGUEZA')
  })

  it('does not let a pending request hold a date', async () => {
    // Two clients may both ask for the same free date; only confirmation
    // is exclusive. Blocking on request would let anyone freeze a calendar.
    const first = await requestBooking(JOAO, {
      providerId: HORIZONTE, resourceId: SALAO,
      startsAt: at('2039-03-01T09:00:00Z'), endsAt: at('2039-03-01T22:00:00Z'),
    })
    const second = await requestBooking(ANA, {
      providerId: HORIZONTE, resourceId: SALAO,
      startsAt: at('2039-03-01T09:00:00Z'), endsAt: at('2039-03-01T22:00:00Z'),
    })
    expect(first.ok).toBe(true)
    expect(second.ok).toBe(true)
  })

  it('turns a clash into a readable reason rather than throwing (§27)', async () => {
    const result = await requestBooking(JOAO, {
      providerId: HORIZONTE, resourceId: SALAO,
      startsAt: at('2037-12-15T18:00:00Z'), endsAt: at('2037-12-16T01:00:00Z'),
    })
    expect(result).toEqual({ ok: false, reason: 'slot_taken' })
  })

  it('still lets the constraint decide when two confirmations race', async () => {
    // The courtesy check in requestBooking can go stale between read and
    // write, and the release in 0033 skips rows another transaction holds.
    // Confirming is where exclusivity is actually enforced, and it must
    // hold — without a deadlock — when both confirmations arrive at once.
    const a = await requestBooking(JOAO, {
      providerId: HORIZONTE, resourceId: SALAO,
      startsAt: at('2039-09-01T09:00:00Z'), endsAt: at('2039-09-01T22:00:00Z'),
    })
    const b = await requestBooking(ANA, {
      providerId: HORIZONTE, resourceId: SALAO,
      startsAt: at('2039-09-01T15:00:00Z'), endsAt: at('2039-09-02T01:00:00Z'),
    })
    const idA = (a as { bookingId: string }).bookingId
    const idB = (b as { bookingId: string }).bookingId

    await transition(OWNER, idA, 'accepted')
    await transition(OWNER, idB, 'accepted')
    const outcomes = await Promise.all([
      transition(OWNER, idA, 'confirmed'),
      transition(OWNER, idB, 'confirmed'),
    ])
    expect(outcomes.filter((o) => o.ok)).toHaveLength(1)
    // The loser either lost at the constraint or had already been
    // released by the winner; never two confirmations, never an error.
    for (const o of outcomes.filter((x) => !x.ok)) {
      expect(['slot_taken', 'illegal_transition']).toContain((o as { reason: string }).reason)
    }
  })

  it('refuses a transition the state machine does not allow', async () => {
    const created = await requestBooking(JOAO, {
      providerId: HORIZONTE, resourceId: SALAO,
      startsAt: at('2039-04-01T09:00:00Z'), endsAt: at('2039-04-01T22:00:00Z'),
    })
    const id = (created as { bookingId: string }).bookingId
    expect(await transition(OWNER, id, 'completed')).toEqual({
      ok: false, reason: 'illegal_transition',
    })
    expect(await transition(OWNER, id, 'accepted')).toEqual({ ok: true })
  })

  it('hides someone else\'s booking behind not_found, not a permission error', async () => {
    const created = await requestBooking(JOAO, {
      providerId: HORIZONTE, resourceId: SALAO,
      startsAt: at('2039-05-01T09:00:00Z'), endsAt: at('2039-05-01T22:00:00Z'),
    })
    const id = (created as { bookingId: string }).bookingId
    // Ana is neither the client nor the supplier here. A distinguishable
    // error would let her probe for other people's bookings.
    expect(await transition(ANA, id, 'accepted')).toEqual({ ok: false, reason: 'not_found' })
  })

  it('blocks a walk-in date through the same constraint (§27)', async () => {
    const blocked = await blockDate(OWNER, {
      providerId: HORIZONTE, resourceId: SALAO,
      startsAt: at('2039-06-01T08:00:00Z'), endsAt: at('2039-06-02T01:00:00Z'),
    })
    expect(blocked.ok).toBe(true)

    // A blocked date is indistinguishable from a booked one, so a client
    // cannot even ask for it — which is the point of blocking.
    const clash = await requestBooking(JOAO, {
      providerId: HORIZONTE, resourceId: SALAO,
      startsAt: at('2039-06-01T18:00:00Z'), endsAt: at('2039-06-01T23:00:00Z'),
    })
    expect(clash).toEqual({ ok: false, reason: 'slot_taken' })

    // And the day either side is untouched.
    const next = await requestBooking(JOAO, {
      providerId: HORIZONTE, resourceId: SALAO,
      startsAt: at('2039-06-03T18:00:00Z'), endsAt: at('2039-06-03T23:00:00Z'),
    })
    expect(next.ok).toBe(true)
  })

  it('expires a request nobody answered, releasing the date (§26)', async () => {
    const created = await requestBooking(JOAO, {
      providerId: HORIZONTE, resourceId: SALAO,
      startsAt: at('2039-07-01T09:00:00Z'), endsAt: at('2039-07-01T22:00:00Z'),
    })
    const id = (created as { bookingId: string }).bookingId

    // Wind the deadline back rather than waiting 48 hours.
    await asSystem((c) =>
      c.query(`update bookings set expires_at = now() - interval '1 minute' where id = $1`, [id]),
    )

    expect(await expireStaleBookings()).toBeGreaterThanOrEqual(1)

    const status = await asSystem(async (c) => {
      const { rows } = await c.query<{ status: string }>(
        `select status from bookings where id = $1`, [id],
      )
      return rows[0]!.status
    })
    expect(status).toBe('expired')
  })

  it('writes an audit row for every state change (§38)', async () => {
    const created = await requestBooking(JOAO, {
      providerId: HORIZONTE, resourceId: SALAO,
      startsAt: at('2039-08-01T09:00:00Z'), endsAt: at('2039-08-01T22:00:00Z'),
    })
    const id = (created as { bookingId: string }).bookingId
    await transition(OWNER, id, 'accepted')
    await transition(OWNER, id, 'confirmed')

    const trail = await asSystem(async (c) => {
      const { rows } = await c.query<{ from_status: string | null; to_status: string }>(
        `select from_status, to_status from booking_events
          where booking_id = $1 order by id`, [id],
      )
      return rows
    })
    expect(trail.map((t) => t.to_status)).toEqual(['requested', 'accepted', 'confirmed'])
    expect(trail[0]!.from_status).toBeNull()
  })
})

/**
 * §10 / §26 — who may drive which transition, not just whether the edge
 * is legal in the graph. bookings_party_update's RLS only checks that
 * the actor is A PARTY to the booking; nothing else checked WHICH party
 * for WHICH transition until 0021. Building slice 08's "Accept" and
 * "Reject" buttons is what surfaced it: without this, a client could
 * self-accept and self-confirm their own request, skipping the supplier
 * entirely. Confirmed directly against the real `authenticated` role —
 * a first attempt as the `postgres` superuser gave a false negative,
 * since a superuser bypasses RLS (and these triggers still fire, but the
 * point stands: connect as the role the app actually uses).
 */
describe('who may drive a transition (0021)', () => {
  it('refuses a client who tries to accept their own request', async () => {
    const created = await requestBooking(JOAO, {
      providerId: HORIZONTE, resourceId: SALAO,
      startsAt: at('2039-09-10T09:00:00Z'), endsAt: at('2039-09-10T22:00:00Z'),
    })
    const id = (created as { bookingId: string }).bookingId
    expect(await transition(JOAO, id, 'accepted')).toEqual({ ok: false, reason: 'not_allowed' })
  })

  it('refuses a client who tries to confirm after a real acceptance', async () => {
    const created = await requestBooking(JOAO, {
      providerId: HORIZONTE, resourceId: SALAO,
      startsAt: at('2039-09-11T09:00:00Z'), endsAt: at('2039-09-11T22:00:00Z'),
    })
    const id = (created as { bookingId: string }).bookingId
    await transition(OWNER, id, 'accepted')
    expect(await transition(JOAO, id, 'confirmed')).toEqual({ ok: false, reason: 'not_allowed' })
  })

  it('refuses a client who tries to cancel as if they were the supplier', async () => {
    const created = await requestBooking(JOAO, {
      providerId: HORIZONTE, resourceId: SALAO,
      startsAt: at('2039-09-12T09:00:00Z'), endsAt: at('2039-09-12T22:00:00Z'),
    })
    const id = (created as { bookingId: string }).bookingId
    await transition(OWNER, id, 'accepted')
    expect(await transition(JOAO, id, 'cancelled_provider')).toEqual({
      ok: false, reason: 'not_allowed',
    })
  })

  it('lets the client cancel their own request', async () => {
    const created = await requestBooking(JOAO, {
      providerId: HORIZONTE, resourceId: SALAO,
      startsAt: at('2039-09-13T09:00:00Z'), endsAt: at('2039-09-13T22:00:00Z'),
    })
    const id = (created as { bookingId: string }).bookingId
    expect(await transition(JOAO, id, 'cancelled_client')).toEqual({ ok: true })
  })

  it('refuses a supplier who tries to cancel as if they were the client', async () => {
    const created = await requestBooking(JOAO, {
      providerId: HORIZONTE, resourceId: SALAO,
      startsAt: at('2039-09-14T09:00:00Z'), endsAt: at('2039-09-14T22:00:00Z'),
    })
    const id = (created as { bookingId: string }).bookingId
    expect(await transition(OWNER, id, 'cancelled_client')).toEqual({
      ok: false, reason: 'not_allowed',
    })
  })

  it('lets the supplier walk the whole accept -> confirm -> complete path, completing only after it ends', async () => {
    const created = await requestBooking(JOAO, {
      providerId: HORIZONTE, resourceId: SALAO,
      startsAt: at('2039-09-15T09:00:00Z'), endsAt: at('2039-09-15T22:00:00Z'),
    })
    const id = (created as { bookingId: string }).bookingId
    expect(await transition(OWNER, id, 'accepted')).toEqual({ ok: true })
    expect(await transition(OWNER, id, 'confirmed')).toEqual({ ok: true })
    // 0031: completing next year's booking today is how a supplier could
    // mint a "Reserva verificada" review of their own listing.
    expect(await transition(OWNER, id, 'completed')).toEqual({ ok: false, reason: 'illegal_transition' })

    // A fixed past date: "now() - 2 days" walked into the 2026-12-15
    // fixture above once the calendar passed it, and failed on 23P01.
    await asSystem((c) => c.query(
      `update bookings set starts_at = '2020-01-10 09:00Z', ends_at = '2020-01-10 22:00Z' where id = $1`, [id],
    ))
    expect(await transition(OWNER, id, 'completed')).toEqual({ ok: true })
  })

  it('lets an administrator drive any transition', async () => {
    const created = await requestBooking(JOAO, {
      providerId: HORIZONTE, resourceId: SALAO,
      startsAt: at('2039-09-16T09:00:00Z'), endsAt: at('2039-09-16T22:00:00Z'),
    })
    const id = (created as { bookingId: string }).bookingId
    const ADMIN = '40000000-0000-0000-0000-000000000099'
    expect(await transition(ADMIN, id, 'rejected')).toEqual({ ok: true })
  })

  it('refuses expired to EVERY person, admin included — job only, no exception', async () => {
    const created = await requestBooking(JOAO, {
      providerId: HORIZONTE, resourceId: SALAO,
      startsAt: at('2039-09-17T09:00:00Z'), endsAt: at('2039-09-17T22:00:00Z'),
    })
    const id = (created as { bookingId: string }).bookingId
    const ADMIN = '40000000-0000-0000-0000-000000000099'
    expect(await transition(ADMIN, id, 'expired')).toEqual({ ok: false, reason: 'not_allowed' })
    expect(await transition(JOAO, id, 'expired')).toEqual({ ok: false, reason: 'not_allowed' })
    expect(await transition(OWNER, id, 'expired')).toEqual({ ok: false, reason: 'not_allowed' })
  })

  it('still lets the scheduled job expire it — the one legitimate path', async () => {
    const created = await requestBooking(JOAO, {
      providerId: HORIZONTE, resourceId: SALAO,
      startsAt: at('2039-09-18T09:00:00Z'), endsAt: at('2039-09-18T22:00:00Z'),
    })
    const id = (created as { bookingId: string }).bookingId
    await asSystem((c) =>
      c.query(`update bookings set expires_at = now() - interval '1 minute' where id = $1`, [id]),
    )
    expect(await expireStaleBookings()).toBeGreaterThanOrEqual(1)
    const status = await asSystem(async (c) => {
      const { rows } = await c.query<{ status: string }>(`select status from bookings where id = $1`, [id])
      return rows[0]!.status
    })
    expect(status).toBe('expired')
  })

  it('hides the booking from an unrelated supplier entirely — not_found, not not_allowed', async () => {
    // not_allowed is for a genuine party attempting the wrong role's
    // transition. A stranger to this booking is not a party at all, so
    // RLS filters the row out before the 0021 trigger ever runs — the
    // same not_found this file already asserts for other actors, kept
    // consistent rather than leaking a more specific error to a stranger.
    const created = await requestBooking(JOAO, {
      providerId: HORIZONTE, resourceId: SALAO,
      startsAt: at('2039-09-19T09:00:00Z'), endsAt: at('2039-09-19T22:00:00Z'),
    })
    const id = (created as { bookingId: string }).bookingId
    await transition(OWNER, id, 'accepted')
    await transition(OWNER, id, 'confirmed')
    const OTHER_OWNER = '40000000-0000-0000-0000-000000000002' // Quinta das Palmeiras' owner
    expect(await transition(OTHER_OWNER, id, 'no_show')).toEqual({ ok: false, reason: 'not_found' })
    // The owner is a party: its refusal is about the clock, not the row.
    // A no-show before the booking starts is refused (0069, slice 47b).
    expect(await transition(OWNER, id, 'no_show')).toEqual({ ok: false, reason: 'illegal_transition' })
  })
})

/**
 * The read side slice 08 needed: a client's own list, a supplier's list
 * for one business, and a single-booking detail both parties can open.
 * RLS (bookings_party_read) is what actually scopes these — these tests
 * assert the application layer surfaces it correctly, the same posture
 * as the rest of this file.
 */
describe('reading bookings', () => {
  it('lists a client\'s own bookings across every supplier, newest first', async () => {
    const { clientBookings } = await import('@/lib/booking')
    const a = await requestBooking(JOAO, {
      providerId: HORIZONTE, resourceId: SALAO,
      startsAt: at('2039-10-20T09:00:00Z'), endsAt: at('2039-10-20T22:00:00Z'),
    })
    const b = await requestBooking(JOAO, {
      providerId: HORIZONTE, resourceId: SALAO,
      startsAt: at('2039-10-21T09:00:00Z'), endsAt: at('2039-10-21T22:00:00Z'),
    })
    if (!a.ok || !b.ok) throw new Error('setup failed')

    const list = await clientBookings(JOAO)
    const ids = list.map((x) => x.id)
    expect(ids.indexOf(b.bookingId)).toBeLessThan(ids.indexOf(a.bookingId)) // newest first
    expect(list.every((x) => x.clientId === JOAO || x.clientId === null)).toBe(true)
  })

  it('does not leak into another client\'s list', async () => {
    const { clientBookings } = await import('@/lib/booking')
    const created = await requestBooking(JOAO, {
      providerId: HORIZONTE, resourceId: SALAO,
      startsAt: at('2039-10-22T09:00:00Z'), endsAt: at('2039-10-22T22:00:00Z'),
    })
    if (!created.ok) throw new Error('setup failed')
    const anasList = await clientBookings(ANA)
    expect(anasList.some((x) => x.id === created.bookingId)).toBe(false)
  })

  it('lists every booking for a supplier\'s business, requests first', async () => {
    const { providerBookings } = await import('@/lib/booking')
    const created = await requestBooking(JOAO, {
      providerId: HORIZONTE, resourceId: SALAO,
      startsAt: at('2039-10-23T09:00:00Z'), endsAt: at('2039-10-23T22:00:00Z'),
    })
    if (!created.ok) throw new Error('setup failed')

    const list = await providerBookings(OWNER, HORIZONTE)
    expect(list.some((x) => x.id === created.bookingId)).toBe(true)
    // 'requested' bookings sort first, ahead of already-decided ones.
    const firstRequestedIdx = list.findIndex((x) => x.status === 'requested')
    const firstOtherIdx = list.findIndex((x) => x.status !== 'requested')
    if (firstOtherIdx !== -1 && firstRequestedIdx !== -1) {
      expect(firstRequestedIdx).toBeLessThan(firstOtherIdx)
    }
  })

  it('refuses another supplier\'s business entirely', async () => {
    const { providerBookings } = await import('@/lib/booking')
    // OWNER does not own PALMEIRAS (owner ...002).
    const list = await providerBookings(OWNER, '50000000-0000-0000-0000-000000000002')
    expect(list).toHaveLength(0)
  })

  it('shows a full booking with its history to either party', async () => {
    const { bookingDetail } = await import('@/lib/booking')
    const created = await requestBooking(JOAO, {
      providerId: HORIZONTE, resourceId: SALAO,
      startsAt: at('2039-10-24T09:00:00Z'), endsAt: at('2039-10-24T22:00:00Z'),
      partySize: 80, notes: 'Aniversário de 30 anos',
    })
    if (!created.ok) throw new Error('setup failed')
    await transition(OWNER, created.bookingId, 'accepted')

    const asClient = await bookingDetail(JOAO, created.bookingId)
    const asSupplier = await bookingDetail(OWNER, created.bookingId)
    expect(asClient?.notes).toBe('Aniversário de 30 anos')
    expect(asClient?.partySize).toBe(80)
    expect(asSupplier?.history.map((h) => h.toStatus)).toEqual(['requested', 'accepted'])
  })

  it('returns null for a booking that is not this actor\'s to see', async () => {
    const { bookingDetail } = await import('@/lib/booking')
    const created = await requestBooking(JOAO, {
      providerId: HORIZONTE, resourceId: SALAO,
      startsAt: at('2039-10-25T09:00:00Z'), endsAt: at('2039-10-25T22:00:00Z'),
    })
    if (!created.ok) throw new Error('setup failed')
    const stranger = '40000000-0000-0000-0000-000000000002' // Quinta das Palmeiras' owner
    expect(await bookingDetail(stranger, created.bookingId)).toBeNull()
  })
})

describe('integrity guards (0031)', () => {
  const PALMEIRAS = '50000000-0000-0000-0000-000000000002'
  const JARDIM = '60000000-0000-0000-0000-000000000002'
  const COBERTA = '60000000-0000-0000-0000-000000000003'
  const PALMEIRAS_OWNER = '40000000-0000-0000-0000-000000000002'

  it('refuses a supplier booking their own listing', async () => {
    const result = await requestBooking(OWNER, {
      providerId: HORIZONTE, resourceId: SALAO,
      startsAt: at('2039-05-01T09:00:00Z'), endsAt: at('2039-05-01T22:00:00Z'),
    })
    expect(result).toEqual({ ok: false, reason: 'not_allowed' })
  })

  it('refuses a request for a date that has passed', async () => {
    const result = await requestBooking(JOAO, {
      providerId: HORIZONTE, resourceId: SALAO,
      startsAt: at('2025-05-01T09:00:00Z'), endsAt: at('2025-05-01T22:00:00Z'),
    })
    expect(result).toEqual({ ok: false, reason: 'not_allowed' })
  })

  it('ignores a client-supplied policy snapshot and total', async () => {
    const id = await asUser(JOAO, async (c) => {
      const { rows } = await c.query<{ id: string }>(
        `insert into bookings (provider_id, client_id, resource_id, status, starts_at, ends_at, policy_snapshot, total_minor)
         values ($1, $2, $3, 'requested', '2039-06-01 09:00+01', '2039-06-01 22:00+01',
                 '{"name":"tudo devolvido","tiers":[{"days_before":0,"refund_pct":100}]}', 1)
         returning id`,
        [HORIZONTE, JOAO, SALAO],
      )
      return rows[0]!.id
    })
    const row = await asSystem(async (c) =>
      (await c.query(`select policy_snapshot->>'name' as name, total_minor from bookings where id = $1`, [id])).rows[0])
    expect(row.name).not.toBe('tudo devolvido')
    expect(row.total_minor).toBeNull()
  })

  it('refuses a party rewriting the dates or terms of a booking', async () => {
    const created = await requestBooking(JOAO, {
      providerId: HORIZONTE, resourceId: SALAO,
      startsAt: at('2039-07-01T09:00:00Z'), endsAt: at('2039-07-01T22:00:00Z'),
    })
    const id = (created as { bookingId: string }).bookingId
    await expect(asUser(JOAO, (c) =>
      c.query(`update bookings set starts_at = starts_at + interval '1 day' where id = $1`, [id]),
    )).rejects.toMatchObject({ code: '42501' })
    await expect(asUser(OWNER, (c) =>
      c.query(`update bookings set policy_snapshot = null where id = $1`, [id]),
    )).rejects.toMatchObject({ code: '42501' })
  })

  it('lets a multi-room venue block one room while another is held (trigger order)', async () => {
    await asSystem((c) => c.query(
      `insert into bookings (provider_id, client_id, resource_id, status, starts_at, ends_at)
       values ($1, $2, $3, 'confirmed', '2039-08-01 10:00+01', '2039-08-01 23:00+01')`,
      [PALMEIRAS, ANA, JARDIM],
    ))
    const block = await blockDate(PALMEIRAS_OWNER, {
      providerId: PALMEIRAS, resourceId: COBERTA,
      startsAt: at('2039-08-01T09:00:00Z'), endsAt: at('2039-08-01T22:00:00Z'),
    })
    expect(block.ok).toBe(true)
  })

  it('completes confirmed bookings a day after they end', async () => {
    // An hour on a random past day, at least a year back: "the last three
    // days" collided with the seed's fixed booking on 15 December 2026
    // whenever the suite ran from 16 to 18 December, and a fixed day would
    // collide with an earlier run's row (bookings are undeletable).
    const id = await asSystem(async (c) => (await c.query<{ id: string }>(
      `with t as (select date_trunc('hour', now()) - make_interval(days => 400 + floor(random() * 3000)::int) as at)
       insert into bookings (provider_id, client_id, resource_id, status, starts_at, ends_at)
       select $1, $2, $3, 'confirmed', at, at + interval '1 hour' from t returning id`,
      [HORIZONTE, JOAO, SALAO],
    )).rows[0]!.id)
    expect(await completePastBookings()).toBeGreaterThanOrEqual(1)
    const status = await asSystem(async (c) =>
      (await c.query(`select status from bookings where id = $1`, [id])).rows[0].status)
    expect(status).toBe('completed')
  })

  it('does not release a date while a payment proof is under review', async () => {
    const created = await requestBooking(JOAO, {
      providerId: HORIZONTE, resourceId: SALAO,
      startsAt: at('2039-10-01T09:00:00Z'), endsAt: at('2039-10-01T22:00:00Z'),
    })
    const id = (created as { bookingId: string }).bookingId
    expect(await transition(OWNER, id, 'accepted')).toEqual({ ok: true })
    expect(await transition(OWNER, id, 'awaiting_payment', { totalMinor: 180000000n })).toEqual({ ok: true })

    await asSystem((c) => c.query(
      `insert into payments (booking_id, provider_key, amount_minor, status) values ($1, 'manual_proof', 5000000, 'submitted')`, [id],
    ))
    const held = await asSystem(async (c) =>
      (await c.query(`select expires_at > now() + interval '60 hours' as held from bookings where id = $1`, [id])).rows[0].held)
    expect(held).toBe(true)

    // Even if the hold lapses, the sweep leaves it alone while the proof is pending.
    await asSystem((c) => c.query(`update bookings set expires_at = now() - interval '1 minute' where id = $1`, [id]))
    await expireStaleBookings()
    const status = await asSystem(async (c) =>
      (await c.query(`select status from bookings where id = $1`, [id])).rows[0].status)
    expect(status).toBe('awaiting_payment')
  })
})

describe('the two sides can reach each other (0034)', () => {
  const OTHER_OWNER = '40000000-0000-0000-0000-000000000002'
  const ADMIN = '40000000-0000-0000-0000-000000000099'
  const request = (d: string) => requestBooking(JOAO, {
    providerId: HORIZONTE, resourceId: SALAO,
    startsAt: at(`${d}T09:00:00Z`), endsAt: at(`${d}T22:00:00Z`),
    clientPhone: '+244923000111',
  })
  const idOf = (r: unknown) => (r as { bookingId: string }).bookingId
  const joaoProfile = () => asSystem(async (c) =>
    (await c.query(`select full_name, email, phone from profiles where id = $1`, [JOAO])).rows[0])

  it('saves the phone the client gave to their profile, in the same request', async () => {
    await asSystem((c) => c.query(`update profiles set phone = null where id = $1`, [JOAO]))
    expect((await request('2039-11-01')).ok).toBe(true)
    expect((await joaoProfile()).phone).toBe('+244923000111')
  })

  it('shows the supplier the client\'s name on a request, but not how to reach them', async () => {
    const id = idOf(await request('2039-11-02'))
    const seen = await bookingDetail(OWNER, id)
    expect(seen?.clientName).toBe((await joaoProfile()).full_name)
    expect(seen?.clientEmail).toBeNull()
    expect(seen?.clientPhone).toBeNull()
    expect(seen?.contactShared).toBe(false)
    const listed = (await providerBookings(OWNER, HORIZONTE)).find((b) => b.id === id)
    expect(listed?.clientName).toBe((await joaoProfile()).full_name)
    expect(listed?.clientEmail).toBeNull()
  })

  it('shows email and phone once the supplier has accepted — and keeps them after', async () => {
    const id = idOf(await request('2039-11-03'))
    await transition(OWNER, id, 'accepted')
    let seen = await bookingDetail(OWNER, id)
    expect(seen?.contactShared).toBe(true)
    expect(seen?.clientPhone).toBe('+244923000111')
    expect(seen?.clientEmail).toBe((await joaoProfile()).email)
    // A client cancelling afterwards does not make the history disappear.
    await transition(JOAO, id, 'cancelled_client')
    seen = await bookingDetail(OWNER, id)
    expect(seen?.clientPhone).toBe('+244923000111')
  })

  it('never shares contact for a request the supplier only ever rejected', async () => {
    const id = idOf(await request('2039-11-04'))
    await transition(OWNER, id, 'rejected')
    const seen = await bookingDetail(OWNER, id)
    expect(seen?.clientPhone).toBeNull()
    expect(seen?.clientEmail).toBeNull()
  })

  it('answers nothing to an unrelated supplier, a visitor calling it directly, or a stranger', async () => {
    const id = idOf(await request('2039-11-05'))
    await transition(OWNER, id, 'accepted')
    const rows = await asUser(OTHER_OWNER, async (c) =>
      (await c.query(`select * from booking_client_contact($1)`, [id])).rows)
    expect(rows).toHaveLength(0)
    const { asVisitor } = await import('@/lib/db')
    await expect(asVisitor((c) => c.query(`select * from booking_client_contact($1)`, [id])))
      .rejects.toMatchObject({ code: '42501' })
  })

  it('lets an administrator see it, for support', async () => {
    const id = idOf(await request('2039-11-06'))
    await transition(OWNER, id, 'accepted')
    const seen = await bookingDetail(ADMIN, id)
    expect(seen?.clientPhone).toBe('+244923000111')
  })

  it('gives the client the supplier\'s own published numbers', async () => {
    const id = idOf(await request('2039-11-07'))
    const seen = await bookingDetail(JOAO, id)
    const published = await asSystem(async (c) =>
      (await c.query(`select phone, whatsapp from providers where id = $1`, [HORIZONTE])).rows[0])
    expect(seen?.providerPhone).toBe(published.phone)
    expect(seen?.providerWhatsapp).toBe(published.whatsapp)
    expect(seen?.clientPhone).toBe('+244923000111')   // their own
  })
})

describe('a taken date releases its competitors (0033)', () => {
  const day = (d: string) => ({
    providerId: HORIZONTE, resourceId: SALAO,
    startsAt: at(`${d}T09:00:00Z`), endsAt: at(`${d}T22:00:00Z`),
  })
  const statusOf = (id: string) => asSystem(async (c) => {
    const { rows } = await c.query<{ status: string }>(`select status from bookings where id = $1`, [id])
    return rows[0]!.status
  })
  const idOf = (r: unknown) => (r as { bookingId: string }).bookingId

  it('closes every overlapping request and acceptance when one starts to hold the date', async () => {
    const winner = idOf(await requestBooking(JOAO, day('2039-10-01')))
    const accepted = idOf(await requestBooking(ANA, day('2039-10-01')))
    const pending = idOf(await requestBooking(ANA, { ...day('2039-10-01'), startsAt: at('2039-10-01T18:00:00Z') }))
    const otherDay = idOf(await requestBooking(ANA, day('2039-10-02')))

    await transition(OWNER, winner, 'accepted')
    await transition(OWNER, accepted, 'accepted')
    expect(await transition(OWNER, winner, 'awaiting_payment', { totalMinor: 180000000n })).toEqual({ ok: true })

    expect(await statusOf(accepted)).toBe('unavailable')
    expect(await statusOf(pending)).toBe('unavailable')
    expect(await statusOf(otherDay)).toBe('requested')   // a different date is untouched
    expect(await statusOf(winner)).toBe('awaiting_payment')
  })

  it('tells the displaced client, with the date and the supplier\'s zone for a new search', async () => {
    const winner = idOf(await requestBooking(JOAO, day('2039-10-05')))
    const loser = idOf(await requestBooking(ANA, day('2039-10-05')))
    await transition(OWNER, winner, 'accepted')
    await transition(OWNER, winner, 'confirmed')

    const mail = await asSystem(async (c) => {
      const { rows } = await c.query<{ kind: string; recipient_id: string; context: Record<string, string> }>(
        `select kind, recipient_id, context from notification_outbox
          where kind = 'booking_unavailable' and context->>'booking_id' = $1`, [loser])
      return rows
    })
    expect(mail).toHaveLength(1)
    expect(mail[0]!.recipient_id).toBe(ANA)
    expect(mail[0]!.context.location_id).toBeTruthy()
    expect(mail[0]!.context.category_id).toBeTruthy()
  })

  it('releases them when the supplier blocks the date for an off-platform booking, too', async () => {
    const pending = idOf(await requestBooking(ANA, day('2039-10-08')))
    expect((await blockDate(OWNER, { ...day('2039-10-08') })).ok).toBe(true)
    expect(await statusOf(pending)).toBe('unavailable')
  })

  it('refuses to accept a request for a date that is already held', async () => {
    const pending = idOf(await requestBooking(ANA, day('2039-10-10')))
    expect((await blockDate(OWNER, { ...day('2039-10-10') })).ok).toBe(true)
    // Released already; and a request that slipped in after the hold
    // (the courtesy check racing) cannot become a second "aceite".
    expect(await statusOf(pending)).toBe('unavailable')
    const late = await asSystem(async (c) => {
      const { rows } = await c.query<{ id: string }>(
        `insert into bookings (provider_id, client_id, resource_id, status, starts_at, ends_at)
         values ($1, $2, $3, 'requested', '2039-10-10T10:00:00Z', '2039-10-10T12:00:00Z') returning id`,
        [HORIZONTE, JOAO, SALAO])
      return rows[0]!.id
    })
    expect(await transition(OWNER, late, 'accepted')).toEqual({ ok: false, reason: 'slot_taken' })
  })

  it('lets nobody set it by hand — client, supplier or admin', async () => {
    const id = idOf(await requestBooking(ANA, day('2039-10-12')))
    const ADMIN = '40000000-0000-0000-0000-000000000099'
    for (const actor of [ANA, OWNER, ADMIN]) {
      expect(await transition(actor, id, 'unavailable')).toEqual({ ok: false, reason: 'not_allowed' })
    }
    expect(await statusOf(id)).toBe('requested')
  })

  it('gives the client\'s booking page the supplier\'s zone and category for the same-day search', async () => {
    // Regression: 0033's fields were first added to the supplier list query
    // instead of the booking detail, so the link read zona=undefined.
    const id = idOf(await requestBooking(ANA, day('2039-10-16')))
    const seen = await bookingDetail(ANA, id)
    const p = await asSystem(async (c) =>
      (await c.query(`select category_id, location_id from providers where id = $1`, [HORIZONTE])).rows[0])
    expect(seen?.providerCategoryId).toBe(p.category_id)
    expect(seen?.providerLocationId).toBe(p.location_id)
  })

  it('is terminal: nothing moves a released request again', async () => {
    const winner = idOf(await requestBooking(JOAO, day('2039-10-14')))
    const loser = idOf(await requestBooking(ANA, day('2039-10-14')))
    await transition(OWNER, winner, 'accepted')
    await transition(OWNER, winner, 'confirmed')
    expect(await transition(OWNER, loser, 'accepted')).toEqual({ ok: false, reason: 'illegal_transition' })
    expect(await transition(ANA, loser, 'cancelled_client')).toEqual({ ok: false, reason: 'illegal_transition' })
  })
})

describe('payment terms (0035)', () => {
  const ADMIN = '40000000-0000-0000-0000-000000000099'
  const accepted = async (d: string) => {
    const r = await requestBooking(JOAO, {
      providerId: HORIZONTE, resourceId: SALAO,
      startsAt: at(`${d}T09:00:00Z`), endsAt: at(`${d}T22:00:00Z`),
    })
    const id = (r as { bookingId: string }).bookingId
    await transition(OWNER, id, 'accepted')
    return id
  }
  const terms = (id: string) => asSystem(async (c) =>
    (await c.query(`select status, total_minor, deposit_minor, payment_instructions from bookings where id = $1`, [id])).rows[0])

  it('lets the supplier set total, sinal and instructions when asking for payment', async () => {
    const id = await accepted('2040-01-10')
    expect(await transition(OWNER, id, 'awaiting_payment', {
      totalMinor: 180000000n, depositMinor: 54000000n, instructions: '  IBAN AO06 0000 ...  ',
    })).toEqual({ ok: true })
    expect(await terms(id)).toEqual({
      status: 'awaiting_payment', total_minor: '180000000', deposit_minor: '54000000',
      payment_instructions: 'IBAN AO06 0000 ...',
    })
    const seen = await bookingDetail(JOAO, id)
    expect(seen?.depositMinor).toBe('54000000')
    expect(seen?.paymentInstructions).toBe('IBAN AO06 0000 ...')
  })

  it('refuses "aguarda pagamento" without a total', async () => {
    const id = await accepted('2040-01-11')
    expect(await transition(OWNER, id, 'awaiting_payment')).toEqual({ ok: false, reason: 'terms_required' })
    expect((await terms(id)).status).toBe('accepted')
  })

  it('refuses a sinal larger than the total', async () => {
    const id = await accepted('2040-01-12')
    expect(await transition(OWNER, id, 'awaiting_payment', { totalMinor: 100n, depositMinor: 101n }))
      .toEqual({ ok: false, reason: 'invalid_terms' })
  })

  it('freezes the terms once set — for the supplier and the client alike', async () => {
    const id = await accepted('2040-01-13')
    await transition(OWNER, id, 'awaiting_payment', { totalMinor: 180000000n, depositMinor: 50000000n })
    for (const actor of [OWNER, JOAO]) {
      await expect(asUser(actor, (c) =>
        c.query(`update bookings set total_minor = 1, deposit_minor = 1 where id = $1`, [id])))
        .rejects.toMatchObject({ code: '42501' })
    }
    // Confirming does not reopen them either.
    expect(await transition(OWNER, id, 'confirmed', { totalMinor: 1n })).toEqual({ ok: false, reason: 'not_allowed' })
    expect((await terms(id)).total_minor).toBe('180000000')
  })

  it('never lets a supplier set terms outside the asking moment', async () => {
    const id = await accepted('2040-01-14')
    await expect(asUser(OWNER, (c) =>
      c.query(`update bookings set total_minor = 5 where id = $1`, [id])))
      .rejects.toMatchObject({ code: '42501' })
  })

  it('still lets an administrator correct them, for support', async () => {
    const id = await accepted('2040-01-15')
    await transition(OWNER, id, 'awaiting_payment', { totalMinor: 180000000n })
    await asUser(ADMIN, (c) => c.query(`update bookings set total_minor = 170000000 where id = $1`, [id]))
    expect((await terms(id)).total_minor).toBe('170000000')
  })

  it('puts the amounts and instructions in the client\'s email', async () => {
    const id = await accepted('2040-01-16')
    await transition(OWNER, id, 'awaiting_payment', {
      totalMinor: 180000000n, depositMinor: 54000000n, instructions: 'Multicaixa Express 923 000 000',
    })
    const ctx = await asSystem(async (c) => (await c.query(
      `select context from notification_outbox where kind = 'booking_awaiting_payment' and context->>'booking_id' = $1`, [id],
    )).rows[0]?.context)
    expect(String(ctx.total_minor)).toBe('180000000')
    expect(String(ctx.deposit_minor)).toBe('54000000')
    expect(ctx.payment_instructions).toBe('Multicaixa Express 923 000 000')
  })
})

describe('example profiles (0041)', () => {
  const flag = (on: boolean) => asSystem((c) => c.query(`update providers set is_demo = $2 where id = $1`, [HORIZONTE, on]))

  it('refuses a booking request for an example profile, in the database', async () => {
    await flag(true)
    try {
      expect(await requestBooking(JOAO, {
        providerId: HORIZONTE, resourceId: SALAO,
        startsAt: at('2040-06-01T09:00:00Z'), endsAt: at('2040-06-01T22:00:00Z'),
      })).toEqual({ ok: false, reason: 'not_allowed' })
    } finally {
      await flag(false)
    }
  })

  it('labels it, and never shows it as verified', async () => {
    const { getProvider } = await import('@/lib/provider')
    const { search } = await import('@/lib/search')
    await flag(true)
    try {
      const p = await getProvider('salao-horizonte-talatona')
      expect(p?.isDemo).toBe(true)
      expect(p?.verifiedAt).toBeNull()
      const hit = (await search({ limit: 50 })).hits.find((h) => h.id === HORIZONTE)
      expect(hit?.isDemo).toBe(true)
    } finally {
      await flag(false)
    }
  })

  it('sorts examples after every real supplier, without repeating or skipping across pages', async () => {
    const { search } = await import('@/lib/search')
    const all = (await search({ limit: 50 })).hits.map((h) => h.id)
    await flag(true)
    try {
      const seen: Array<{ id: string; isDemo: boolean }> = []
      let cursor
      do {
        const page = await search({ limit: 2, cursor })
        seen.push(...page.hits.map((h) => ({ id: h.id, isDemo: h.isDemo })))
        cursor = page.nextCursor ?? undefined
      } while (cursor)
      expect(seen.map((h) => h.id).sort()).toEqual([...all].sort())
      expect(new Set(seen.map((h) => h.id)).size).toBe(seen.length)
      expect(seen.at(-1)).toEqual({ id: HORIZONTE, isDemo: true })
    } finally {
      await flag(false)
    }
  })

  it('never matches it to a quote request', async () => {
    await flag(true)
    try {
      const matched = await asSystem(async (c) => (await c.query<{ ok: boolean }>(
        `select bool_or(quote_request_open_and_matches(qr.id, $1)) as ok from quote_requests qr`, [HORIZONTE])).rows[0]!.ok)
      expect(matched ?? false).toBe(false)
    } finally {
      await flag(false)
    }
  })
})

// Slice 43c, P1: the overview of several businesses counts the requests to
// answer and the nearest deadline, for the owner only.
describe('requests to answer, per business', () => {
  it('counts the owner\'s requests with the earliest expires_at; nobody else sees them', async () => {
    const { pendingRequestsByProvider } = await import('@/lib/painel')
    const first = await requestBooking(JOAO, {
      providerId: HORIZONTE, resourceId: SALAO,
      startsAt: at('2038-03-10T09:00:00Z'), endsAt: at('2038-03-10T22:00:00Z'),
    })
    const second = await requestBooking(ANA, {
      providerId: HORIZONTE, resourceId: SALAO,
      startsAt: at('2038-03-11T09:00:00Z'), endsAt: at('2038-03-11T22:00:00Z'),
    })
    expect(first.ok && second.ok).toBe(true)
    // Make the second one the more urgent, so "nearest" is not "first made".
    const soon = await asSystem(async (c) => {
      const { rows } = await c.query<{ expires_at: Date }>(
        `update bookings set expires_at = now() + interval '3 hours' where id = $1 returning expires_at`,
        [(second as { bookingId: string }).bookingId])
      return rows[0]!.expires_at
    })

    const mine = await pendingRequestsByProvider(OWNER)
    expect(mine.get(HORIZONTE)).toEqual({ count: 2, nextDeadline: new Date(soon).toISOString() })
    // A client owns no business: an empty overview, not someone else's.
    expect((await pendingRequestsByProvider(JOAO)).size).toBe(0)
    // The owner of another business sees only theirs.
    expect((await pendingRequestsByProvider('40000000-0000-0000-0000-000000000002')).has(HORIZONTE)).toBe(false)
  })
})
