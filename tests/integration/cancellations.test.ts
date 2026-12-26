import { readFile, rm } from 'node:fs/promises'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { asSystem } from '@/lib/db'
import { queueCounts } from '@/lib/admin'
import { bookingDetail, requestBooking, transition } from '@/lib/booking'
import {
  cancellationFlagQueue, cancellationRate, cancellationSummary, reviewCancellationFlag,
} from '@/lib/cancellations'
import { claimAndSend } from '@/lib/notifications'
import { cancellationSettings, setCancellationSettings } from '@/lib/settings'
import { signedUp } from './signup-fixtures'

/**
 * Slice 47b (0069), as the people it runs for: a parceiro cancelling
 * confirmed bookings and seeing its own record, a visitor reading the
 * profile, a client told at once, an administrator working the queue and
 * changing the rules. Its own parceiro (a DJ: a service, so no space and
 * no date the seed holds), published only while this file runs, so
 * other files' searches never meet it.
 */

const ADMIN = '40000000-0000-0000-0000-000000000099'
const JOAO = '40000000-0000-0000-0000-000000000091'
const ANA = '40000000-0000-0000-0000-000000000090'
// The bookings here are Ana's: console.test.ts finds João's 2040 booking
// among his 20 latest, and these, years later, would push it out.
// A seeded parceiro's account (Salão Central, which no other file uses),
// owning a second business here: a new account would change the seed's
// count of roles (provisioning.test.ts), and bookings are undeletable, so
// a throwaway account could never be removed.
const OWNER = '40000000-0000-0000-0000-000000000006'
const SLUG = 'dj-cancelamentos-47b'

let provider = ''
let serviceId = ''
let defaults = { threshold: 2, windowDays: 90, publicMinBookings: 10 }

// A far, random hour so reruns never collide with an earlier run's rows
// (bookings are undeletable). A service allows overlaps up to its limit,
// but distinct hours keep each booking its own.
const slot = () => {
  const start = Date.UTC(2040, 0, 1) + Math.floor(Math.random() * 200_000) * 3_600_000
  return { startsAt: new Date(start), endsAt: new Date(start + 3 * 3_600_000) }
}

async function aBooking(clientId: string, upTo: 'requested' | 'accepted' | 'awaiting_payment' | 'confirmed'): Promise<string> {
  const made = await requestBooking(clientId, {
    providerId: provider, serviceId, ...slot(), clientPhone: '+244923000091', acceptsLegal: true,
  })
  if (!made.ok) throw new Error(`request failed: ${made.reason}`)
  if (upTo === 'requested') return made.bookingId
  expect(await transition(OWNER, made.bookingId, 'accepted')).toEqual({ ok: true })
  if (upTo === 'accepted') return made.bookingId
  if (upTo === 'awaiting_payment') {
    expect(await transition(OWNER, made.bookingId, 'awaiting_payment', { totalMinor: 25000000n })).toEqual({ ok: true })
    return made.bookingId
  }
  expect(await transition(OWNER, made.bookingId, 'confirmed')).toEqual({ ok: true })
  return made.bookingId
}

const tally = () => asSystem(async (c) =>
  (await c.query<{ cancellations: number; bookings: number }>(
    `select cancellations, bookings from provider_cancellation_tally($1)`, [provider])).rows[0]!)
const flags = () => asSystem(async (c) =>
  (await c.query<{ id: string; n: number; status: string }>(
    `select id::text, cardinality(cancellation_event_ids) as n, status
       from provider_cancellation_flags where provider_id = $1 order by id`, [provider])).rows)

beforeAll(async () => {
  await asSystem(async (c) => {
    await signedUp(c, OWNER)
    const existing = await c.query<{ id: string }>(`select id from providers where slug = $1`, [SLUG])
    if (existing.rows[0]) {
      provider = existing.rows[0].id
    } else {
      const category = await c.query<{ id: string }>(
        `select id from categories where default_supplier_type = 'service' and is_assignable order by slug limit 1`)
      const location = await c.query<{ id: string }>(`select id from locations order by slug limit 1`)
      provider = (await c.query<{ id: string }>(
        `insert into providers (owner_id, supplier_type, slug, name, category_id, location_id, verification_status,
                                is_published, concurrency_limit)
         values ($1, 'service', $2, 'DJ Cancelamentos', $3, $4, 'verified', false, 1000) returning id`,
        [OWNER, SLUG, category.rows[0]!.id, location.rows[0]!.id])).rows[0]!.id
      await c.query(
        `insert into services (provider_id, category_id, name, price_mode, price_minor)
         values ($1, $2, 'Som para festa', 'exact', 25000000)`,
        [provider, category.rows[0]!.id])
    }
    serviceId = (await c.query<{ id: string }>(`select id from services where provider_id = $1 limit 1`, [provider])).rows[0]!.id
    await c.query(`update providers set is_published = true where id = $1`, [provider])
    const s = await c.query<{ t: number; w: number; m: number }>(
      `select cancellation_flag_threshold as t, cancellation_flag_window_days as w,
              cancellation_public_min_bookings as m from platform_settings`)
    defaults = { threshold: s.rows[0]!.t, windowDays: s.rows[0]!.w, publicMinBookings: s.rows[0]!.m }
    // Earlier runs' flags are reviewed, so each run starts from no open flag.
    await c.query(
      `update provider_cancellation_flags set status = 'reviewed', reviewed_at = now()
        where provider_id = $1 and status = 'open'`, [provider])
  })
})

afterAll(async () => {
  await asSystem(async (c) => {
    await c.query(`update providers set is_published = false where id = $1`, [provider])
    await c.query(
      `update platform_settings set cancellation_flag_threshold = $1, cancellation_flag_window_days = $2,
              cancellation_public_min_bookings = $3`,
      [defaults.threshold, defaults.windowDays, defaults.publicMinBookings])
  })
})

describe('what counts as a parceiro cancellation (slice 47b)', () => {
  it('counts the parceiro cancelling a confirmed booking, and nothing else', async () => {
    const before = await tally()

    // Counted: the parceiro cancels a confirmed booking.
    const counted = await aBooking(ANA, 'confirmed')
    expect(await transition(OWNER, counted, 'cancelled_provider', undefined, 'Avaria no equipamento.')).toEqual({ ok: true })

    // Not counted: the client cancels a confirmed booking.
    const byClient = await aBooking(ANA, 'confirmed')
    expect(await transition(ANA, byClient, 'cancelled_client', undefined, 'Mudámos de planos.')).toEqual({ ok: true })

    // Not counted: an administrator cancels (fraud, say).
    const byAdmin = await aBooking(ANA, 'confirmed')
    expect(await transition(ADMIN, byAdmin, 'cancelled_provider', undefined, 'Pedido fraudulento.')).toEqual({ ok: true })

    // Not counted: the parceiro cancels before confirmation (accepted, awaiting payment) or rejects.
    const accepted = await aBooking(ANA, 'accepted')
    expect(await transition(OWNER, accepted, 'cancelled_provider', undefined, 'Já não posso.')).toEqual({ ok: true })
    const awaiting = await aBooking(ANA, 'awaiting_payment')
    expect(await transition(OWNER, awaiting, 'cancelled_provider', undefined, 'Já não posso.')).toEqual({ ok: true })
    const rejected = await aBooking(ANA, 'requested')
    expect(await transition(OWNER, rejected, 'rejected')).toEqual({ ok: true })

    // Not counted: the expiry job.
    const stale = await aBooking(ANA, 'requested')
    await asSystem((c) => c.query(`update bookings set status = 'expired' where id = $1`, [stale]))

    const after = await tally()
    expect(after.cancellations - before.cancellations).toBe(1)
    // Ever confirmed: the three that reached 'confirmed'.
    expect(after.bookings - before.bookings).toBe(3)
  })

  it('cannot be dodged by marking a future confirmed booking a no-show', async () => {
    // «Cliente não compareceu» before the date would free it and never
    // count. Refused for the parceiro (0069); the booking stays confirmed.
    const id = await aBooking(ANA, 'confirmed')
    expect(await transition(OWNER, id, 'no_show')).toEqual({ ok: false, reason: 'illegal_transition' })
    expect((await bookingDetail(OWNER, id))?.status).toBe('confirmed')
  })
})

describe('the flag for review', () => {
  it('appears in the administrators\' queue once per crossing, and is reviewed once', async () => {
    // The first test's cancellation, with an earlier run's last ones
    // (the email tests cancel too), may already have crossed: settle
    // that flag, so the crossing below is this test's own.
    await asSystem((c) => c.query(
      `update provider_cancellation_flags set status = 'reviewed', reviewed_at = now()
        where provider_id = $1 and status = 'open'`, [provider]))
    expect((await flags()).filter((f) => f.status === 'open')).toHaveLength(0)
    // Cancel until the threshold is crossed again, then once more.
    let raised: Awaited<ReturnType<typeof flags>> = []
    for (let i = 0; i < defaults.threshold && raised.length === 0; i++) {
      const id = await aBooking(ANA, 'confirmed')
      expect(await transition(OWNER, id, 'cancelled_provider', undefined, 'Obras.')).toEqual({ ok: true })
      raised = (await flags()).filter((f) => f.status === 'open')
    }
    expect(raised).toHaveLength(1)
    expect(raised[0]!.n).toBeGreaterThanOrEqual(defaults.threshold)

    // One more is not another crossing.
    const extra = await aBooking(ANA, 'confirmed')
    expect(await transition(OWNER, extra, 'cancelled_provider', undefined, 'Obras.')).toEqual({ ok: true })
    expect((await flags()).filter((f) => f.status === 'open')).toHaveLength(1)

    // The queue, as the administrator: the parceiro, the cancellations with their reasons.
    const counts = await queueCounts(ADMIN)
    expect(counts.cancellationFlags).toBeGreaterThanOrEqual(1)
    const queue = await cancellationFlagQueue(ADMIN, { limit: 500 })
    const mine = queue.flags.find((f) => f.id === raised[0]!.id)
    expect(mine).toBeDefined()
    expect(mine!.providerName).toBe('DJ Cancelamentos')
    expect(mine!.cancellations.length).toBe(raised[0]!.n)
    expect(mine!.cancellations.every((x) => typeof x.reason === 'string' && x.reason.length > 0)).toBe(true)

    // Nobody else sees the queue.
    expect((await cancellationFlagQueue(OWNER)).flags).toHaveLength(0)
    expect((await cancellationFlagQueue(JOAO)).flags).toHaveLength(0)
    expect(await reviewCancellationFlag(OWNER, raised[0]!.id, 'Eu mesmo.')).toBe(false)

    // Reviewed once.
    expect(await reviewCancellationFlag(ADMIN, raised[0]!.id, 'Falámos com o parceiro.')).toBe(true)
    expect(await reviewCancellationFlag(ADMIN, raised[0]!.id, 'De novo.')).toBe(false)
    expect((await cancellationFlagQueue(ADMIN, { limit: 500 })).flags.some((f) => f.id === raised[0]!.id)).toBe(false)
    expect(await reviewCancellationFlag(ADMIN, 'not-a-number')).toBe(false)
  })

  it('pages the queue by keyset', async () => {
    // Two open flags at least: cross the threshold twice more.
    for (let i = 0; i < 2 * defaults.threshold; i++) {
      const id = await aBooking(ANA, 'confirmed')
      expect(await transition(OWNER, id, 'cancelled_provider', undefined, 'Obras.')).toEqual({ ok: true })
    }
    const all = await cancellationFlagQueue(ADMIN, { limit: 500 })
    expect(all.flags.length).toBeGreaterThanOrEqual(2)
    const first = await cancellationFlagQueue(ADMIN, { limit: 1 })
    expect(first.flags).toHaveLength(1)
    expect(first.next).toBe(first.flags[0]!.cursor)
    const second = await cancellationFlagQueue(ADMIN, { limit: 1, after: first.next })
    expect(second.flags[0]!.id).toBe(all.flags[1]!.id)
  })
})

describe('the record, as each person sees it', () => {
  it('the parceiro sees its own numbers on the dashboard; nobody else does', async () => {
    const t = await tally()
    const mine = await cancellationSummary(OWNER, provider)
    expect(mine).toMatchObject({ cancellations: t.cancellations, bookings: t.bookings, windowDays: defaults.windowDays })
    expect(mine!.recentCancellations).toBeGreaterThanOrEqual(1)
    expect(await cancellationSummary(JOAO, provider)).toBeNull()
    expect(await cancellationSummary(ADMIN, provider)).toMatchObject({ cancellations: t.cancellations })
    expect(await cancellationSummary(OWNER, 'nope')).toBeNull()
  })

  it('a visitor sees it on the profile only from the minimum number of bookings', async () => {
    const t = await tally()
    expect(await setCancellationSettings(ADMIN, { ...defaults, publicMinBookings: t.bookings + 1 })).toBe(true)
    expect(await cancellationRate(provider)).toBeNull()
    expect((await cancellationSummary(OWNER, provider))!.shownPublicly).toBe(false)

    expect(await setCancellationSettings(ADMIN, { ...defaults, publicMinBookings: t.bookings })).toBe(true)
    expect(await cancellationRate(provider)).toEqual({ cancellations: t.cancellations, bookings: t.bookings })
    expect((await cancellationSummary(OWNER, provider))!.shownPublicly).toBe(true)

    // Not for a parceiro a visitor cannot see.
    await asSystem((c) => c.query(`update providers set is_published = false where id = $1`, [provider]))
    expect(await cancellationRate(provider)).toBeNull()
    await asSystem((c) => c.query(`update providers set is_published = true where id = $1`, [provider]))
    expect(await cancellationRate('not-a-uuid')).toBeNull()
  })
})

describe('the rules', () => {
  it('only an administrator reads and changes them', async () => {
    expect(await cancellationSettings(OWNER)).toBeNull()
    expect(await setCancellationSettings(OWNER, { threshold: 50, windowDays: 7, publicMinBookings: 1000 })).toBe(false)
    expect(await setCancellationSettings(ADMIN, { threshold: 1, windowDays: 90, publicMinBookings: 10 })).toBe(false)
    expect(await setCancellationSettings(ADMIN, { threshold: 3, windowDays: 60, publicMinBookings: 20 })).toBe(true)
    expect(await cancellationSettings(ADMIN)).toEqual({ threshold: 3, windowDays: 60, publicMinBookings: 20 })
    expect(await setCancellationSettings(ADMIN, defaults)).toBe(true)
  })
})

describe('the client, told at once', () => {
  it('gets one email with the same search, and the booking page offers it too', async () => {
    const id = await aBooking(ANA, 'confirmed')
    expect(await transition(OWNER, id, 'cancelled_provider', undefined, 'Doença.')).toEqual({ ok: true })
    const rows = await asSystem(async (c) => (await c.query<{ context: Record<string, string> }>(
      `select context from notification_outbox
        where recipient_id = $1 and kind = 'booking_cancelled_provider' and context->>'booking_id' = $2`,
      [ANA, id])).rows)
    expect(rows).toHaveLength(1)
    expect(rows[0]!.context.category_id).toBeTruthy()
    expect(rows[0]!.context.location_id).toBeTruthy()

    const detail = await bookingDetail(ANA, id)
    expect(detail?.status).toBe('cancelled_provider')
    expect(detail?.providerCategoryId).toBe(rows[0]!.context.category_id)
    expect(detail?.cancellationReason ?? null).toBe('Doença.')
  })

  it('the email searches what the booking page searches: the booked service\'s category, zone, day and party size', async () => {
    // A parceiro whose booked service sits in another category than its
    // main one (a DJ that also films, say). The page searches the
    // service's category; the email, sent by claimAndSend, does too.
    const OUTBOX = '.outbox/test-cancel-47b.jsonl'
    process.env.MAIL_OUTBOX = OUTBOX
    await rm(OUTBOX, { force: true })
    const { otherServiceId, otherCategory } = await asSystem(async (c) => {
      const main = (await c.query<{ category_id: string }>(`select category_id from providers where id = $1`, [provider])).rows[0]!
      const other = (await c.query<{ id: string }>(
        `select id from categories where default_supplier_type = 'service' and is_assignable and id <> $1
          order by slug limit 1`, [main.category_id])).rows[0]!
      const existing = await c.query<{ id: string }>(
        `select id from services where provider_id = $1 and category_id = $2 limit 1`, [provider, other.id])
      const id = existing.rows[0]?.id ?? (await c.query<{ id: string }>(
        `insert into services (provider_id, category_id, name, price_mode, price_minor)
         values ($1, $2, 'Vídeo do evento', 'exact', 15000000) returning id`, [provider, other.id])).rows[0]!.id
      // Earlier files leave pending rows; the claim takes the oldest first.
      await c.query(`update notification_outbox set status = 'sent', sent_at = now() where status in ('pending', 'sending')`)
      return { otherServiceId: id, otherCategory: other.id }
    })
    const made = await requestBooking(ANA, {
      providerId: provider, serviceId: otherServiceId, ...slot(), partySize: 80,
      clientPhone: '+244923000090', acceptsLegal: true,
    })
    if (!made.ok) throw new Error(`request failed: ${made.reason}`)
    expect(await transition(OWNER, made.bookingId, 'accepted')).toEqual({ ok: true })
    expect(await transition(OWNER, made.bookingId, 'confirmed')).toEqual({ ok: true })
    expect(await transition(OWNER, made.bookingId, 'cancelled_provider', undefined, 'Avaria.')).toEqual({ ok: true })

    const detail = await bookingDetail(ANA, made.bookingId)
    expect(detail?.serviceCategoryId).toBe(otherCategory)

    await claimAndSend(500)
    const anaEmail = await asSystem(async (c) =>
      (await c.query<{ email: string }>(`select email from profiles where id = $1`, [ANA])).rows[0]!.email)
    const raw = await readFile(OUTBOX, 'utf8').catch(() => '')
    const mails = raw.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as { to: string; subject: string; text: string })
      .filter((m) => m.to === anaEmail && m.subject.startsWith('Reserva cancelada') && m.text.includes(made.bookingId))
    expect(mails).toHaveLength(1)
    const link = mails[0]!.text.split('\n').find((l) => l.includes('/procurar?'))!
    const url = new URL(link)
    expect(url.searchParams.get('categoria')).toBe(otherCategory)
    expect(url.searchParams.get('zona')).toBe(detail?.providerLocationId)
    expect(url.searchParams.get('pessoas')).toBe('80')
    expect(url.searchParams.get('data')).toBeTruthy()
    await rm(OUTBOX, { force: true })
  })
})
