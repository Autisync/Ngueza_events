import { readFile, rm } from 'node:fs/promises'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { asSystem, asUser } from '@/lib/db'
import { claimAndSend } from '@/lib/notifications'
import { blockDate, requestBooking, transition } from '@/lib/booking'
import { freeDays, freeSlots, publicOpeningHours } from '@/lib/appointments'
import { todayInLuanda } from '@/lib/safe'
import { signedUp } from './signup-fixtures'

/**
 * Slice 59b (0078), as the people it runs for: a visitor reading free days
 * and times; a client asking for a time, refused by name; the parceiro
 * holding one, marking occupied time, and another parceiro who may not;
 * an administrator, who is not held to the request rules. Its own
 * parceiro (a barbearia with no space), published only while this file
 * runs, open every day 08:00–18:00 Luanda time so no weekday matters.
 */

const ADMIN = '40000000-0000-0000-0000-000000000099'
const ANA = '40000000-0000-0000-0000-000000000090'
const BETO = '40000000-0000-0000-0000-000000000091'
// A seeded parceiro's account no other integration file uses (see
// schedule.test.ts for why not a new account).
const OWNER = '40000000-0000-0000-0000-000000000003'
const OTHER = '40000000-0000-0000-0000-000000000002'
const SLUG = 'barbearia-59b'

let provider = ''
let cut = ''         // «Corte de cabelo», 30 min, one chair
let beard = ''       // «Barba», 20 min, a 10 min buffer, every 10 min, one chair
let homeCut = ''     // «Corte ao domicílio», at the client's home
let legacy = ''      // «Pacote noivo», a time slot without a duration

const addDays = (ymd: string, n: number) => {
  const [y, m, d] = ymd.split('-').map(Number) as [number, number, number]
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10)
}
// Days far enough ahead that no other run of this file meets them.
const TODAY = todayInLuanda()
const DAY = addDays(TODAY, 20)
const DAY2 = addDays(TODAY, 21)
const DAY3 = addDays(TODAY, 22)
/** A Luanda wall-clock time (UTC+1, no summer time) on a day. */
const at = (day: string, hhmm: string) => new Date(`${day}T${hhmm}:00+01:00`)
const iso = (day: string, hhmm: string) => at(day, hhmm).toISOString()

const cleanup = () => asSystem(async (c) => {
  await c.query(`update bookings set status = 'cancelled_client'
                  where provider_id = $1 and status in ('requested', 'accepted', 'awaiting_payment')`, [provider])
  // Occupied time stays: a block has no client, so nothing may move it
  // (bookings_client_required, 0006). It stays with this run's offerings,
  // which the next run retires.
  await c.query(`delete from provider_time_off where provider_id = $1`, [provider])
  await c.query(`update providers set is_published = false where id = $1`, [provider])
})

beforeAll(async () => {
  await asSystem(async (c) => {
    await signedUp(c, OWNER)
    const existing = await c.query<{ id: string; category_id: string }>(
      `select id, category_id from providers where slug = $1`, [SLUG])
    let category: string
    if (existing.rows[0]) {
      provider = existing.rows[0].id
      category = existing.rows[0].category_id
    } else {
      category = (await c.query<{ id: string }>(
        `select c.id from assignable_categories a join categories c using (id)
          where c.default_supplier_type = 'service' order by c.slug limit 1`)).rows[0]!.id
      const location = await c.query<{ id: string }>(`select id from locations order by slug limit 1`)
      provider = (await c.query<{ id: string }>(
        `insert into providers (owner_id, supplier_type, slug, name, category_id, location_id, verification_status,
                                is_published, concurrency_limit)
         values ($1, 'service', $2, 'Barbearia 59b', $3, $4, 'verified', false, 1000) returning id`,
        [OWNER, SLUG, category, location.rows[0]!.id])).rows[0]!.id
    }
    await cleanup()
    // Fresh offerings each run: the bookings of an earlier run stay with
    // the retired ones.
    await c.query(`update services set is_active = false where provider_id = $1`, [provider])
    const offering = async (name: string, terms: string, values: unknown[]) => (await c.query<{ id: string }>(
      `insert into services (provider_id, category_id, name, price_mode, price_minor, fulfilment_model,
                             concurrency_limit, ${terms})
       values ($1, $2, $3, 'exact', 500000, 'capacity_slot', 1, ${values.map((_, i) => `$${i + 4}`).join(', ')})
       returning id`, [provider, category, name, ...values])).rows[0]!.id
    cut = await offering('Corte de cabelo', 'duration_minutes, service_place', [30, 'at_provider'])
    beard = await offering('Barba', 'duration_minutes, buffer_minutes, slot_step_minutes', [20, 10, 10])
    homeCut = await offering('Corte ao domicílio', 'duration_minutes, service_place', [45, 'at_client'])
    legacy = await offering('Pacote noivo', 'service_place', ['at_provider'])
    await c.query(`delete from provider_working_hours where provider_id = $1`, [provider])
    await c.query(
      `insert into provider_working_hours (provider_id, weekday, opens, closes)
       select $1, d, '08:00', '18:00' from generate_series(1, 7) d`, [provider])
    await c.query(`update providers set is_published = true where id = $1`, [provider])
  })
})
afterAll(cleanup)

describe('free days and times, for anyone', () => {
  it('a visitor reads the week, the free days and the free times on the step', async () => {
    const hours = await publicOpeningHours(provider)
    expect(hours).toHaveLength(7)
    expect(hours[0]).toEqual({ serviceId: null, weekday: 1, opens: '08:00', closes: '18:00' })

    const days = await freeDays(cut, DAY, 3)
    expect(days.ok && [...days.days].sort()).toEqual([DAY, DAY2, DAY3])

    const slots = await freeSlots(cut, DAY)
    expect(slots).toHaveLength(20)     // 08:00 … 17:30, every 30 minutes
    expect(slots[0]).toBe(iso(DAY, '08:00'))
    expect(slots.at(-1)).toBe(iso(DAY, '17:30'))
  })

  it('answers nothing for a day past the horizon, or for an offering that is not an appointment', async () => {
    expect(await freeSlots(cut, addDays(TODAY, 61))).toEqual([])
    expect(await freeSlots(legacy, DAY)).toEqual([])
    const none = await freeDays(legacy, DAY, 3)
    expect(none.ok && none.days.size).toBe(0)
  })
})

describe('a client asks for a time', () => {
  it('sends a start; the database derives the end and caps the answer at the start', async () => {
    const tomorrow = addDays(TODAY, 1)
    const r = await requestBooking(ANA, {
      providerId: provider, serviceId: cut, startsAt: at(tomorrow, '10:00'), endsAt: null,
    })
    if (!r.ok) throw new Error(JSON.stringify(r))
    const row = await asUser(ANA, async (c) => (await c.query<{ ends_at: Date; expires_at: Date; appointment: boolean }>(
      `select ends_at, expires_at, appointment from bookings where id = $1`, [r.bookingId])).rows[0]!)
    expect(row.appointment).toBe(true)
    expect(row.ends_at.toISOString()).toBe(iso(tomorrow, '10:30'))
    expect(row.expires_at.getTime()).toBeLessThanOrEqual(at(tomorrow, '10:00').getTime())
  })

  it('is refused by name: outside the hours, time off, too close, an odd minute, a home visit', async () => {
    const ask = (serviceId: string, startsAt: Date) =>
      requestBooking(BETO, { providerId: provider, serviceId, startsAt, endsAt: null })
    expect(await ask(cut, at(DAY, '17:45'))).toEqual({ ok: false, reason: 'outside_hours' })
    expect(await ask(cut, at(DAY, '07:30'))).toEqual({ ok: false, reason: 'outside_hours' })
    expect(await ask(cut, at(DAY, '10:03'))).toEqual({ ok: false, reason: 'invalid' })
    const soon = new Date(Math.ceil((Date.now() + 10 * 60_000) / 300_000) * 300_000)
    expect(await ask(cut, soon)).toEqual({ ok: false, reason: 'notice' })
    expect(await ask(homeCut, at(DAY, '10:00'))).toEqual({ ok: false, reason: 'address_required' })

    await asSystem((c) => c.query(
      `insert into provider_time_off (provider_id, starts_at, ends_at) values ($1, $2, $3)`,
      [provider, iso(DAY3, '00:00'), iso(addDays(DAY3, 1), '00:00')]))
    expect(await ask(cut, at(DAY3, '10:00'))).toEqual({ ok: false, reason: 'time_off' })
    expect(await freeSlots(cut, DAY3)).toEqual([])
    const days = await freeDays(cut, DAY, 3)
    expect(days.ok && days.days.has(DAY3)).toBe(false)
  })

  it('is told «full» when the chair is held, and the time stops being offered', async () => {
    const first = await requestBooking(ANA, { providerId: provider, serviceId: cut, startsAt: at(DAY, '11:00'), endsAt: null })
    if (!first.ok) throw new Error(JSON.stringify(first))
    expect(await transition(OWNER, first.bookingId, 'accepted')).toEqual({ ok: true })
    expect(await transition(OWNER, first.bookingId, 'awaiting_payment', { totalMinor: 500000n })).toEqual({ ok: true })

    expect(await requestBooking(BETO, { providerId: provider, serviceId: cut, startsAt: at(DAY, '11:00'), endsAt: null }))
      .toEqual({ ok: false, reason: 'capacity_full' })
    const slots = await freeSlots(cut, DAY)
    expect(slots).not.toContain(iso(DAY, '11:00'))
    expect(slots).toContain(iso(DAY, '10:30'))
    expect(slots).toContain(iso(DAY, '11:30'))
  })

  it('counts the buffer: a beard at 14:00 keeps the chair until 14:30', async () => {
    const held = await requestBooking(ANA, { providerId: provider, serviceId: beard, startsAt: at(DAY2, '14:00'), endsAt: null })
    if (!held.ok) throw new Error(JSON.stringify(held))
    expect(await transition(OWNER, held.bookingId, 'accepted')).toEqual({ ok: true })
    expect(await transition(OWNER, held.bookingId, 'awaiting_payment', { totalMinor: 500000n })).toEqual({ ok: true })
    const slots = await freeSlots(beard, DAY2)
    // Each beard holds 20 minutes plus 10 of buffer. 13:40 would run into
    // 14:00; 14:20 would start inside the held 14:00's buffer.
    expect(slots).toContain(iso(DAY2, '13:30'))
    expect(slots).not.toContain(iso(DAY2, '13:40'))
    expect(slots).not.toContain(iso(DAY2, '14:00'))
    expect(slots).not.toContain(iso(DAY2, '14:20'))
    expect(slots).toContain(iso(DAY2, '14:30'))
  })

  it('names a time-slot service without a duration on the free-window form, sharing nothing new', async () => {
    const r = await requestBooking(ANA, {
      providerId: provider, serviceId: legacy, startsAt: at(DAY2, '09:00'), endsAt: at(DAY2, '12:00'),
    })
    if (!r.ok) throw new Error(JSON.stringify(r))
    const row = await asSystem(async (c) => (await c.query<{ service_id: string; appointment: boolean; ends_at: Date }>(
      `select service_id, appointment, ends_at from bookings where id = $1`, [r.bookingId])).rows[0]!)
    expect(row).toMatchObject({ service_id: legacy, appointment: false })
    expect(row.ends_at.toISOString()).toBe(iso(DAY2, '12:00'))
  })

  it('an administrator writing a booking is not held to the request rules (support, by phone)', async () => {
    const end = await asUser(ADMIN, async (c) => (await c.query<{ ends_at: Date }>(
      `insert into bookings (provider_id, client_id, service_id, status, starts_at, ends_at)
       values ($1, $2, $3, 'requested', $4, $4) returning ends_at`,
      [provider, ANA, cut, iso(DAY2, '19:00')])).rows[0]!.ends_at)
    // The end is still derived from the duration, whoever writes.
    expect(end.toISOString()).toBe(iso(DAY2, '19:30'))
  })
})

describe('occupied time, marked by the parceiro', () => {
  it('the owner marks a time taken; it stops being offered', async () => {
    const r = await blockDate(OWNER, {
      providerId: provider, serviceId: cut, startsAt: at(DAY2, '15:00'), endsAt: at(DAY2, '16:00'),
    })
    expect(r.ok).toBe(true)
    const slots = await freeSlots(cut, DAY2)
    expect(slots).not.toContain(iso(DAY2, '15:00'))
    expect(slots).not.toContain(iso(DAY2, '15:30'))
    expect(slots).toContain(iso(DAY2, '16:00'))
    // The block keeps its own window: no duration derived, no buffer.
    const row = await asSystem(async (c) => (await c.query<{ ends_at: Date; buffer_minutes: number; appointment: boolean }>(
      `select ends_at, buffer_minutes, appointment from bookings where id = $1`, [r.ok ? r.bookingId : ''])).rows[0]!)
    expect(row.ends_at.toISOString()).toBe(iso(DAY2, '16:00'))
    expect(row).toMatchObject({ buffer_minutes: 0, appointment: true })
  })

  it('another parceiro, or a client, may not', async () => {
    const block = { providerId: provider, serviceId: cut, startsAt: at(DAY2, '16:00'), endsAt: at(DAY2, '17:00') }
    expect(await blockDate(OTHER, block)).toEqual({ ok: false, reason: 'not_allowed' })
    expect(await blockDate(ANA, block)).toEqual({ ok: false, reason: 'not_allowed' })
  })
})

describe('the emails of a remote appointment (slice 59b review)', () => {
  const OUTBOX = '.outbox/test-appointments.jsonl'
  afterAll(() => rm(OUTBOX, { force: true }))

  it('say «À distância», not the parceiro\'s município, as the booking page does', async () => {
    process.env.MAIL_OUTBOX = OUTBOX
    await rm(OUTBOX, { force: true })
    const { lesson, town } = await asSystem(async (c) => {
      const { rows } = await c.query<{ category_id: string; town: string }>(
        `select p.category_id, l.name as town from providers p join locations l on l.id = p.location_id where p.id = $1`,
        [provider])
      const lessonId = (await c.query<{ id: string }>(
        `insert into services (provider_id, category_id, name, price_mode, price_minor, fulfilment_model,
                               concurrency_limit, duration_minutes, service_place)
         values ($1, $2, 'Consulta por vídeo', 'exact', 500000, 'capacity_slot', 1, 60, 'remote') returning id`,
        [provider, rows[0]!.category_id])).rows[0]!.id
      return { lesson: lessonId, town: rows[0]!.town }
    })
    const r = await requestBooking(BETO, {
      providerId: provider, serviceId: lesson, startsAt: at(DAY2, '10:00'), endsAt: null,
    })
    if (!r.ok) throw new Error(JSON.stringify(r))
    // Send this booking's mail only: older rows wait for their own files.
    await asSystem((c) => c.query(
      `update notification_outbox set status = 'sent', sent_at = now()
        where status in ('pending', 'sending') and context ->> 'booking_id' is distinct from $1`, [r.bookingId]))
    await claimAndSend(50)
    const mails = (await readFile(OUTBOX, 'utf8')).trim().split('\n').filter(Boolean)
      .map((l) => JSON.parse(l) as { to: string; text: string })
      .filter((m) => m.text.includes('Consulta por vídeo'))
    expect(mails.length).toBeGreaterThanOrEqual(1)
    for (const m of mails) {
      expect(m.text).toContain('Local: À distância')
      expect(m.text).not.toContain(`Local: ${town}`)
    }
  })
})
