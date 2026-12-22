import { beforeEach, describe, expect, it } from 'vitest'
import { cancellationTally, replacementSearchHref } from '@/lib/booking-labels'
import { CANCELLATION_BOUNDS, parseCancellationSettings } from '@/lib/settings'
import { parseFlagCursor } from '@/lib/cancellations'
import { render } from '@/lib/notify'

/** Slice 47b: the pure parts of a parceiro's cancellation record. */

describe('cancellationTally', () => {
  it('says the two numbers, singular and plural, never a percentage', () => {
    expect(cancellationTally(1, 40)).toBe('1 cancelamento em 40 reservas confirmadas')
    expect(cancellationTally(0, 12)).toBe('0 cancelamentos em 12 reservas confirmadas')
    expect(cancellationTally(2, 1)).toBe('2 cancelamentos em 1 reserva confirmada')
    expect(cancellationTally(3, 40)).not.toMatch(/%/)
  })

  it('groups thousands the Portuguese way', () => {
    // pt-PT groups from five digits: 1500, but 15 000.
    expect(cancellationTally(12, 1500)).toBe('12 cancelamentos em 1500 reservas confirmadas')
    expect(cancellationTally(12, 15000)).toMatch(/^12 cancelamentos em 15\s000 reservas confirmadas$/)
  })
})

describe('replacementSearchHref', () => {
  const NOW = new Date('2037-03-01T12:00:00Z')

  it('searches the same category and zone on the same Luanda day', () => {
    const href = replacementSearchHref({
      startsAt: '2037-04-01T23:30:00Z', categoryId: 'cat-1', locationId: 'loc-1', partySize: 120,
    }, NOW)
    const url = new URL(href, 'https://x.ao')
    expect(url.pathname).toBe('/procurar')
    // 23:30 UTC is 00:30 the next day in Luanda.
    expect(url.searchParams.get('data')).toBe('2037-04-02')
    expect(url.searchParams.get('categoria')).toBe('cat-1')
    expect(url.searchParams.get('zona')).toBe('loc-1')
    expect(url.searchParams.get('pessoas')).toBe('120')
  })

  it('leaves out a day already past, and whatever is unknown', () => {
    expect(replacementSearchHref({ startsAt: '2037-02-01T10:00:00Z', categoryId: 'cat-1' }, NOW))
      .toBe('/procurar?categoria=cat-1')
    expect(replacementSearchHref({ startsAt: '2037-02-01T10:00:00Z' }, NOW)).toBe('/procurar')
  })
})

describe('parseCancellationSettings', () => {
  it('takes whole numbers within each bound', () => {
    expect(parseCancellationSettings({ threshold: '2', windowDays: ' 90 ', publicMinBookings: '10' }))
      .toEqual({ threshold: 2, windowDays: 90, publicMinBookings: 10 })
    const { threshold, windowDays, publicMinBookings } = CANCELLATION_BOUNDS
    expect(parseCancellationSettings({
      threshold: String(threshold.max), windowDays: String(windowDays.min), publicMinBookings: String(publicMinBookings.max),
    })).toEqual({ threshold: 50, windowDays: 7, publicMinBookings: 1000 })
  })

  it('refuses the whole form if any value is out of bounds or not a whole number', () => {
    const ok = { threshold: '2', windowDays: '90', publicMinBookings: '10' }
    for (const bad of [
      { threshold: '1' }, { threshold: '51' }, { windowDays: '6' }, { windowDays: '731' },
      { publicMinBookings: '0' }, { publicMinBookings: '1001' }, { threshold: '2.5' }, { windowDays: '' },
      { publicMinBookings: null }, { threshold: '1e1' }, { windowDays: '-90' },
    ]) {
      expect(parseCancellationSettings({ ...ok, ...bad })).toBeNull()
    }
  })
})

describe('parseFlagCursor', () => {
  it('reads the cursor the queue writes', () => {
    expect(parseFlagCursor('2037-01-02T03:04:05.123456Z|42')).toEqual({ at: '2037-01-02T03:04:05.123456Z', id: '42' })
  })
  it('ignores anything else', () => {
    for (const raw of [undefined, null, '', '42', '2037-01-02|42', '2037-01-02T03:04:05.123456Z|x', "x' or 1=1"]) {
      expect(parseFlagCursor(raw)).toBeNull()
    }
  })
})

describe('the client is told at once (booking_cancelled_provider)', () => {
  beforeEach(() => {
    process.env.NEXT_PUBLIC_SITE_URL = 'https://ngueza.co.ao'
  })

  it('hands the client the same search on the same day, the booking page, and a way to ask for help', () => {
    const mail = render('booking_cancelled_provider', {
      booking_id: '9a1b2c3d-0000-0000-0000-000000000000',
      provider_id: 'p1', provider_name: 'DJ Kiala', provider_slug: 'dj-kiala',
      starts_at: '2099-06-10T18:00:00Z', ends_at: '2099-06-10T23:00:00Z', from_status: 'confirmed',
      category_id: 'cat-dj', location_id: 'loc-talatona',
    })
    expect(mail.subject).toBe('Reserva cancelada — DJ Kiala')
    expect(mail.text).toContain('DJ Kiala cancelou a sua reserva')
    expect(mail.text).toContain('https://ngueza.co.ao/procurar?data=2099-06-10&zona=loc-talatona&categoria=cat-dj')
    expect(mail.text).toContain('/reservas/9a1b2c3d-0000-0000-0000-000000000000')
    expect(mail.replyTo).toBeTruthy()
    // No word about penalties or fees: there are none.
    expect(mail.text).not.toMatch(/penaliza|multa|comiss/i)
  })
})
