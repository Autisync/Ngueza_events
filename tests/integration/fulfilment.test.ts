import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { asSystem, asUser } from '@/lib/db'
import { requestBooking, transition } from '@/lib/booking'

/**
 * Slice 56 — each offering decides how it is booked (0053). The database
 * names every refusal; the app turns each name into its own reason.
 * Runs on the seeded demo venue Salão Horizonte, with a photography
 * service an administrator set to "por horário", one at a time.
 */

const HORIZONTE = '50000000-0000-0000-0000-000000000001'
const OWNER = '40000000-0000-0000-0000-000000000001'
const ANA = '40000000-0000-0000-0000-000000000090'
const PHOTOS = '70000000-0000-0000-0000-0000000005a6'
const CATEGORY = '20000000-0000-0000-0000-000000000024'      // fotografia
const DAY = new Date(Date.now() + 60 * 86400_000)
const window = (h1: number, h2: number) => ({
  startsAt: new Date(DAY.getTime() + h1 * 3600_000), endsAt: new Date(DAY.getTime() + h2 * 3600_000),
})

/**
 * booking_events is append-only, so the bookings stay; cancelling them
 * frees the slot and retiring the service keeps it out of other tests.
 */
async function cleanup() {
  await asSystem(async (c) => {
    await c.query(`update bookings set status = 'cancelled_client'
                    where service_id = $1 and status in ('requested', 'accepted', 'awaiting_payment')`, [PHOTOS])
    await c.query(`update services set is_active = false where id = $1`, [PHOTOS])
  })
}

beforeAll(async () => {
  await asSystem(async (c) => {
    await c.query(
      `insert into services (id, provider_id, category_id, name, price_mode, price_minor, price_unit,
                             fulfilment_model, concurrency_limit, is_active)
       values ($1, $2, $3, 'Fotografia do evento (teste)', 'exact', 30000000, 'event', 'capacity_slot', 1, true)
       on conflict (id) do update set fulfilment_model = 'capacity_slot', concurrency_limit = 1, is_active = true`,
      [PHOTOS, HORIZONTE, CATEGORY],
    )
  })
})
afterAll(cleanup)

describe('per-offering refusals', () => {
  it('says "full" for a time slot at capacity, not "date taken"', async () => {
    const a = await requestBooking(ANA, { providerId: HORIZONTE, serviceId: PHOTOS, ...window(10, 12) })
    const b = await requestBooking(ANA, { providerId: HORIZONTE, serviceId: PHOTOS, ...window(11, 13) })
    if (!a.ok || !b.ok) throw new Error(`setup failed: ${JSON.stringify([a, b])}`)
    // Requests hold nothing; the first one the supplier asks payment for holds the slot.
    expect(await transition(OWNER, a.bookingId, 'accepted')).toEqual({ ok: true })
    expect(await transition(OWNER, b.bookingId, 'accepted')).toEqual({ ok: true })
    expect(await transition(OWNER, a.bookingId, 'awaiting_payment', { totalMinor: 30000000n })).toEqual({ ok: true })
    expect(await transition(OWNER, b.bookingId, 'awaiting_payment', { totalMinor: 30000000n }))
      .toEqual({ ok: false, reason: 'capacity_full' })
  })

  it('refuses a whole-date offering booked without a space, by name', async () => {
    const room = await asSystem(async (c) => {
      const { rows } = await c.query<{ id: string }>(
        `select id from services where provider_id = $1 and fulfilment_model = 'exclusive_slot' and is_active limit 1`,
        [HORIZONTE])
      return rows[0]!.id
    })
    expect(await requestBooking(ANA, { providerId: HORIZONTE, serviceId: room, ...window(14, 16) }))
      .toEqual({ ok: false, reason: 'invalid_space' })
  })

  it('refuses another supplier\'s offering, by name', async () => {
    const foreign = await asSystem(async (c) => {
      const { rows } = await c.query<{ id: string }>(
        `select id from services where provider_id <> $1 and is_active limit 1`, [HORIZONTE])
      return rows[0]!.id
    })
    expect(await requestBooking(ANA, { providerId: HORIZONTE, serviceId: foreign, ...window(14, 16) }))
      .toEqual({ ok: false, reason: 'invalid_service' })
  })

  it('does not let the supplier change how the offering is booked', async () => {
    const changed = await asUser(OWNER, (c) =>
      c.query(`update services set concurrency_limit = 50 where id = $1`, [PHOTOS]),
    ).then(() => 'changed', (e: { code?: string }) => e.code)
    expect(changed).toBe('42501')
  })
})
