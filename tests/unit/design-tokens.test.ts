import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  LIMITS, MODULES, MOTION_INFINITE, PAGES, PAIRS, PRIMARY_ACTIONS, RING_FLOOR, RING_PAIRS, auditModule,
  auditMotion, auditPage, auditPrimaries, auditType, checkPairs, composite, contrastRatio, parseColour, parseTokens, resolveToken,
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
    expect(resolveToken(tokens, '--cor-accao')).toBe('#0a56c4')
    expect(resolveToken(tokens, '--cor-banda')).toBe('#041c42')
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
    // The action blue is the page-head band's too since slice 85.
    const blue = ['--cor-accao', '--cor-faixa']
    expect(blue.includes(worst.text) || blue.includes(worst.ground) || worst.where.includes('band')).toBe(true)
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
    expect(problems).toHaveLength(8)
    expect(problems.join('\n'))
      .toMatch(/colour literal[\s\S]*colour literal[\s\S]*--texto-[\s\S]*--raio-[\s\S]*ramp step[\s\S]*--elev-[\s\S]*monospace[\s\S]*globals/)
  })

  // Each of these got past the first version of the guard (review of slice 74).
  it.each([
    ['the font shorthand with a size and monospace', '.a { font: 600 13px/1.2 ui-monospace, monospace; }', /only font: inherit/],
    ['a text shadow', '.a { text-shadow: 0 1px 2px var(--cor-banda); }', /no text shadow/],
    ['a drop-shadow filter', '.a { filter: drop-shadow(0 2px 4px var(--cor-banda)); }', /outside --elev/],
    ['a logical radius property', '.a { border-start-start-radius: 9px; }', /--raio-sm/],
    ['a named colour', '.a { color: white; }', /colour literal/],
    ['another named colour', '.a { background: navy; }', /colour literal/],
    ['oklch()', '.a { color: oklch(50% .1 250); }', /colour literal/],
    ['color-mix()', '.a { color: color-mix(in srgb, var(--cor-accao), black); }', /colour literal/],
    ['a ramp step instead of a role', '.a { color: var(--azul-600); }', /ramp step or retired/],
    ['a retired name', '.a { border-radius: var(--raio); }', /ramp step or retired/],
    ['the mono font token', '.a { font-family: var(--fonte-mono); }', /no monospace/],
    ['a text/ground pair nobody checked', '.a { color: var(--cor-accao-texto); background: var(--cor-livre); }', /not a pair in PAIRS/],
  ])('rejects %s', (_, css, message) => {
    const { problems } = auditModule(css)
    expect(problems.join('\n')).toMatch(message)
  })

  it('leaves strings, urls, masks and words inside names alone', () => {
    expect(auditModule(`
      .a::before { content: 'white'; background: url(/red.svg) no-repeat; white-space: nowrap; }
      .b { -webkit-mask-image: linear-gradient(to right, black 90%, transparent); mask-image: linear-gradient(black, transparent); }
      .c { color: currentColor; background: transparent; border-radius: var(--raio-md) / var(--raio-sm); }`).problems).toEqual([])
  })

  it('finds any inline style, and a quoted hex, in a page', () => {
    expect(auditPage(`<p style={{ fontSize: '0.88rem' }}>\n<p className={s.ok}>\n<i style={{ margin: '0 0 16px' }} />\nconst c = '#fff'`))
      .toEqual([`line 1: <p style={{ fontSize: '0.88rem' }}>`, `line 3: <i style={{ margin: '0 0 16px' }} />`, `line 4: const c = '#fff'`])
  })
  it('allows a photograph\'s stored colour through photoGround() and nothing beside it (slice 79)', () => {
    expect(auditPage(`<div className={s.thumb} style={photoGround(hit.coverColour)}>`)).toEqual([])
    expect(auditPage(`<li style={photoGround(photo.dominantColour)} key={i}>`)).toEqual([])
    // Not a way round the rule: anything else on the line, or another helper, still fails.
    expect(auditPage(`<div style={photoGround(c)} title="x"><p style={{ color: 'red' }}>`)).toHaveLength(1)
    expect(auditPage(`<div style={photoGround({ '--foto-cor': '#ff0000' })}>`)).toHaveLength(1)
    expect(auditPage(`<div style={ground(c)}>`)).toHaveLength(1)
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
  it('and the pages that draw them carry no inline style', () => {
    for (const f of PAGES) expect(auditPage(read(f)), f).toEqual([])
  })
  it('fill every primary action with the action role', () => {
    expect(PRIMARY_ACTIONS.length).toBeGreaterThan(0)
    for (const [f] of PRIMARY_ACTIONS) expect(MODULES).toContain(f)
    expect(auditPrimaries(read)).toEqual([])
  })
  it('and fail a primary action filled green, or one whose rule has gone', () => {
    // The review's case: `.submit { background: var(--cor-livre) }` in auth.module.css.
    const green = (f: string) => read(f).replace(/(\.submit \{[^}]*?)background: var\(--cor-accao\)/, '$1background: var(--cor-livre)')
    expect(green('app/auth.module.css')).toMatch(/\.submit \{[^}]*var\(--cor-livre\)/)
    expect(auditPrimaries(green, [['app/auth.module.css', '.submit']])).toEqual([
      'app/auth.module.css: .submit is a primary action; fill it with var(--cor-accao), not --cor-livre',
    ])
    expect(auditModule(green('app/auth.module.css')).problems.join('\n')).toMatch(/--cor-accao-texto on --cor-livre is not a pair/)
    expect(auditPrimaries(() => '.other { background: var(--cor-accao); }', [['x.css', '.submit']])).toEqual(['x.css: no rule for .submit'])
  })
})

// Slice 80: one motion vocabulary, enforced.
describe('motion on the tokens', () => {
  it('every converted module uses the motion tokens, the parceiro profile included (slice 82)', () => {
    expect(MODULES).toContain('app/fornecedor/[slug]/provider.module.css')
    for (const f of MODULES) {
      expect(auditMotion(read(f), { infinite: MOTION_INFINITE.includes(f) }), f).toEqual([])
    }
  })

  it('names a literal duration, a literal curve, transition: all, a layout transition and an endless loop', () => {
    const out = auditMotion(`
      .a { transition: transform 0.5s var(--ease-out); }
      .b { transition: all var(--duracao-1) ease; }
      .c { transition: height var(--duracao-1) var(--ease-out); }
      .d { animation: x var(--duracao-3) cubic-bezier(0.2, 0.6, 0.4, 1) infinite; }
      @keyframes x { from { transform: scale(0.9); } }`).join('\n')
    expect(out).toMatch(/\.a .*a literal duration/)
    expect(out).toMatch(/\.b .*a literal curve/)
    expect(out).toMatch(/\.b .*transition: all/)
    expect(out).toMatch(/\.c .*a transition on height/)
    expect(out).toMatch(/\.d .*a literal curve/)
    expect(out).toMatch(/\.d .*an endless animation/)
    expect(auditMotion('.s { animation: spin var(--duracao-giro) linear infinite; }', { infinite: true })).toEqual([])
  })

  it('allows a hover transform only inside @media (hover: hover)', () => {
    expect(auditMotion('.a:hover { transform: translateY(var(--elevacao)); }')).toHaveLength(1)
    expect(auditMotion('@media (hover: hover) and (pointer: fine) { .a:hover { transform: translateY(var(--elevacao)); } }')).toEqual([])
    expect(auditMotion('.a:active { transform: scale(var(--pressao)); }')).toEqual([])
  })

  it('defines the motion tokens, and reduced motion takes the movement out of them', () => {
    const css = read('app/globals.css')
    for (const t of ['--duracao-3', '--duracao-giro', '--ease-in-out', '--ease-gaveta', '--pressao', '--pressao-cartao', '--elevacao']) {
      expect(tokens[t], t).toBeDefined()
    }
    expect(css).toMatch(/prefers-reduced-motion: reduce\)\s*{\s*:root\s*{\s*--pressao: 1; --pressao-cartao: 1; --elevacao: 0px;/)
  })
})

describe('the focus ring', () => {
  it(`clears ${RING_FLOOR}:1 on white, a quiet block and both dark grounds`, () => {
    for (const r of checkPairs(tokens, RING_PAIRS)) expect(r.ratio, `${r.text} on ${r.ground}`).toBeGreaterThanOrEqual(RING_FLOOR)
  })

  it('a module may point --cor-anel at a ring role and at nothing else', () => {
    expect(auditModule('.band { --cor-anel: var(--cor-foco-inv); } .card { --cor-anel: var(--cor-foco); }').problems).toEqual([])
    expect(auditModule('.band { --cor-anel: var(--azul-500); }').problems.join()).toMatch(/may only be set to/)
    expect(auditModule('.band { --cor-outra: var(--cor-foco); }').problems.join()).toMatch(/define tokens in app\/globals\.css/)
  })
})

describe('type on every screen (slice 93)', () => {
  it('takes sizes and families from the tokens, in a stylesheet or inline', () => {
    expect(auditType(".a { font-size: var(--texto-sm); font-family: var(--fonte); } .b::after { font-size: 0.8em; }")).toEqual([])
    expect(auditType("<p style={{ margin: 0, fontSize: 'var(--texto-sm)', fontFamily: 'inherit' }}>")).toEqual([])
  })

  it('refuses a size or a family of its own, and says on which line', () => {
    expect(auditType('/* one\n two */\n.a { font-size: 0.92rem; }')).toEqual([expect.stringMatching(/^line 3: font-size: 0\.92rem/)])
    expect(auditType('.a { font-size: clamp(1rem, 2vw, 3rem); }')).toHaveLength(1)
    expect(auditType("<h2 style={{ fontSize: '1.6rem', margin: 0 }}>")).toHaveLength(1)
    expect(auditType('.a { font-family: Georgia, serif; }')).toHaveLength(1)
  })
})

describe('DESIGN.md (slice 93)', () => {
  it('gives every colour the value the stylesheet gives its role', () => {
    const block = read('DESIGN.md').match(/^colors:\n((?: {2}.+\n)+)/m)![1]!
    const colours = [...block.matchAll(/^ {2}([\w-]+): "(#[0-9a-f]{6})"$/gm)]
    expect(colours.length).toBeGreaterThan(15)
    for (const [, name, hex] of colours) expect(resolveToken(tokens, `--cor-${name}`), name).toBe(hex)
  })

  it('gives the titles the sizes the stylesheet gives them', () => {
    const guide = read('DESIGN.md')
    for (const step of ['--texto-3xl', '--texto-2xl', '--texto-xl', '--texto-sm']) expect(guide).toContain(`fontSize: "${tokens[step]}"`)
  })
})
