import { readFileSync } from 'node:fs'
import { createElement as h, isValidElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Button, buttonClass } from '@/app/ui/Button'
import { Chip, ChipCheck, ChipRow } from '@/app/ui/Chip'
import { Price } from '@/app/ui/Price'
import { DateState } from '@/app/ui/DateState'
import { Sheet } from '@/app/ui/Sheet'
import { Rail } from '@/app/ui/Rail'
import { Breadcrumbs } from '@/app/ui/Breadcrumbs'
import { EmptyState } from '@/app/EmptyState'
import { SupplierCard } from '@/app/SupplierCard'
import type { SearchHit } from '@/lib/search'
import { todayInLuanda } from '@/lib/safe'
import { comingSaturday } from '@/lib/date-state'

// Server components, rendered to the HTML a visitor's browser receives.
// None of them may need JavaScript. renderToStaticMarkup drops event
// handlers silently, so the HTML alone cannot prove that: html() first
// walks the element tree the component returns (calling every nested
// function component, as the server would) and fails on any on* prop
// that holds a function. The source checks at the bottom catch the
// other way in, a 'use client' directive or a hook.
type Node = unknown
function handlers(node: Node, path = 'root'): string[] {
  if (Array.isArray(node)) return node.flatMap((n, i) => handlers(n, `${path}[${i}]`))
  if (!isValidElement(node)) return []
  const { type } = node
  const props = (node.props ?? {}) as Record<string, unknown>
  if (typeof type === 'function') return handlers((type as (p: unknown) => Node)(props), `${path}>${type.name}`)
  const own = Object.entries(props)
    .filter(([k, v]) => /^on[A-Z]/.test(k) && typeof v === 'function')
    .map(([k]) => `${path}>${String(type)} ${k}`)
  return own.concat(handlers(props.children, `${path}>${String(type)}`))
}
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => {
  expect(handlers(el)).toEqual([])
  const out = renderToStaticMarkup(el)
  expect(out).not.toMatch(/\son[a-z]+=/i)
  return out
}
const NBSP = '\u00a0'

describe('Button', () => {
  it('is a link with an href and a submit button without one', () => {
    expect(html(h(Button, { href: '/procurar', children: 'Procurar' }))).toBe('<a class="btn primary" href="/procurar">Procurar</a>')
    expect(html(h(Button, { children: 'Enviar' }))).toBe('<button class="btn primary" type="submit">Enviar</button>')
    expect(html(h(Button, { type: 'button', variant: 'quiet', children: 'Voltar' })))
      .toBe('<button class="btn quiet" type="button">Voltar</button>')
  })

  it('has the four variants of the plan, the band variant and a full-width form', () => {
    expect(buttonClass('secondary')).toBe('btn secondary')
    expect(buttonClass('destructive', { block: true })).toBe('btn destructive block')
    expect(buttonClass('onBand', { className: 'extra' })).toBe('btn onBand extra')
  })
})

describe('Chip and ChipRow', () => {
  it('marks the chosen link chip for screen readers', () => {
    expect(html(h(Chip, { href: '?ordem=preco', selected: true, children: 'Preço' })))
      .toBe('<a class="chip selected" href="?ordem=preco" aria-current="true">Preço</a>')
    expect(html(h(Chip, { href: '#pagar', children: 'Pagar' }))).toBe('<a class="chip " href="#pagar">Pagar</a>')
  })

  it('a filter chip is a real checkbox that submits with its form', () => {
    expect(html(h(ChipCheck, { name: 'comodidade', value: 'gerador', defaultChecked: true, children: 'Gerador' })))
      .toBe('<label class="chip check"><input type="checkbox" name="comodidade" checked="" value="gerador"/><span>Gerador</span></label>')
  })

  it('a row is a named group', () => {
    expect(html(h(ChipRow, { label: 'Ordenar', children: 'x' }))).toBe('<div class="row" role="group" aria-label="Ordenar">x</div>')
  })
})

describe('Price', () => {
  it('sets the amount apart from its prefix, unit and minimum', () => {
    const out = html(h(Price, { price: { mode: 'from', minor: 1500000n }, unit: 'pessoa', minimum: 50 }))
    expect(out).toBe(
      `<span class="price " title="a partir de 15${NBSP}000${NBSP}Kz / pessoa · mín. 50">` +
      `<span class="meta">a partir de </span><strong class="amount">15${NBSP}000${NBSP}Kz</strong>` +
      '<span class="meta"> / pessoa</span><span class="meta"> · mín. 50</span></span>',
    )
  })

  it('a price on request is quiet text with no unit', () => {
    expect(html(h(Price, { price: { mode: 'on_request' }, unit: 'evento' }))).toBe('<span class="price quiet ">Sob consulta</span>')
  })
})

describe('DateState', () => {
  const year = Number(todayInLuanda().slice(0, 4))
  it('says the state in words beside an icon, in the state colour', () => {
    const out = html(h(DateState, { state: 'busy', date: `${year + 11}-12-15` }))
    expect(out).toMatch(/^<span class="state busy ">\s*<svg[^>]*aria-hidden="true"/)
    expect(out).toContain(`Ocupado a `)
    expect(out).toContain(`15 dez ${year + 11}`)
    expect(html(h(DateState, { state: 'free', date: `${year}-06-02`, compact: true }))).toMatch(/class="state free compact".*Livre a /)
  })

  it('shows nothing for a date that is not a day', () => {
    expect(html(h(DateState, { state: 'free', date: 'amanhã' }))).toBe('')
  })

  it('says «Por confirmar» for a service in neutral words, and drops the day when bare (slice 78)', () => {
    const ask = html(h(DateState, { state: 'ask', date: `${year}-06-02` }))
    expect(ask).toMatch(/^<span class="state ask ">/)
    expect(ask).toContain('Por confirmar a ')
    const bare = html(h(DateState, { state: 'busy', date: `${year}-06-02`, compact: true, bare: true }))
    expect(bare).toMatch(/class="state busy compact".*<\/svg>Ocupado<\/span>$/)
    // A bad date is still nothing, bare or not: the day is checked first.
    expect(html(h(DateState, { state: 'free', date: 'amanhã', bare: true }))).toBe('')
  })
})

describe('Sheet', () => {
  it('opens and closes with the popover attribute, no script', () => {
    // React writes popoverTarget in camel case; HTML attribute names are
    // case-insensitive, so the browser reads popovertarget.
    const out = html(h(Sheet, { id: 'filtros', label: 'Filtros', trigger: 'Alterar', children: h('p', null, 'Corpo') })).toLowerCase()
    expect(out).toContain('<button type="button" class="trigger" popovertarget="filtros">alterar</button>')
    expect(out).toContain('<div id="filtros" popover="auto" class="sheet" role="dialog" aria-labelledby="filtros-titulo">')
    expect(out).toContain('<h2 id="filtros-titulo" class="title">filtros</h2>')
    expect(out).toMatch(/popovertarget="filtros" popovertargetaction="hide" aria-label="fechar"/)
    expect(out).toContain('<p>corpo</p>')
  })

  it('can stand inline on a wide screen, marking both the trigger and the panel (slice 78)', () => {
    const out = html(h(Sheet, { id: 'filtros', label: 'Filtros', trigger: 'Alterar', inlineWide: true, children: 'x' }))
    expect(out).toContain('class="trigger inlineWide" popoverTarget="filtros"')
    expect(out).toContain('popover="auto" class="sheet inlineWide"')
    const css = readFileSync(new URL('../../app/ui/sheet.module.css', import.meta.url), 'utf8')
    expect(css).toMatch(/@media \(min-width: 980px\) \{\s*\.trigger\.inlineWide \{ display: none; \}/)
  })
})

describe('Rail', () => {
  it('puts each card in a list item and offers «Ver todos»', () => {
    const out = html(h(Rail, { title: 'Livres no sábado', seeAllHref: '/procurar', children: [h('a', { key: 1 }, 'A'), null, h('a', { key: 2 }, 'B')] }))
    expect(out).toContain('<h2 class="title">Livres no sábado</h2><a class="all" href="/procurar">Ver todos</a>')
    expect(out.match(/<li class="item">/g)).toHaveLength(2)
    expect(out).toContain('<ul class="track ">')
    expect(html(h(Rail, { title: 'Categorias', narrow: true, children: h('a', null, 'x') }))).toContain('<ul class="track narrow">')
  })
})

describe('Breadcrumbs', () => {
  it('links every crumb but the page itself', () => {
    const out = html(h(Breadcrumbs, { items: [{ href: '/', label: 'NGUEZA' }, { href: '/categorias/eventos', label: 'Eventos' }, { href: '/x', label: 'Talatona' }] }))
    expect(out).toBe(
      '<nav class="crumbs" aria-label="Caminho"><ol><li><a href="/">NGUEZA</a></li>' +
      '<li><a href="/categorias/eventos">Eventos</a></li><li><span aria-current="page">Talatona</span></li></ol></nav>',
    )
    expect(html(h(Breadcrumbs, { items: [] }))).toBe('')
  })
})

describe('EmptyState v2', () => {
  it('draws its ways out as buttons, a row per group, the first primary', () => {
    const out = html(h(EmptyState, {
      title: 'Ocupado a 15 dez',
      actions: [[{ href: '?data=2026-12-16', label: '16 dez', primary: true }], [], [{ href: '/pedir-orcamento', label: 'Pedir orçamento' }]],
      children: h('p', null, 'Sem disponibilidade nesse dia.'),
    }))
    expect(out).toContain('<div class="actions"><a class="btn primary" href="?data=2026-12-16">16 dez</a></div>')
    expect(out).toContain('<div class="actions"><a class="btn secondary" href="/pedir-orcamento">Pedir orçamento</a></div>')
    expect(out.match(/class="actions"/g)).toHaveLength(2)
  })
})

describe('EmptyState v2 keeps one primary', () => {
  it('fills only the first action marked primary; the rest are outlined', () => {
    const out = html(h(EmptyState, {
      title: 'Ocupado a 15 dez',
      actions: [
        ['16', '17', '18'].map((d) => ({ href: `?data=2037-12-${d}`, label: `${d} dez`, primary: true })),
        [{ href: '/pedir-orcamento', label: 'Pedir orçamento', primary: true }],
      ],
      children: h('p', null, 'Sem disponibilidade nesse dia.'),
    }))
    expect(out.match(/class="btn primary"/g)).toHaveLength(1)
    expect(out).toContain('<a class="btn primary" href="?data=2037-12-16">16 dez</a>')
    expect(out.match(/class="btn secondary"/g)).toHaveLength(3)
  })
})

// SupplierCard v2 (slice 76): props stay backward compatible, the date
// state is an optional slot, and the heading level follows the section.
const HIT: SearchHit = {
  id: '10000000-0000-4000-8000-000000000001', slug: 'salao-horizonte-talatona', name: 'Salão Horizonte',
  description: null, supplierType: 'venue', categoryName: 'Salões de festas', categorySlug: 'saloes-de-festas',
  categoryIcon: 'party', categoryNames: ['Salões de festas'], locationName: 'Talatona', capacity: 300,
  coverImageId: null, price: { mode: 'from', minor: 95000000n }, hasPrice: true, ratingAverage: null,
  reviewCount: 0, isDemo: false, verifiedBadge: true, priceUnit: 'event', priceUnitLabel: 'evento',
  resourceIds: ['20000000-0000-4000-8000-000000000001'],
  spaces: [{ id: '20000000-0000-4000-8000-000000000001', name: 'Salão Principal', capacity: 300, free: null }],
  freeOnDate: null,
}

describe('SupplierCard v2', () => {
  it('renders as before with only `hit`: an h2, place and capacity, categories, price with unit', () => {
    const out = html(h(SupplierCard, { hit: HIT }))
    expect(out).toMatch(/^<a class="card" href="\/fornecedor\/salao-horizonte-talatona">/)
    expect(out).toContain('<h2 class="name">Salão Horizonte</h2>')
    expect(out).toContain('<p class="meta">Talatona · até 300 pessoas</p>')
    expect(out).toContain('<li class="tag" title="Salões de festas">Salões de festas</li>')
    expect(out).toContain(`<strong class="amount">950${NBSP}000${NBSP}Kz</strong>`)
    expect(out).toContain('<span class="meta"> / evento</span>')
    expect(out).toContain('✓ Verificado')
    expect(out).not.toContain('class="date"')
  })

  it('fills the date-state slot only when given one, with the database’s answer', () => {
    const year = Number(todayInLuanda().slice(0, 4)) + 1
    const sat = comingSaturday(`${year}-01-01`)!
    const out = html(h(SupplierCard, { hit: HIT, headingLevel: 3, dateState: { state: 'free', date: sat } }))
    expect(out).toContain('<h3 class="name">Salão Horizonte</h3>')
    expect(out).toMatch(/<p class="date"><span class="state free compact">.*Livre a sáb\., \d jan \d{4}<\/span><\/p>/)
    expect(html(h(SupplierCard, { hit: HIT, dateState: null }))).not.toContain('class="date"')
  })

  it('carries the dated answer into the profile it links to (plan §2.6: context survives every gate)', () => {
    const year = Number(todayInLuanda().slice(0, 4)) + 1
    const sat = comingSaturday(`${year}-01-01`)!
    const out = html(h(SupplierCard, { hit: HIT, dateState: { state: 'free', date: sat } }))
    // The profile opens on that month with that day picked (?mes=, ?data=).
    expect(out).toMatch(new RegExp(`^<a class="card" href="/fornecedor/salao-horizonte-talatona\\?mes=${sat.slice(0, 7)}&amp;data=${sat}">`))
    // Without a date, the link is the bare profile, as before v2.
    expect(html(h(SupplierCard, { hit: HIT }))).toMatch(/^<a class="card" href="\/fornecedor\/salao-horizonte-talatona">/)
  })

  it('says «Exemplo» on an example and nothing about verification', () => {
    const out = html(h(SupplierCard, { hit: { ...HIT, isDemo: true } }))
    expect(out).toContain('Exemplo')
    expect(out).not.toContain('Verificado')
  })

  it('draws the photo, lazy unless it is a priority card, sized to the 3:2 card variant', () => {
    const env = { ...process.env }
    Object.assign(process.env, { IMAGES_PUBLIC_URL: '', IMAGES_KEY: '', IMGPROXY_PUBLIC_URL: 'http://img.test', IMGPROXY_KEY: '6b6579', IMGPROXY_SALT: '73616c74' })
    try {
      const hit = { ...HIT, coverImageId: 'p/1' }
      expect(html(h(SupplierCard, { hit }))).toMatch(
        /<img class="thumbImg" src="http:\/\/img\.test\/[^"]+" alt="" width="640" height="427" loading="lazy" decoding="async"\/>/)
      expect(html(h(SupplierCard, { hit, priority: true }))).toContain('loading="eager" fetchPriority="high"')
    } finally {
      process.env = env
    }
  })

  it('draws at most two category tags and counts the rest, so one cross-listed parceiro cannot stretch a rail', () => {
    const many = { ...HIT, categoryNames: ['Salões de festas', 'Limpeza', 'Barbeiro', 'Línguas', 'Auto'] }
    const out = html(h(SupplierCard, { hit: many }))
    expect(out.match(/<li class="tag[ "]/g)).toHaveLength(3)
    expect(out).toContain('<li class="tag" title="Limpeza">Limpeza</li>')
    expect(out).not.toContain('Barbeiro')
    expect(out).toContain('<li class="tag tagMore" aria-label="e mais 3 categorias">+3</li>')
    const three = html(h(SupplierCard, { hit: { ...HIT, categoryNames: ['A', 'B', 'C'] } }))
    expect(three).toContain('aria-label="e mais 1 categoria"')
    // Two or fewer: all of them, no count.
    expect(html(h(SupplierCard, { hit: { ...HIT, categoryNames: ['A', 'B'] } }))).not.toContain('e mais')
  })

  it('lists a dated venue\'s spaces with each one\'s answer, and counts the rest (slice 78)', () => {
    const year = Number(todayInLuanda().slice(0, 4)) + 1
    const day = `${year}-03-14`
    const spaces = [
      { id: 'a', name: 'Salão Principal', capacity: 300, state: 'free' as const },
      { id: 'b', name: 'Jardim', capacity: null, state: 'busy' as const },
    ]
    const out = html(h(SupplierCard, { hit: HIT, dateState: { state: 'free', date: day }, spaces, moreSpaces: 2 }))
    expect(out).toContain('<ul class="spaces" aria-label="Espaços">')
    expect(out).toMatch(/<li class="space"><span class="spaceName">Salão Principal<span class="spaceCap"> · até 300<\/span><\/span><span class="state free compact">.*?Livre<\/span><\/li>/)
    expect(out).toMatch(/<li class="space"><span class="spaceName">Jardim<\/span><span class="state busy compact">.*?Ocupado<\/span><\/li>/)
    expect(out).toContain('<li class="spaceMore">e mais 2 espaços</li>')
    // No date, no list: a space's answer only means something for a day.
    expect(html(h(SupplierCard, { hit: HIT, spaces }))).not.toContain('class="spaces"')
  })

  it('without a photo keeps the category drawing (V7 makes it a compact card)', () => {
    expect(html(h(SupplierCard, { hit: HIT }))).toContain('<span class="thumbArtLabel">Salões de festas</span>')
  })
})

describe('no client JavaScript (plan §3.8)', () => {
  it('the walk finds a handler that the rendered HTML would hide', () => {
    const Wrapped = () => h('div', null, h('button', { type: 'button', onClick: () => 1 }, 'x'))
    expect(renderToStaticMarkup(h(Wrapped))).toBe('<div><button type="button">x</button></div>')
    expect(handlers(h(Wrapped))).toEqual(['root>Wrapped>div>button onClick'])
  })

  const files = ['Button', 'Chip', 'Price', 'DateState', 'Sheet', 'Rail', 'Breadcrumbs'].map((n) => `app/ui/${n}.tsx`)
    .concat('app/EmptyState.tsx', 'app/icons.tsx', 'app/SupplierCard.tsx')
  for (const f of files) {
    it(`${f} is a server component: no 'use client', no hook, no handler prop`, () => {
      const src = readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8')
      expect(src).not.toMatch(/^\s*['"]use client['"]/m)
      expect(src).not.toMatch(/\buse(State|Effect|LayoutEffect|Reducer|Ref|Transition|ActionState|Optimistic)\s*\(/)
      expect(src).not.toMatch(/\son[A-Z]\w*=\{/)
    })
  }
})
