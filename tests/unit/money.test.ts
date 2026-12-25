import { describe, expect, it } from 'vitest'
import { formatMinor, formatPrice, parseMajor, priceParts, priceText, priceTransparencyScore } from '@/lib/money'

const NBSP = ' '

describe('parseMajor', () => {
  it('reads pt-AO formatting', () => {
    expect(parseMajor('2.000.000,50')).toBe(200000050n)
    expect(parseMajor('1.500')).toBe(150000n)
    expect(parseMajor('0,05')).toBe(5n)
  })

  it('keeps precision a float would lose', () => {
    // 0.1 + 0.2 !== 0.3 is exactly why prices are never floats.
    expect(parseMajor('0,10') + parseMajor('0,20')).toBe(parseMajor('0,30'))
  })

  it('refuses anything that is not an amount', () => {
    for (const bad of ['', 'grátis', '1,234', '2.000.000,555', '12abc']) {
      expect(() => parseMajor(bad)).toThrow()
    }
  })
})

describe('formatMinor', () => {
  it('groups thousands and keeps cêntimos', () => {
    expect(formatMinor(200000050n)).toBe(`2${NBSP}000${NBSP}000,50${NBSP}Kz`)
    expect(formatMinor(0n)).toBe(`0,00${NBSP}Kz`)
  })

  it('drops trailing cêntimos when compact and exact', () => {
    expect(formatMinor(18000000n, { compact: true })).toBe(`180${NBSP}000${NBSP}Kz`)
    expect(formatMinor(18000050n, { compact: true })).toBe(`180${NBSP}000,50${NBSP}Kz`)
  })

  it('round-trips through parseMajor', () => {
    for (const v of ['180.000', '2.000.000,50', '0,05', '95.000']) {
      expect(formatMinor(parseMajor(v))).toContain(v.split(',')[0]!.replace(/\./g, NBSP))
    }
  })
})

describe('formatPrice', () => {
  it('renders every mode in the spectrum', () => {
    expect(formatPrice({ mode: 'exact', minor: 18000000n })).toBe(`180${NBSP}000${NBSP}Kz`)
    expect(formatPrice({ mode: 'from', minor: 9500000n })).toBe(`desde 95${NBSP}000${NBSP}Kz`)
    expect(formatPrice({ mode: 'range', minor: 35000000n, maxMinor: 62000000n }))
      .toBe(`350${NBSP}000${NBSP}Kz – 620${NBSP}000${NBSP}Kz`)
    expect(formatPrice({ mode: 'on_request' })).toBe('Sob consulta')
  })
})

describe('priceTransparencyScore', () => {
  it('ranks concrete pricing above negotiation', () => {
    expect(priceTransparencyScore({ mode: 'exact', minor: 1n }))
      .toBeGreaterThan(priceTransparencyScore({ mode: 'range', minor: 1n, maxMinor: 2n }))
    expect(priceTransparencyScore({ mode: 'from', minor: 1n }))
      .toBeGreaterThan(priceTransparencyScore({ mode: 'on_request' }))
  })
})

describe('sumMinor and multiplyMinor (slice 51)', () => {
  it('adds amounts in bigint, treating missing ones as nothing', async () => {
    const { sumMinor } = await import('@/lib/money')
    expect(sumMinor([150_000n, null, 2_500n, undefined])).toBe(152_500n)
    expect(sumMinor([])).toBe(0n)
    // Past 2^53, where a JS number would already have lost a cêntimo.
    expect(sumMinor([9_007_199_254_740_993n, 1n])).toBe(9_007_199_254_740_994n)
  })
  it('multiplies a unit price by a whole quantity only', async () => {
    const { multiplyMinor } = await import('@/lib/money')
    expect(multiplyMinor(450_000n, 3)).toBe(1_350_000n)
    expect(multiplyMinor(450_000n, 0)).toBe(0n)
    expect(multiplyMinor(5_000_00n, 180n)).toBe(900_000_00n)
    expect(() => multiplyMinor(450_000n, 1.5)).toThrow()
    expect(() => multiplyMinor(450_000n, -1)).toThrow()
    expect(() => multiplyMinor(450_000n, Number.NaN)).toThrow()
  })
})

describe('priceParts (slice 74: one price format, always with its unit)', () => {
  const parts = (price: Parameters<typeof priceParts>[0], opts?: Parameters<typeof priceParts>[1]) => priceParts(price, opts)

  it('sets whole Kwanzas without «,00» and keeps the unit apart', () => {
    expect(parts({ mode: 'exact', minor: 45000000n }, { unit: 'evento' })).toEqual({
      prefix: null, amount: `450${NBSP}000${NBSP}Kz`, unit: '/ evento', minimum: null, onRequest: false,
    })
  })

  it('says «a partir de» for a from-price and keeps cêntimos when there are any', () => {
    const p = parts({ mode: 'from', minor: 1500050n }, { unit: 'pessoa', minimum: 50 })
    expect(p.prefix).toBe('a partir de')
    expect(p.amount).toBe(`15${NBSP}000,50${NBSP}Kz`)
    expect(p.minimum).toBe('mín. 50')
    expect(priceText(p)).toBe(`a partir de 15${NBSP}000,50${NBSP}Kz / pessoa · mín. 50`)
  })

  it('draws a range as one amount', () => {
    expect(parts({ mode: 'range', minor: 350000000n, maxMinor: 620000000n }).amount)
      .toBe(`3${NBSP}500${NBSP}000${NBSP}Kz – 6${NBSP}200${NBSP}000${NBSP}Kz`)
  })

  it('a price on request carries no unit, and neither does no price at all', () => {
    for (const p of [parts({ mode: 'on_request' }, { unit: 'evento', minimum: 10 }), parts(null), parts(undefined)]) {
      expect(p).toEqual({ prefix: null, amount: 'Sob consulta', unit: null, minimum: null, onRequest: true })
      expect(priceText(p)).toBe('Sob consulta')
    }
  })

  it('leaves out a minimum of one, which says nothing', () => {
    expect(parts({ mode: 'exact', minor: 100n }, { unit: 'hora', minimum: 1 }).minimum).toBeNull()
    expect(parts({ mode: 'exact', minor: 100n }, { minimum: 0 }).minimum).toBeNull()
  })

  it('never goes through a float: a price past 2^53 cêntimos keeps every digit', () => {
    expect(parts({ mode: 'exact', minor: 9007199254740993n }).amount).toBe(`90${NBSP}071${NBSP}992${NBSP}547${NBSP}409,93${NBSP}Kz`)
  })
})
