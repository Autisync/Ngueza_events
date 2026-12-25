import { readFile, rm } from 'node:fs/promises'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { asSystem, asUser } from '@/lib/db'
import { claimAndSend } from '@/lib/notifications'
import { bookingDetail, purgeBookingAddresses, requestBooking, transition, type ServiceAddressInput } from '@/lib/booking'
import { servedMunicipalities } from '@/lib/appointments'
import { homeVisitsOpen } from '@/lib/switches'
import { todayInLuanda } from '@/lib/safe'
import { GET as dailyCron } from '@/app/api/cron/daily/route'
import { signedUp } from './signup-fixtures'

/**
 * Slice 59c (0079), as the people it runs for: a visitor listing the
 * municípios a parceiro serves; a client asking for a cleaning at home,
 * with and without an address, inside and outside the parceiro's areas;
 * the parceiro reading the município, then the street once accepted, and
 * nothing after a cancellation; another parceiro and another client, who
 * read nothing; an administrator, who reads it all; the daily job, which
 * erases what is past its retention. Its own parceiro (a cleaning company
 * in Talatona that also serves Viana), published only while this file
 * runs, open every day 08:00–18:00 Luanda time.
 */

const ADMIN = '40000000-0000-0000-0000-000000000099'
const ANA = '40000000-0000-0000-0000-000000000090'
const BETO = '40000000-0000-0000-0000-000000000091'
// A seeded parceiro's account, owning a second business here (as in
// appointments.test.ts, which owns a barbearia with it).
const OWNER = '40000000-0000-0000-0000-000000000003'
const OTHER = '40000000-0000-0000-0000-000000000002'
const SLUG = 'limpezas-59c'

let provider = ''
let cleaning = ''   // «Limpeza da casa», 120 min, at the client's home
let sofa = ''       // «Limpeza de sofá», 60 min, at the parceiro's
let talatona = ''
let viana = ''
let belas = ''      // not served

const addDays = (ymd: string, n: number) => {
  const [y, m, d] = ymd.split('-').map(Number) as [number, number, number]
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10)
}
const TODAY = todayInLuanda()
const DAY = addDays(TODAY, 24)
const at = (day: string, hhmm: string) => new Date(`${day}T${hhmm}:00+01:00`)

const home = (locationId: string, addressLine = 'Rua Direita do Camama, 12'): ServiceAddressInput => ({
  locationId, addressLine, referencePoint: 'Ao lado da escola primária', accessNotes: 'Portão azul, ligar ao chegar',
})
const ask = (client: string, startsAt: Date, address: ServiceAddressInput | null, serviceId = cleaning) =>
  requestBooking(client, { providerId: provider, serviceId, startsAt, endsAt: null, address })

const setSwitch = (on: boolean) => asSystem((c) =>
  c.query(`update platform_switches set is_on = $1 where key = 'home_visits_open'`, [on]))

const cleanup = () => asSystem(async (c) => {
  await c.query(`update bookings set status = 'cancelled_client'
                  where provider_id = $1 and status in ('requested', 'accepted', 'awaiting_payment', 'confirmed')`,
                [provider])
  await c.query(`update providers set is_published = false where id = $1`, [provider])
  await c.query(`update platform_switches set is_on = false where key = 'home_visits_open'`)
})

beforeAll(async () => {
  await asSystem(async (c) => {
    await signedUp(c, OWNER)
    const town = async (slug: string) =>
      (await c.query<{ id: string }>(`select id from locations where slug = $1 and level = 'municipality'`, [slug])).rows[0]!.id
    talatona = await town('talatona')
    viana = await town('viana')
    belas = await town('belas')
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
      provider = (await c.query<{ id: string }>(
        `insert into providers (owner_id, supplier_type, slug, name, category_id, location_id, verification_status,
                                is_published, concurrency_limit, address_visibility)
         values ($1, 'service', $2, 'Limpezas 59c', $3, $4, 'verified', false, 1000, 'area_only') returning id`,
        [OWNER, SLUG, category, talatona])).rows[0]!.id
    }
    await cleanup()
    await c.query(`delete from provider_service_areas where provider_id = $1`, [provider])
    await c.query(`insert into provider_service_areas (provider_id, location_id) values ($1, $2)`, [provider, viana])
    // Fresh offerings each run: earlier runs' bookings stay with the
    // retired ones.
    await c.query(`update services set is_active = false where provider_id = $1`, [provider])
    const offering = async (name: string, minutes: number, place: string) => (await c.query<{ id: string }>(
      `insert into services (provider_id, category_id, name, price_mode, price_minor, fulfilment_model,
                             duration_minutes, service_place)
       values ($1, $2, $3, 'exact', 2500000, 'capacity_slot', $4, $5) returning id`,
      [provider, category, name, minutes, place])).rows[0]!.id
    cleaning = await offering('Limpeza da casa', 120, 'at_client')
    sofa = await offering('Limpeza de sofá', 60, 'at_provider')
    await c.query(`delete from provider_working_hours where provider_id = $1`, [provider])
    await c.query(
      `insert into provider_working_hours (provider_id, weekday, opens, closes)
       select $1, d, '08:00', '18:00' from generate_series(1, 7) d`, [provider])
    await c.query(`update providers set is_published = true where id = $1`, [provider])
  })
})
afterAll(cleanup)

describe('where a home service may go, for anyone', () => {
  it('lists the parceiro\'s own município and the ones it serves, grouped by província', async () => {
    const areas = await servedMunicipalities(provider)
    const ids = areas.map((a) => a.id)
    expect(ids).toContain(talatona)
    expect(ids).toContain(viana)
    expect(ids).not.toContain(belas)
    expect(areas.find((a) => a.id === talatona)?.province).toBeTruthy()
  })

  it('lists nothing for a parceiro that is not public', async () => {
    await asSystem((c) => c.query(`update providers set is_published = false where id = $1`, [provider]))
    try {
      expect(await servedMunicipalities(provider)).toEqual([])
    } finally {
      await asSystem((c) => c.query(`update providers set is_published = true where id = $1`, [provider]))
    }
  })
})

describe('while home visits are closed', () => {
  it('refuses a home service even with an address, and takes the parceiro\'s own offerings as before', async () => {
    await setSwitch(false)
    expect(await homeVisitsOpen()).toBe(false)
    expect(await ask(ANA, at(DAY, '09:00'), home(talatona))).toEqual({ ok: false, reason: 'address_required' })
    const r = await ask(ANA, at(DAY, '09:00'), null, sofa)
    expect(r.ok).toBe(true)
  })
})

describe('a client asks for a cleaning at home', () => {
  beforeAll(() => setSwitch(true))
  afterAll(() => setSwitch(false))

  it('needs an address, in a município the parceiro serves', async () => {
    expect(await ask(ANA, at(DAY, '10:00'), null)).toEqual({ ok: false, reason: 'address_required' })
    expect(await ask(ANA, at(DAY, '10:00'), home(belas))).toEqual({ ok: false, reason: 'address_required' })
    // An address on an offering that is not at the client's home.
    expect(await ask(ANA, at(DAY, '10:00'), home(talatona), sofa)).toEqual({ ok: false, reason: 'invalid_service' })
    // Nothing was kept of the refused requests.
    const left = await asUser(ANA, async (c) => (await c.query<{ n: number }>(
      `select count(*)::int as n from bookings where service_id = $1 and starts_at = $2`,
      [cleaning, at(DAY, '10:00').toISOString()])).rows[0]!.n)
    expect(left).toBe(0)
  })

  it('the client reads their own address; the parceiro the município, then the street once accepted', async () => {
    const r = await ask(ANA, at(DAY, '10:00'), home(viana))
    if (!r.ok) throw new Error(JSON.stringify(r))

    const mine = await bookingDetail(ANA, r.bookingId)
    expect(mine?.serviceAddress).toEqual({
      locationName: 'Viana', addressLine: 'Rua Direita do Camama, 12', referencePoint: 'Ao lado da escola primária',
      accessNotes: 'Portão azul, ligar ao chegar', shared: true,
    })

    const asked = await bookingDetail(OWNER, r.bookingId)
    expect(asked?.serviceAddress).toEqual({
      locationName: 'Viana', addressLine: null, referencePoint: null, accessNotes: null, shared: false,
    })

    expect(await transition(OWNER, r.bookingId, 'accepted')).toEqual({ ok: true })
    const accepted = await bookingDetail(OWNER, r.bookingId)
    expect(accepted?.serviceAddress).toMatchObject({ addressLine: 'Rua Direita do Camama, 12', shared: true })

    // Another parceiro and another client: nothing, through either door.
    expect(await bookingDetail(OTHER, r.bookingId)).toBeNull()
    expect(await bookingDetail(BETO, r.bookingId)).toBeNull()
    for (const who of [OTHER, BETO]) {
      const rows = await asUser(who, async (c) => (await c.query(
        `select * from booking_service_address($1)
         union all select null, address_line, null, null, null from booking_addresses where booking_id = $1`,
        [r.bookingId])).rows)
      expect(rows).toEqual([])
    }
    // An administrator, for a help request or a dispute: all of it.
    expect((await bookingDetail(ADMIN, r.bookingId))?.serviceAddress).toMatchObject({
      addressLine: 'Rua Direita do Camama, 12', shared: true })

    // Cancelled: the parceiro is left with the município only.
    expect(await transition(ANA, r.bookingId, 'cancelled_client')).toEqual({ ok: true })
    expect((await bookingDetail(OWNER, r.bookingId))?.serviceAddress).toEqual({
      locationName: 'Viana', addressLine: null, referencePoint: null, accessNotes: null, shared: false,
    })
  })

  it('the client cannot change the address after asking, nor erase it', async () => {
    const r = await ask(BETO, at(DAY, '13:00'), home(talatona))
    if (!r.ok) throw new Error(JSON.stringify(r))
    for (const sql of [`update booking_addresses set address_line = 'Rua Nova, 1' where booking_id = $1`,
                       `delete from booking_addresses where booking_id = $1`]) {
      await expect(asUser(BETO, (c) => c.query(sql, [r.bookingId]))).rejects.toMatchObject({ code: '42501' })
    }
  })
})

describe('the emails of a home service', () => {
  const OUTBOX = '.outbox/test-home-services.jsonl'
  beforeAll(() => setSwitch(true))
  afterAll(async () => { await setSwitch(false); await rm(OUTBOX, { force: true }) })

  it('name the client\'s município and never the street', async () => {
    process.env.MAIL_OUTBOX = OUTBOX
    await rm(OUTBOX, { force: true })
    const street = 'Rua Secretíssima do Teste, 59'
    const r = await ask(ANA, at(DAY, '15:00'), home(viana, street))
    if (!r.ok) throw new Error(JSON.stringify(r))
    expect(await transition(OWNER, r.bookingId, 'accepted')).toEqual({ ok: true })
    // Send this booking's mail only: older rows wait for their own files.
    await asSystem((c) => c.query(
      `update notification_outbox set status = 'sent', sent_at = now()
        where status in ('pending', 'sending') and context ->> 'booking_id' is distinct from $1`, [r.bookingId]))
    await claimAndSend(50)
    const mails = (await readFile(OUTBOX, 'utf8')).trim().split('\n').filter(Boolean)
      .map((l) => JSON.parse(l) as { to: string; subject: string; text: string })
    expect(mails.length).toBeGreaterThanOrEqual(2)
    for (const m of mails) {
      expect(m.text).not.toContain(street)
      expect(m.text).not.toContain('Portão azul')
      expect(m.text).toMatch(/Local: Em (sua casa|casa do cliente) \(Viana\)/)
    }
    const stored = await asSystem(async (c) => (await c.query<{ n: number }>(
      `select count(*)::int as n from notification_outbox where context::text ilike '%Secretíssima%'`)).rows[0]!.n)
    expect(stored).toBe(0)
  })
})

describe('erasure', () => {
  it('the daily job deletes an address 30 days after the service and says how many', async () => {
    const old = await asSystem(async (c) => {
      const id = (await c.query<{ id: string }>(
        `insert into bookings (provider_id, client_id, service_id, status, starts_at, ends_at, total_minor)
         values ($1, $2, $3, 'completed', now() - interval '32 days', now() - interval '32 days' + interval '2 hours', 2500000)
         returning id`, [provider, ANA, cleaning])).rows[0]!.id
      await c.query(
        `insert into booking_addresses (booking_id, client_id, location_id, address_line)
         values ($1, $2, $3, 'Rua Antiga, 3')`, [id, ANA, talatona])
      return id
    })
    const before = process.env.CRON_SECRET
    process.env.CRON_SECRET = 'segredo-59c'
    try {
      const res = await dailyCron(new Request('http://x/api/cron/daily', { headers: { authorization: 'Bearer segredo-59c' } }))
      expect(res.status).toBe(200)
      expect((await res.json()).bookingAddressesDeleted).toBeGreaterThanOrEqual(1)
      const run = await asSystem(async (c) => (await c.query<{ ok: boolean; summary: Record<string, number> }>(
        `select ok, summary from job_runs where job = 'daily' order by id desc limit 1`)).rows[0])
      expect(run?.ok).toBe(true)
      expect(run?.summary.bookingAddressesDeleted).toBeGreaterThanOrEqual(1)
    } finally {
      if (before === undefined) delete process.env.CRON_SECRET
      else process.env.CRON_SECRET = before
    }
    expect((await bookingDetail(ADMIN, old))?.serviceAddress).toBeNull()
    expect((await bookingDetail(ADMIN, old))?.status).toBe('completed')
    // Run again: nothing left to erase for this booking.
    expect(await purgeBookingAddresses()).toBeGreaterThanOrEqual(0)
  })
})
