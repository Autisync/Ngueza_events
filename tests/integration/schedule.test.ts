import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { asSystem, asUser, asVisitor } from '@/lib/db'
import { requestBooking } from '@/lib/booking'
import { addService, updateService, serviceInput } from '@/lib/onboarding'
import { ownedServices } from '@/lib/painel'
import { addTimeOff, openingHours, ownHoursCount, removeTimeOff, saveWeek, timeOffPage } from '@/lib/schedule'
import { parseWeek, timeOffInput, type Interval } from '@/lib/schedule-input'
import { homeVisitsOpen, setSwitch } from '@/lib/switches'
import { signedUp } from './signup-fixtures'

/**
 * Slice 59a (0077), as the people it runs for: the parceiro setting its
 * week, its time off and its offerings' appointment terms; another
 * parceiro, a client and a visitor who may read the hours of a public
 * parceiro and nothing else; an administrator who reads and writes both
 * and opens home visits. Its own parceiro (a barbearia: a service, so no
 * space and no date the seed holds), published only while this file runs,
 * so other files' searches never meet it.
 */

const ADMIN = '40000000-0000-0000-0000-000000000099'
const ANA = '40000000-0000-0000-0000-000000000090'
// A seeded parceiro's account that no other file uses, owning a second
// business here (see cancellations.test.ts for why not a new account).
const OWNER = '40000000-0000-0000-0000-000000000004'
const OTHER = '40000000-0000-0000-0000-000000000002'
const SLUG = 'barbearia-59a'

let provider = ''
let cut = ''        // «Corte de cabelo»
let homeCut = ''    // «Corte ao domicílio»
let category = ''

const week = (fields: Record<string, string>): Interval[] => {
  const parsed = parseWeek((n) => fields[n] ?? null)
  if (!parsed.ok) throw new Error(`bad week: ${JSON.stringify(parsed)}`)
  return parsed.intervals
}
const MON_SAT = week(Object.fromEntries([1, 2, 3, 4, 5, 6].flatMap((d) => [
  [`d${d}_0_de`, '08:00'], [`d${d}_0_ate`, '12:00'], [`d${d}_1_de`, '14:00'], [`d${d}_1_ate`, '18:00'],
])))

const cleanup = () => asSystem(async (c) => {
  await c.query(`delete from provider_working_hours where provider_id = $1`, [provider])
  await c.query(`delete from provider_time_off where provider_id = $1`, [provider])
  await c.query(`update bookings set status = 'cancelled_client'
                  where provider_id = $1 and status in ('requested', 'accepted', 'awaiting_payment')`, [provider])
  await c.query(`update providers set is_published = false where id = $1`, [provider])
  await c.query(`update platform_switches set is_on = false where key = 'home_visits_open'`)
})

beforeAll(async () => {
  await asSystem(async (c) => {
    await signedUp(c, OWNER)
    const existing = await c.query<{ id: string; category_id: string }>(
      `select id, category_id from providers where slug = $1`, [SLUG])
    if (existing.rows[0]) {
      provider = existing.rows[0].id
      category = existing.rows[0].category_id
    } else {
      // One a parceiro may still choose (assignable_categories, 0049):
      // the add-service test inserts under it as the owner.
      category = (await c.query<{ id: string }>(
        `select c.id from assignable_categories a join categories c using (id)
          where c.default_supplier_type = 'service' order by c.slug limit 1`)).rows[0]!.id
      const location = await c.query<{ id: string }>(`select id from locations order by slug limit 1`)
      provider = (await c.query<{ id: string }>(
        `insert into providers (owner_id, supplier_type, slug, name, category_id, location_id, verification_status,
                                is_published, concurrency_limit)
         values ($1, 'service', $2, 'Barbearia 59a', $3, $4, 'verified', false, 1000) returning id`,
        [OWNER, SLUG, category, location.rows[0]!.id])).rows[0]!.id
    }
    // Fresh offerings each run: terms set by an earlier run start over.
    await c.query(`update services set is_active = false where provider_id = $1`, [provider])
    cut = (await c.query<{ id: string }>(
      `insert into services (provider_id, category_id, name, price_mode, price_minor)
       values ($1, $2, 'Corte de cabelo', 'exact', 500000) returning id`, [provider, category])).rows[0]!.id
    homeCut = (await c.query<{ id: string }>(
      `insert into services (provider_id, category_id, name, price_mode, price_minor)
       values ($1, $2, 'Corte ao domicílio', 'exact', 900000) returning id`, [provider, category])).rows[0]!.id
    await c.query(`update providers set is_published = true where id = $1`, [provider])
  })
  await cleanup()
  await asSystem((c) => c.query(`update providers set is_published = true where id = $1`, [provider]))
})
afterAll(cleanup)

describe('opening hours', () => {
  it('the owner saves a week and reads it back, in order', async () => {
    expect(await saveWeek(OWNER, provider, null, MON_SAT)).toBe('ok')
    const hours = await openingHours(OWNER, provider, null)
    expect(hours).toHaveLength(12)
    expect(hours.slice(0, 2)).toEqual([
      { weekday: 1, opens: '08:00', closes: '12:00' }, { weekday: 1, opens: '14:00', closes: '18:00' },
    ])
    expect(hours.some((h) => h.weekday === 7)).toBe(false)
  })

  it('saves a week all or nothing: an overlap the form missed leaves the last week as it was', async () => {
    const bad: Interval[] = [
      { weekday: 1, opens: '09:00', closes: '10:00' },
      { weekday: 1, opens: '09:30', closes: '11:00' },
    ]
    expect(await saveWeek(OWNER, provider, null, bad)).toBe('invalid')
    expect(await saveWeek(OWNER, provider, null, [
      { weekday: 2, opens: '08:00', closes: '09:00' }, { weekday: 2, opens: '10:00', closes: '11:00' },
      { weekday: 2, opens: '12:00', closes: '13:00' }, { weekday: 2, opens: '14:00', closes: '15:00' },
    ])).toBe('invalid')
    expect(await openingHours(OWNER, provider, null)).toHaveLength(12)
  })

  it('an offering keeps its own week, and an empty save returns it to the business\'s', async () => {
    const saturday = week({ d6_0_de: '09:00', d6_0_ate: '13:00' })
    expect(await saveWeek(OWNER, provider, homeCut, saturday)).toBe('ok')
    expect(await openingHours(OWNER, provider, homeCut)).toEqual([{ weekday: 6, opens: '09:00', closes: '13:00' }])
    expect((await ownHoursCount(OWNER, provider)).get(homeCut)).toBe(1)
    expect(await openingHours(OWNER, provider, null)).toHaveLength(12)
    expect(await saveWeek(OWNER, provider, homeCut, [])).toBe('ok')
    expect((await ownHoursCount(OWNER, provider)).has(homeCut)).toBe(false)
    expect(await saveWeek(OWNER, provider, homeCut, saturday)).toBe('ok')
  })

  it('reads «até meia-noite» back as 24:00', async () => {
    expect(await saveWeek(OWNER, provider, cut, week({ d5_0_de: '18:00', d5_0_ate: '00:00' }))).toBe('ok')
    expect(await openingHours(OWNER, provider, cut)).toEqual([{ weekday: 5, opens: '18:00', closes: '24:00' }])
    expect(await saveWeek(OWNER, provider, cut, [])).toBe('ok')
  })

  it('saves and reads back a whole day, 00:00 to midnight', async () => {
    expect(await saveWeek(OWNER, provider, cut, week({ d3_0_de: '00:00', d3_0_ate: '00:00' }))).toBe('ok')
    expect(await openingHours(OWNER, provider, cut)).toEqual([{ weekday: 3, opens: '00:00', closes: '24:00' }])
    expect(await saveWeek(OWNER, provider, cut, [])).toBe('ok')
  })

  it('two saves of one week at the same moment: the last one saved is the week, never both', async () => {
    expect(await saveWeek(OWNER, provider, cut, week({ d1_0_de: '09:00', d1_0_ate: '10:00' }))).toBe('ok')
    let second: Promise<string> | null = null
    // The first save, by hand as the owner, holds its new week open while
    // the second starts; the second must wait and then replace it whole.
    await asUser(OWNER, async (c) => {
      await c.query(`delete from provider_working_hours where provider_id = $1 and service_id = $2`, [provider, cut])
      await c.query(`insert into provider_working_hours (provider_id, service_id, weekday, opens, closes)
                     values ($1, $2, 1, '08:00', '12:00')`, [provider, cut])
      second = saveWeek(OWNER, provider, cut, week({ d1_0_de: '14:00', d1_0_ate: '18:00' }))
      await new Promise((r) => setTimeout(r, 700))
    })
    expect(await second).toBe('ok')
    expect(await openingHours(OWNER, provider, cut)).toEqual([{ weekday: 1, opens: '14:00', closes: '18:00' }])
    expect(await saveWeek(OWNER, provider, cut, [])).toBe('ok')
  })

  it('a visitor, a client and another parceiro read a public parceiro\'s hours', async () => {
    const read = (c: import('pg').PoolClient) =>
      c.query(`select weekday from provider_working_hours where provider_id = $1`, [provider]).then((r) => r.rowCount)
    expect(await asVisitor(read)).toBe(13)
    expect(await asUser(ANA, read)).toBe(13)
    expect(await asUser(OTHER, read)).toBe(13)
    // Unpublished: only the owner (and administrators) read them.
    await asSystem((c) => c.query(`update providers set is_published = false where id = $1`, [provider]))
    try {
      expect(await asVisitor(read)).toBe(0)
      expect(await asUser(OTHER, read)).toBe(0)
      expect(await openingHours(OWNER, provider, null)).toHaveLength(12)
    } finally {
      await asSystem((c) => c.query(`update providers set is_published = true where id = $1`, [provider]))
    }
  })

  it('another parceiro and a client cannot save the week; an administrator can', async () => {
    expect(await saveWeek(OTHER, provider, null, [])).toBe('not_allowed')
    expect(await saveWeek(ANA, provider, null, [])).toBe('not_allowed')
    expect(await openingHours(OWNER, provider, null)).toHaveLength(12)
    expect(await saveWeek(ADMIN, provider, null, MON_SAT.filter((i) => i.weekday !== 6))).toBe('ok')
    expect(await openingHours(OWNER, provider, null)).toHaveLength(10)
    expect(await saveWeek(OWNER, provider, null, MON_SAT)).toBe('ok')
  })
})

describe('time off', () => {
  // A far, random day so reruns never collide (bookings are undeletable).
  const base = Date.UTC(2041, 0, 5) + Math.floor(Math.random() * 3000) * 86_400_000
  const ymd = (t: number) => new Date(t).toISOString().slice(0, 10)
  const days = (n: number) => base + n * 86_400_000

  it('the owner adds whole days, stored from Luanda midnight to Luanda midnight', async () => {
    const added = await addTimeOff(OWNER, provider, timeOffInput.parse({
      fromDate: ymd(days(0)), toDate: ymd(days(6)), note: 'Férias da equipa' }))
    if (!added.ok) throw new Error(added.reason)
    const row = await asSystem(async (c) => (await c.query<{ s: string; e: string }>(
      `select to_char(starts_at at time zone 'Africa/Luanda', 'YYYY-MM-DD HH24:MI') as s,
              to_char(ends_at at time zone 'Africa/Luanda', 'YYYY-MM-DD HH24:MI') as e
         from provider_time_off where id = $1`, [added.id])).rows[0]!)
    expect(row).toEqual({ s: `${ymd(days(0))} 00:00`, e: `${ymd(days(7))} 00:00` })
  })

  it('refuses a period that has already ended, by name', async () => {
    expect(await addTimeOff(OWNER, provider, timeOffInput.parse({ fromDate: '2020-01-01', toDate: '2020-01-02' })))
      .toEqual({ ok: false, reason: 'past' })
  })

  it('lists periods still to come by keyset, with the requests each one overlaps', async () => {
    const start = new Date(days(2) + 10 * 3_600_000)
    const made = await requestBooking(ANA, {
      providerId: provider, serviceId: cut, startsAt: start, endsAt: new Date(start.getTime() + 3_600_000),
      clientPhone: '+244923000090', acceptsLegal: true,
    })
    if (!made.ok) throw new Error(`request failed: ${made.reason}`)
    for (const [from, to] of [[20, 21], [30, 30], [40, 42]] as const) {
      const r = await addTimeOff(OWNER, provider, timeOffInput.parse({ fromDate: ymd(days(from)), toDate: ymd(days(to)) }))
      expect(r.ok).toBe(true)
    }
    const first = await timeOffPage(OWNER, provider, null, 2)
    expect(first.more).toBe(true)
    expect(first.items).toHaveLength(2)
    expect(first.items[0]!.note).toBe('Férias da equipa')
    expect(first.items[0]!.overlapCount).toBe(1)
    expect(first.items[0]!.overlapping[0]).toMatchObject({ id: made.bookingId, status: 'requested', serviceName: 'Corte de cabelo' })
    expect(first.items[1]!.overlapCount).toBe(0)
    const last = first.items[first.items.length - 1]!
    const second = await timeOffPage(OWNER, provider, { startsAt: last.startsAt, id: last.id }, 2)
    expect(second.more).toBe(false)
    expect(second.items).toHaveLength(2)
    expect(second.items.map((t) => t.id)).not.toContain(last.id)
  })

  it('a period for one offering overlaps only that offering\'s bookings', async () => {
    const r = await addTimeOff(OWNER, provider, timeOffInput.parse({
      fromDate: ymd(days(1)), toDate: ymd(days(3)), serviceId: homeCut }))
    if (!r.ok) throw new Error(r.reason)
    const page = await timeOffPage(OWNER, provider, null, 10)
    const scoped = page.items.find((t) => t.id === r.id)!
    expect(scoped.serviceName).toBe('Corte ao domicílio')
    expect(scoped.overlapCount).toBe(0)
  })

  it('is the owner\'s and an administrator\'s only: nobody else reads, adds or removes it', async () => {
    const own = await timeOffPage(OWNER, provider, null, 50)
    expect(own.items.length).toBeGreaterThan(0)
    const someone = own.items[0]!.id

    expect((await timeOffPage(OTHER, provider, null, 50)).items).toHaveLength(0)
    expect((await timeOffPage(ANA, provider, null, 50)).items).toHaveLength(0)
    expect(await addTimeOff(OTHER, provider, timeOffInput.parse({ fromDate: ymd(days(50)), toDate: ymd(days(51)) })))
      .toEqual({ ok: false, reason: 'not_allowed' })
    expect(await removeTimeOff(OTHER, provider, someone)).toBe(false)
    expect(await removeTimeOff(ANA, provider, someone)).toBe(false)
    await expect(asVisitor((c) => c.query(`select note from provider_time_off`))).rejects.toMatchObject({ code: '42501' })

    const admin = await timeOffPage(ADMIN, provider, null, 50)
    expect(admin.items.map((t) => t.id)).toEqual(own.items.map((t) => t.id))
    const added = await addTimeOff(ADMIN, provider, timeOffInput.parse({ fromDate: ymd(days(60)), toDate: ymd(days(60)) }))
    expect(added.ok).toBe(true)

    expect(await removeTimeOff(OWNER, provider, someone)).toBe(true)
    expect((await timeOffPage(OWNER, provider, null, 50)).items.map((t) => t.id)).not.toContain(someone)
  })
})

describe('appointment terms', () => {
  const fields = (name: string) => serviceInput.parse({
    name, categoryId: category, priceMode: 'exact', price: '5.000', priceUnit: 'event' })

  it('the owner sets them on an offering, reads them in the painel, and the change is audited', async () => {
    expect(await updateService(OWNER, provider, cut, fields('Corte de cabelo'), {
      durationMinutes: 30, bufferMinutes: 10, noticeMinutes: 120, slotStepMinutes: 15, servicePlace: 'at_provider',
    })).toBe(true)
    const mine = (await ownedServices(OWNER, provider)).find((s) => s.id === cut)!
    expect(mine).toMatchObject({ durationMinutes: 30, bufferMinutes: 10, noticeMinutes: 120, slotStepMinutes: 15,
                                 servicePlace: 'at_provider' })
    const audit = await asSystem(async (c) => (await c.query(
      `select actor_id, after from audit_log where target_type = 'service' and target_id = $1 order by id desc limit 1`,
      [cut])).rows[0])
    expect(audit.actor_id).toBe(OWNER)
    expect(audit.after).toMatchObject({ duration_minutes: 30, buffer_minutes: 10, service_place: 'at_provider' })
  })

  it('an edit from a form without the terms leaves them as they are', async () => {
    expect(await updateService(OWNER, provider, cut, fields('Corte clássico'))).toBe(true)
    expect((await ownedServices(OWNER, provider)).find((s) => s.id === cut)).toMatchObject({
      name: 'Corte clássico', durationMinutes: 30, servicePlace: 'at_provider' })
  })

  it('another parceiro changes nothing', async () => {
    expect(await updateService(OTHER, provider, cut, fields('Roubado'), {
      durationMinutes: 60, bufferMinutes: 0, noticeMinutes: 60, slotStepMinutes: 30, servicePlace: null,
    })).toBe(false)
    expect((await ownedServices(OWNER, provider)).find((s) => s.id === cut)?.durationMinutes).toBe(30)
  })

  it('«em casa do cliente» waits for an administrator to open home visits', async () => {
    const home = { durationMinutes: 60, bufferMinutes: 30, noticeMinutes: 1440, slotStepMinutes: 30,
                   servicePlace: 'at_client' as const }
    expect(await homeVisitsOpen()).toBe(false)
    expect(await updateService(OWNER, provider, homeCut, fields('Corte ao domicílio'), home)).toBe('home_visits_closed')
    expect(await addService(OWNER, provider, fields('Barba ao domicílio'), home)).toBe('home_visits_closed')
    expect(await setSwitch(OWNER, 'home_visits_open', true, null)).toBe(false)
    expect(await setSwitch(ADMIN, 'home_visits_open', true, null)).toBe(true)
    expect(await homeVisitsOpen()).toBe(true)
    expect(await updateService(OWNER, provider, homeCut, fields('Corte ao domicílio'), home)).toBe(true)
    // Closed again: the offering already at the client's home keeps saving.
    expect(await setSwitch(ADMIN, 'home_visits_open', false, null)).toBe(true)
    expect(await updateService(OWNER, provider, homeCut, fields('Corte em casa'), home)).toBe(true)
  })

  it('a new offering takes the terms the form sent, or the database\'s defaults', async () => {
    expect(await addService(OWNER, provider, fields('Barba'), {
      durationMinutes: 20, bufferMinutes: 0, noticeMinutes: 0, slotStepMinutes: 20, servicePlace: null })).toBe('ok')
    expect(await addService(OWNER, provider, fields('Pacote noivo'))).toBe('ok')
    const all = await ownedServices(OWNER, provider)
    expect(all.find((s) => s.name === 'Barba')).toMatchObject({ durationMinutes: 20, noticeMinutes: 0, slotStepMinutes: 20 })
    expect(all.find((s) => s.name === 'Pacote noivo')).toMatchObject({
      durationMinutes: null, bufferMinutes: 0, noticeMinutes: 60, slotStepMinutes: 30, servicePlace: null })
  })
})
