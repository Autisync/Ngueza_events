import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  LIMITS, MODULES, PAGES, PAIRS, auditModule, auditPage, checkPairs, composite, contrastRatio, parseColour,
  parseTokens, resolveToken,
} from '@/scripts/check-design-tokens.mjs'

const read = (f: string) => readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8')
const tokens = parseTokens(read('app/globals.css'))

describe('contrast arithmetic (WCAG 2)', () => {
  it('matches the reference values', () => {
    expect(contrastRatio([0, 0, 0, 1], [255, 255, 255, 1])).toBeCloseTo(21, 5)
    expect(contrastRatio([255, 255, 255, 1], [255, 255, 255, 1])).toBe(1)
    // The plan's own figures: white on --azul-600 ≈ 5.8, on --azul-500 ≈ 4.6.
    expect(contrastRatio(parseColour('#ffffff')!, parseColour('#1266b5')!)).toBeCloseTo(5.84, 2)
    expect(contrastRatio(parseColour('#ffffff')!, parseColour('#1877d2')!)).toBeCloseTo(4.56, 2)
  })

  it('reads hex and rgb(), and paints a translucent ground over its backdrop', () => {
    expect(parseColour('#fff')).toEqual([255, 255, 255, 1])
    expect(parseColour('rgb(3 29 54 / 0.72)')).toEqual([3, 29, 54, 0.72])
    expect(parseColour('rgba(255, 255, 255, 50%)')).toEqual([255, 255, 255, 0.5])
    expect(parseColour('var(--x)')).toBeNull()
    expect(composite([0, 0, 0, 0.5], [255, 255, 255, 1])).toEqual([127.5, 127.5, 127.5, 1])
  })
})

describe('the tokens in app/globals.css', () => {
  it('resolve every role to a literal through the ramp', () => {
    expect(resolveToken(tokens, '--cor-accao')).toBe('#1266b5')
    expect(resolveToken(tokens, '--cor-banda')).toBe('#031d36')
    expect(() => resolveToken(tokens, '--cor-inexistente')).toThrow(/unknown token/)
    expect(() => resolveToken({ '--a': 'var(--b)', '--b': 'var(--a)' }, '--a')).toThrow(/cycle/)
  })

  it('clear 4.5:1 on every text/ground pair the design system defines', () => {
    const results = checkPairs(tokens)
    expect(results).toHaveLength(PAIRS.length)
    for (const r of results) expect(r.ratio, `${r.text} on ${r.ground}`).toBeGreaterThanOrEqual(4.5)
  })

  it('fail a pair that would not', () => {
    const lighter = { ...tokens, '--azul-600': '#4a95dc' }
    const worst = checkPairs(lighter)[0]!
    expect(worst.ratio).toBeLessThan(4.5)
    expect(worst.text === '--cor-accao' || worst.ground === '--cor-accao').toBe(true)
  })

  it('primary actions are blue, never the green state colour', () => {
    expect(tokens['--cor-accao']).toBe('var(--azul-600)')
    expect(resolveToken(tokens, '--cor-accao')).not.toBe(resolveToken(tokens, '--bom'))
  })
})

describe('the module audit', () => {
  it('passes a module written on the tokens', () => {
    const { problems, used } = auditModule(`
      /* #fff in a comment is fine */
      .a { color: var(--cor-texto); font-size: var(--texto-sm); border-radius: var(--raio-md); box-shadow: var(--elev-1); }
      .b:hover { border-radius: var(--raio-lg) var(--raio-lg) 0 0; box-shadow: none; font-family: var(--fonte); }`)
    expect(problems).toEqual([])
    expect([...used.fontSizes]).toEqual(['var(--texto-sm)'])
    expect([...used.radii].sort()).toEqual(['var(--raio-lg)', 'var(--raio-md)'])
    expect([...used.shadows]).toEqual(['var(--elev-1)'])
  })

  it('names each way off the tokens', () => {
    const { problems } = auditModule(`
      .a { color: #0b4f8f; background: rgba(6, 43, 77, 0.7); font-size: 0.92rem; border-radius: 9px;
           box-shadow: 0 0 0 2px var(--azul-300); font-family: ui-monospace, monospace; --local: 1px; }`)
    expect(problems).toHaveLength(7)
    expect(problems.join('\n')).toMatch(/colour literal[\s\S]*colour literal[\s\S]*--texto-[\s\S]*--raio-[\s\S]*--elev-[\s\S]*monospace[\s\S]*globals/)
  })

  it('finds inline typography, radius, shadow and hex in a page', () => {
    expect(auditPage(`<p style={{ fontSize: '0.88rem' }}>\n<p className={s.ok}>\n<i style={{ background: '#fff' }} />`))
      .toEqual([`line 1: <p style={{ fontSize: '0.88rem' }}>`, `line 3: <i style={{ background: '#fff' }} />`])
  })
})

describe('the converted visitor modules (plan §5 V2 acceptance)', () => {
  const all = { fontSizes: new Set<string>(), radii: new Set<string>(), shadows: new Set<string>() }
  for (const f of MODULES) {
    it(`${f} is on the tokens`, () => {
      const { problems, used } = auditModule(read(f))
      expect(problems).toEqual([])
      for (const k of Object.keys(all) as (keyof typeof all)[]) used[k].forEach((v: string) => all[k].add(v))
    })
  }
  it('stay within 10 font sizes, 4 radii and 3 shadows together', () => {
    expect(all.fontSizes.size).toBeLessThanOrEqual(LIMITS.fontSizes)
    expect(all.radii.size).toBeLessThanOrEqual(LIMITS.radii)
    expect(all.shadows.size).toBeLessThanOrEqual(LIMITS.shadows)
  })
  it('and the pages that draw them carry no inline font size, radius, shadow or hex', () => {
    for (const f of PAGES) expect(auditPage(read(f)), f).toEqual([])
  })
})
