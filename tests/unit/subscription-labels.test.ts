import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  accountSinceNote, formatDay, isCalendarDay, luandaDay, parseLaunchDay, parseLaunchReason, parsePlanInput, perPeriod,
  subscriptionLine, type SubscriptionState,
} from '@/lib/subscription-labels'

/** Slice 72: the words for the free period, and what an administrator types. */

const state = (over: Partial<SubscriptionState>): SubscriptionState => ({
  status: 'free_period', launchOn: null, parceiroSince: null, freeLastDay: null, activeLastDay: null, planName: null, ...over,
})

describe('the team\'s list: the day the account joined', () => {
  it('names it on a later business, whose free period counts from the account\'s first', () => {
    // Registered 1 February 2027; the account's first business, 1 November 2026.
    expect(accountSinceNote('2027-02-01T09:00:00.000Z', '2026-11-01'))
      .toBe('conta de parceiro desde 1 de novembro de 2026')
  })

  it('says nothing on the account\'s first business, read as a Luanda day', () => {
    expect(accountSinceNote('2026-11-01T09:00:00.000Z', '2026-11-01')).toBeNull()
    // 23:30 UTC on 10 January is already 11 January in Luanda.
    expect(luandaDay('2027-01-10T23:30:00.000Z')).toBe('2027-01-11')
    expect(accountSinceNote('2027-01-10T23:30:00.000Z', '2027-01-11')).toBeNull()
    expect(accountSinceNote('2027-01-10T23:30:00.000Z', null)).toBeNull()
  })
})

describe('the parceiro\'s line', () => {
  it('says the free period starts at launch while launch day is unset', () => {
    expect(subscriptionLine(state({}))).toBe('Período gratuito começa no lançamento')
  })

  it('names the last free day once launch day is set', () => {
    expect(subscriptionLine(state({ launchOn: '2026-12-15', freeLastDay: '2027-03-15' })))
      .toBe('Gratuito até 15 de março de 2027')
  })

  it('says the free period ended, calmly, once it has', () => {
    expect(subscriptionLine(state({ status: 'lapsed', launchOn: '2026-12-15', freeLastDay: '2027-03-15' })))
      .toBe('Período gratuito terminou a 15 de março de 2027')
  })

  it('names the last paid day for an active subscription', () => {
    expect(subscriptionLine(state({
      status: 'active', launchOn: '2026-12-15', freeLastDay: '2027-03-15', activeLastDay: '2027-04-14',
    }))).toBe('Subscrição activa até 14 de abril de 2027')
  })

  it('never promises anything for ever', () => {
    for (const s of ['free_period', 'active', 'lapsed'] as const) {
      expect(subscriptionLine(state({ status: s, launchOn: '2026-12-15', freeLastDay: '2027-03-15' })))
        .not.toMatch(/sempre|ilimitad/i)
    }
  })
})

describe('days', () => {
  it('formats a Luanda day in Portuguese, without a time zone', () => {
    expect(formatDay('2027-01-01')).toBe('1 de janeiro de 2027')
    expect(formatDay('2027-12-31')).toBe('31 de dezembro de 2027')
  })

  it('knows a real calendar day', () => {
    expect(isCalendarDay('2028-02-29')).toBe(true)
    expect(isCalendarDay('2027-02-29')).toBe(false)
    expect(isCalendarDay('2027-13-01')).toBe(false)
    expect(isCalendarDay('15/12/2026')).toBe(false)
  })

  it('accepts a launch day only within the database\'s bounds', () => {
    expect(parseLaunchDay('2026-12-15')).toBe('2026-12-15')
    expect(parseLaunchDay(' 2026-12-15 ')).toBe('2026-12-15')
    expect(parseLaunchDay('2025-12-31')).toBeNull()
    expect(parseLaunchDay('2040-12-31')).toBe('2040-12-31')
    expect(parseLaunchDay('2041-01-01')).toBeNull()
    expect(parseLaunchDay('2207-12-15')).toBeNull()
    expect(parseLaunchDay('')).toBeNull()
    expect(parseLaunchDay(null)).toBeNull()
  })

  it('wants a reason of 10 to 500 characters to move launch day', () => {
    expect(parseLaunchReason('curto')).toBeNull()
    expect(parseLaunchReason('   ')).toBeNull()
    expect(parseLaunchReason('  Adiado pela inauguração.  ')).toBe('Adiado pela inauguração.')
    expect(parseLaunchReason('x'.repeat(501))).toBeNull()
  })
})

describe('plans', () => {
  it('reads a price in Kwanza into cêntimos, as a bigint', () => {
    const r = parsePlanInput({ name: ' Essencial ', price: '15.000', period: '1', active: true })
    expect(r).toEqual({ ok: true, plan: { name: 'Essencial', priceMinor: 1_500_000n, periodMonths: 1, isActive: true } })
    const cents = parsePlanInput({ name: 'Anual', price: '150.000,50', period: '12', active: true })
    expect(cents.ok && cents.plan.priceMinor).toBe(15_000_050n)
  })

  it('accepts a free plan', () => {
    const r = parsePlanInput({ name: 'Lançamento', price: '0', period: '3', active: true })
    expect(r.ok && r.plan.priceMinor).toBe(0n)
  })

  it('names the first wrong field', () => {
    expect(parsePlanInput({ name: 'x', price: '1', period: '1', active: true })).toEqual({ ok: false, field: 'name' })
    expect(parsePlanInput({ name: 'Plano', price: 'abc', period: '1', active: true })).toEqual({ ok: false, field: 'price' })
    expect(parsePlanInput({ name: 'Plano', price: '-5', period: '1', active: true })).toEqual({ ok: false, field: 'price' })
    expect(parsePlanInput({ name: 'Plano', price: '1.000.000.001', period: '1', active: true })).toEqual({ ok: false, field: 'price' })
    expect(parsePlanInput({ name: 'Plano', price: '1', period: '2', active: true })).toEqual({ ok: false, field: 'period' })
  })

  it('says the period', () => {
    expect(perPeriod(1)).toBe('por mês')
    expect(perPeriod(3)).toBe('por trimestre')
    expect(perPeriod(6)).toBe('por semestre')
    expect(perPeriod(12)).toBe('por ano')
  })
})

describe('the copy keeps the owner\'s promises (17 Dec 2026)', () => {
  const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => {
    const p = join(dir, f)
    return statSync(p).isDirectory() ? files(p) : /\.(tsx?|md)$/.test(f) ? [p] : []
  })

  it('the home page still says there is no commission on bookings', () => {
    // Worded precisely since slice 43b: no «0%», which reads as «free»
    // once parceiros pay a subscription after the launch period. Since
    // slice 76 the promise lives in the parceiro band only: the trust row
    // now carries facts a client can check (plan §4.2 item 5).
    const home = readFileSync('app/page.tsx', 'utf8').replace(/\s+/g, ' ')
    expect(home).toMatch(/Sem comissão sobre as reservas/)
    expect(home).not.toMatch(/0%/)
  })

  it('nothing a person reads promises a free listing for ever', () => {
    const offending = [...files('app'), ...files('lib')].filter((f) =>
      /(gr[aá]tis|gratuit[oa]s?)\s+para\s+sempre|sempre\s+(gr[aá]tis|gratuit)/i.test(readFileSync(f, 'utf8')))
    expect(offending).toEqual([])
  })
})
