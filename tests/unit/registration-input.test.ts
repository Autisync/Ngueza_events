import { describe, expect, it } from 'vitest'
import {
  OFFERS, OFFER_LABEL, PREFILLED_WEEK, parseOffers, planRegistration, type Offer,
} from '@/lib/registration-input'

/**
 * Slice 59d, D10: what «O que oferece?» decides. The database still judges
 * the supplier type (providers_guard_behaviour, 0047); these say which
 * field to fix before it has to.
 */

describe('parseOffers', () => {
  it('keeps known answers, once each, in a fixed order', () => {
    expect(parseOffers(['home', 'venue', 'home', 'nada', 7])).toEqual(['venue', 'home'])
    expect(parseOffers([])).toEqual([])
  })
})

describe('planRegistration', () => {
  const plan = (offers: Offer[], mode: 'venue' | 'service' | 'either', hasAddress = true) =>
    planRegistration(offers, mode, hasAddress)

  it('refuses nothing ticked', () => {
    expect(plan([], 'either')).toEqual({ ok: false, error: 'oferta' })
  })

  it('a category for spaces needs «Um espaço…»; one for services refuses it; «either» follows it', () => {
    expect(plan(['premises'], 'venue')).toEqual({ ok: false, error: 'oferta_espaco' })
    expect(plan(['venue'], 'service')).toEqual({ ok: false, error: 'oferta_sem_espaco' })
    expect(plan(['venue', 'home'], 'service')).toEqual({ ok: false, error: 'oferta_sem_espaco' })
    const either = plan(['venue'], 'either')
    expect(either.ok && either.plan.supplierType).toBe('venue')
    const eitherService = plan(['premises'], 'either')
    expect(eitherService.ok && eitherService.plan.supplierType).toBe('service')
  })

  it('a space for events: venue, morada required, street public, no hours pre-filled', () => {
    expect(plan(['venue'], 'venue')).toEqual({
      ok: true,
      plan: { supplierType: 'venue', addressRequired: true, addressVisibility: 'public', takesAreas: false, prefillHours: false },
    })
  })

  it('a space that also takes appointments gets the hours, and stays public', () => {
    expect(plan(['venue', 'premises'], 'either')).toEqual({
      ok: true,
      plan: { supplierType: 'venue', addressRequired: true, addressVisibility: 'public', takesAreas: false, prefillHours: true },
    })
  })

  it('appointments at the premises: service, morada required, street after a booking', () => {
    expect(plan(['premises'], 'service')).toEqual({
      ok: true,
      plan: { supplierType: 'service', addressRequired: true, addressVisibility: 'after_booking', takesAreas: false, prefillHours: true },
    })
  })

  it('home visits only: the area only, «Onde atende» kept, no morada needed', () => {
    expect(plan(['home'], 'service', false)).toEqual({
      ok: true,
      plan: { supplierType: 'service', addressRequired: false, addressVisibility: 'area_only', takesAreas: true, prefillHours: true },
    })
  })

  it('online only, or home and online: the area only, no morada needed', () => {
    const remote = plan(['remote'], 'service', false)
    expect(remote.ok && remote.plan).toMatchObject({ addressRequired: false, addressVisibility: 'area_only', takesAreas: false })
    const both = plan(['home', 'remote'], 'service', false)
    expect(both.ok && both.plan).toMatchObject({ addressRequired: false, addressVisibility: 'area_only', takesAreas: true })
  })

  it('premises and home: the street after a booking, and the areas', () => {
    const r = plan(['premises', 'home'], 'service')
    expect(r.ok && r.plan).toMatchObject({ addressVisibility: 'after_booking', takesAreas: true, addressRequired: true })
  })

  it('names the morada when the answers need one', () => {
    expect(plan(['venue'], 'venue', false)).toEqual({ ok: false, error: 'addressLine' })
    expect(plan(['premises', 'remote'], 'service', false)).toEqual({ ok: false, error: 'addressLine' })
  })
})

describe('the pre-filled week and the labels', () => {
  it('is Monday to Saturday, 08:00 to 18:00', () => {
    expect(PREFILLED_WEEK).toEqual([1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, opens: '08:00', closes: '18:00' })))
  })

  it('labels every answer, in pt-AO, without «fornecedor»', () => {
    for (const o of OFFERS) expect(OFFER_LABEL[o]).toMatch(/\S/)
    expect(Object.values(OFFER_LABEL).join(' ')).not.toMatch(/fornecedor/i)
    expect(OFFER_LABEL.venue).toBe('Um espaço para eventos, reservado por dia')
  })
})
