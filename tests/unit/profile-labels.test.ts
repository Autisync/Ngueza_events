import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { Price } from '@/lib/money'
import {
  TRUST_MIN_SAMPLE, completedLabel, factRow, headlinePrice, pickedAcknowledgement, profileLinks, publicRatingAverage,
  pickSpace, ratingSummary, responseTimeLabel, type HeadlineService,
} from '@/lib/profile-labels'

/** Slice 75: what the parceiro profile says, from facts the database decided. */

// The seeded price_units order (0050): evento 10, dia 20, hora 30, pessoa 40.
const ORDER: Record<string, number> = { evento: 10, dia: 20, hora: 30, pessoa: 40 }
const svc = (price: Price, unit = 'evento', extra: Partial<HeadlineService> = {}): HeadlineService => ({
  price, priceUnitLabel: unit, priceCountsPeople: unit === 'pessoa', priceUnitOrder: ORDER[unit] ?? 0, minCapacity: null, ...extra,
})

describe('headlinePrice', () => {
  it('is the one price as it is, with its unit, when there is one priced service', () => {
    expect(headlinePrice([svc({ mode: 'exact', minor: 180000000n })]))
      .toEqual({ price: { mode: 'exact', minor: 180000000n }, unit: 'evento', minimum: null })
  })

  it('is the lowest of one unit, «a partir de», when there are more, compared as bigint', () => {
    // 9 007 199 254 740 993 cêntimos is past Number's exact range: a float
    // comparison would call the two equal.
    const h = headlinePrice([
      svc({ mode: 'exact', minor: 9007199254740993n }, 'evento'),
      svc({ mode: 'exact', minor: 9007199254740992n }, 'evento'),
      svc({ mode: 'on_request' }, 'evento'),
    ])
    expect(h).toEqual({ price: { mode: 'from', minor: 9007199254740992n }, unit: 'evento', minimum: null })
  })

  it('never compares amounts across units: a venue leads with its hire, not a menu per person (review 4)', () => {
    const hire = svc({ mode: 'exact', minor: 180000000n }, 'evento')
    const menu = svc({ mode: 'exact', minor: 1500000n }, 'pessoa', { minCapacity: 50 })
    expect(headlinePrice([menu, hire])).toEqual({ price: { mode: 'exact', minor: 180000000n }, unit: 'evento', minimum: null })
    // A price for the whole booking before one per hour, in the price_units order.
    expect(headlinePrice([svc({ mode: 'exact', minor: 2500000n }, 'hora'), svc({ mode: 'exact', minor: 30000000n }, 'evento')]))
      .toEqual({ price: { mode: 'exact', minor: 30000000n }, unit: 'evento', minimum: null })
    // Per person only when nothing else is priced; then with its minimum.
    expect(headlinePrice([menu, svc({ mode: 'on_request' }, 'evento')]))
      .toEqual({ price: { mode: 'exact', minor: 1500000n }, unit: 'pessoa', minimum: 50 })
  })

  it('reads a range or a «from» by its lower end, «a partir de»', () => {
    expect(headlinePrice([svc({ mode: 'range', minor: 350000000n, maxMinor: 620000000n })]))
      .toMatchObject({ price: { mode: 'from', minor: 350000000n } })
    expect(headlinePrice([svc({ mode: 'from', minor: 90000000n })]))
      .toMatchObject({ price: { mode: 'from', minor: 90000000n } })
  })

  it('carries the minimum only for a price per person', () => {
    expect(headlinePrice([svc({ mode: 'exact', minor: 1500000n }, 'pessoa', { minCapacity: 50 })]))
      .toEqual({ price: { mode: 'exact', minor: 1500000n }, unit: 'pessoa', minimum: 50 })
    expect(headlinePrice([svc({ mode: 'exact', minor: 1500000n }, 'evento', { minCapacity: 50 })])).toMatchObject({ minimum: null })
  })

  it('tells «sob consulta» (the parceiro said so) from no price published at all (review 6)', () => {
    expect(headlinePrice([])).toBeNull()
    expect(headlinePrice([svc({ mode: 'on_request' })])).toBe('on_request')
  })
})

describe('pickedAcknowledgement', () => {
  it('names the day and the space, and the database’s answer', () => {
    expect(pickedAcknowledgement('2026-12-29', '2026-12-25', 'Salão Principal', true))
      .toBe('Escolheu ter., 29 dez — Salão Principal está disponível.')
    expect(pickedAcknowledgement('2037-12-15', '2026-12-25', 'Salão Principal', false))
      .toBe('Escolheu ter., 15 dez 2037 — Salão Principal não está disponível nesse dia.')
  })

  it('needs no gender agreement with the space’s name', () => {
    const text = pickedAcknowledgement('2027-01-05', '2026-12-25', 'Área Coberta', false)!
    expect(text).toBe('Escolheu ter., 5 jan 2027 — Área Coberta não está disponível nesse dia.')
    expect(text).not.toMatch(/ocupad|livre/)
  })

  it('is null for a day that does not exist', () => {
    expect(pickedAcknowledgement('2027-02-29', '2026-12-25', 'Salão', true)).toBeNull()
  })
})

describe('trust facts, words only from a sample', () => {
  it('the sample is 3, as in provider_trust_facts (0073)', () => {
    expect(TRUST_MIN_SAMPLE).toBe(3)
    const sql = readFileSync('supabase/migrations/0073_provider_trust_facts.sql', 'utf8')
    expect(sql).toMatch(/c\.n >= 3/)
    expect(sql).toMatch(/r\.n >= 3/)
  })

  it('says the response time in hours, then days, and what it is based on (review 7)', () => {
    const basis = ', com base nos pedidos dos últimos 12 meses.'
    expect(responseTimeLabel(1)).toBe(`Responde normalmente em cerca de 1 hora${basis}`)
    expect(responseTimeLabel(3)).toBe(`Responde normalmente em cerca de 3 horas${basis}`)
    expect(responseTimeLabel(23)).toBe(`Responde normalmente em cerca de 23 horas${basis}`)
    expect(responseTimeLabel(24)).toBe(`Responde normalmente em cerca de 1 dia${basis}`)
    expect(responseTimeLabel(47)).toBe(`Responde normalmente em cerca de 2 dias${basis}`)
    expect(responseTimeLabel(5)).not.toMatch(/pelos pedidos/)
  })

  it('says nothing without a number', () => {
    expect(responseTimeLabel(null)).toBeNull()
    expect(responseTimeLabel(undefined)).toBeNull()
    expect(responseTimeLabel(0)).toBeNull()
    expect(responseTimeLabel(Number.POSITIVE_INFINITY)).toBeNull()
  })

  it('counts completed bookings only from 3', () => {
    expect(completedLabel(null)).toBeNull()
    expect(completedLabel(2)).toBeNull()
    expect(completedLabel(3)).toBe('3 reservas concluídas na NGUEZA')
    expect(completedLabel(120)).toBe('120 reservas concluídas na NGUEZA')
  })

  it('shows the average of reviews from 3, the count alone under that', () => {
    expect(ratingSummary(null, 0)).toEqual({ average: null, count: 'Ainda sem avaliações', countShort: 'Sem avaliações', any: false })
    expect(ratingSummary(5, 1)).toEqual({ average: null, count: '1 avaliação de reservas concluídas', countShort: '1 avaliação', any: true })
    expect(ratingSummary(4.5, 2).average).toBeNull()
    expect(ratingSummary(4.8, 3)).toEqual({ average: '4,8', count: '3 avaliações de reservas concluídas', countShort: '3 avaliações', any: true })
  })

  it('gives structured data no average under the sample either', () => {
    expect(publicRatingAverage(5, 2)).toBeNull()
    expect(publicRatingAverage(4.7, 3)).toBe(4.7)
    expect(publicRatingAverage(null, 10)).toBeNull()
  })
})

describe('factRow', () => {
  it('is one line: capacity, declared years, place', () => {
    expect(factRow({ spaceCapacities: [120, 300, null], serviceCapacities: [], yearsDeclared: 8, place: 'Talatona' }))
      .toEqual(['Até 300 pessoas', '8 anos de actividade (declarado)', 'Talatona'])
  })

  it('takes a venue’s capacity from its spaces, never from a service such as a menu (review 3)', () => {
    expect(factRow({ spaceCapacities: [250], serviceCapacities: [250, 300], yearsDeclared: null, place: null }))
      .toEqual(['Até 250 pessoas'])
  })

  it('uses what a service declares only when no space has a capacity', () => {
    expect(factRow({ spaceCapacities: [], serviceCapacities: [80, 200], yearsDeclared: null, place: null }))
      .toEqual(['Até 200 pessoas'])
    expect(factRow({ spaceCapacities: [null], serviceCapacities: [150], yearsDeclared: null, place: null }))
      .toEqual(['Até 150 pessoas'])
  })

  it('leaves out what is unknown, and says one year in the singular', () => {
    expect(factRow({ spaceCapacities: [null], serviceCapacities: [], yearsDeclared: 1, place: undefined }))
      .toEqual(['1 ano de actividade (declarado)'])
    expect(factRow({ spaceCapacities: [], serviceCapacities: [], yearsDeclared: null, place: '' })).toEqual([])
  })
})

describe('profileLinks: the visitor’s day survives the sign-in gate and the quote request (review 1)', () => {
  const base = { slug: 'dj-kiko', categoryId: 'c1', locationId: 'l1' }

  it('a service profile keeps the asked day on the way back, with no space', () => {
    const { bookingReturn, quote } = profileLinks({ ...base, askedDate: '2037-12-15', picked: null })
    expect(bookingReturn).toBe('/fornecedor/dj-kiko?mes=2037-12&data=2037-12-15#reservar')
    expect(new URL(quote, 'https://x').searchParams.get('data')).toBe('2037-12-15')
    expect(quote).toBe('/pedir-orcamento?categoria=c1&zona=l1&data=2037-12-15')
  })

  it('a venue keeps the day and the space', () => {
    const { bookingReturn } = profileLinks({ ...base, askedDate: '2037-12-15', picked: { date: '2037-12-15', spaceId: 's1' } })
    expect(bookingReturn).toBe('/fornecedor/dj-kiko?mes=2037-12&data=2037-12-15&espaco=s1#reservar')
  })

  it('with no day, back to the booking panel and a plain quote request', () => {
    expect(profileLinks({ ...base, askedDate: undefined, picked: null }))
      .toEqual({ bookingReturn: '/fornecedor/dj-kiko#reservar', quote: '/pedir-orcamento?categoria=c1&zona=l1' })
  })
})

describe('pickSpace', () => {
  // Centro Kianda: Sala A and Sala B; Sala A taken on the picked day.
  const spaceIds = ['sala-a', 'sala-b']
  const answers = [{ resourceId: 'sala-a', free: false }, { resourceId: 'sala-b', free: true }]

  it('with no space asked (the panel\'s «Qualquer espaço livre»), answers for the first free one', () => {
    expect(pickSpace({ spaceIds, asked: '', answers }))
      .toEqual({ id: 'sala-b', free: true, alsoFree: [], allTaken: false })
    expect(pickSpace({ spaceIds, asked: undefined, answers })?.id).toBe('sala-b')
  })

  it('with a taken space asked, says so and still names the free one, so a taken room never hides a free one', () => {
    expect(pickSpace({ spaceIds, asked: 'sala-a', answers }))
      .toEqual({ id: 'sala-a', free: false, alsoFree: ['sala-b'], allTaken: false })
  })

  it('ignores a space that is not this venue\'s', () => {
    expect(pickSpace({ spaceIds, asked: 'elsewhere', answers })?.id).toBe('sala-b')
  })

  it('tells a whole venue taken from one room taken', () => {
    const none = [{ resourceId: 'sala-a', free: false }, { resourceId: 'sala-b', free: false }]
    expect(pickSpace({ spaceIds, answers: none })).toEqual({ id: 'sala-a', free: false, alsoFree: [], allTaken: true })
  })

  it('treats a space the database gave no answer for as not free, and has nothing to pick without spaces', () => {
    expect(pickSpace({ spaceIds, answers: [] })).toEqual({ id: 'sala-a', free: false, alsoFree: [], allTaken: true })
    expect(pickSpace({ spaceIds: [], answers })).toBeNull()
  })
})
