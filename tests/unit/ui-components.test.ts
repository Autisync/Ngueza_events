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
import { todayInLuanda } from '@/lib/safe'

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

describe('no client JavaScript (plan §3.8)', () => {
  it('the walk finds a handler that the rendered HTML would hide', () => {
    const Wrapped = () => h('div', null, h('button', { type: 'button', onClick: () => 1 }, 'x'))
    expect(renderToStaticMarkup(h(Wrapped))).toBe('<div><button type="button">x</button></div>')
    expect(handlers(h(Wrapped))).toEqual(['root>Wrapped>div>button onClick'])
  })

  const files = ['Button', 'Chip', 'Price', 'DateState', 'Sheet', 'Rail', 'Breadcrumbs'].map((n) => `app/ui/${n}.tsx`)
    .concat('app/EmptyState.tsx', 'app/icons.tsx')
  for (const f of files) {
    it(`${f} is a server component: no 'use client', no hook, no handler prop`, () => {
      const src = readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8')
      expect(src).not.toMatch(/^\s*['"]use client['"]/m)
      expect(src).not.toMatch(/\buse(State|Effect|LayoutEffect|Reducer|Ref|Transition|ActionState|Optimistic)\s*\(/)
      expect(src).not.toMatch(/\son[A-Z]\w*=\{/)
    })
  }
})
