import { describe, expect, it } from 'vitest'
import {
  breadcrumbJsonLd, categoryAncestry, categoryPath, INDEX_MIN_PARCEIROS, isIndexable, landingHeading,
  parceirosLabel, zoneByKey, zoneKeys, zonePath, type ZoneRow,
} from '@/lib/landing-rules'
import { jsonForScript } from '@/lib/safe'

const zone = (id: string, slug: string, parentSlug: string | null, name = slug): ZoneRow => ({ id, slug, name, parentSlug })

describe('isIndexable', () => {
  it('indexes from three real parceiros, never below', () => {
    expect(INDEX_MIN_PARCEIROS).toBe(3)
    expect(isIndexable(0)).toBe(false)
    expect(isIndexable(2)).toBe(false)
    expect(isIndexable(3)).toBe(true)
    expect(isIndexable(120)).toBe(true)
  })
})

describe('landing URLs', () => {
  it('spell the category and the zone as path segments', () => {
    expect(categoryPath('saloes-de-festas')).toBe('/categorias/saloes-de-festas')
    expect(zonePath('saloes-de-festas', 'talatona')).toBe('/categorias/saloes-de-festas/talatona')
  })

  it('escape anything a row could hold that a path cannot', () => {
    expect(categoryPath('a/b')).toBe('/categorias/a%2Fb')
  })
})

describe('zoneKeys', () => {
  it('uses the bare slug while it names one município', () => {
    const keys = zoneKeys([zone('1', 'talatona', 'luanda'), zone('2', 'viana', 'luanda')])
    expect(keys.get('1')).toBe('talatona')
    expect(keys.get('2')).toBe('viana')
  })

  it('adds the province to every município sharing a slug, never picking one', () => {
    const keys = zoneKeys([zone('1', 'centro', 'luanda'), zone('2', 'centro', 'benguela'), zone('3', 'viana', 'luanda')])
    expect(keys.get('1')).toBe('centro-luanda')
    expect(keys.get('2')).toBe('centro-benguela')
    expect(keys.get('3')).toBe('viana')
  })

  it('keeps a bare slug; drops a composite that collides, or with no province to tell them apart', () => {
    const keys = zoneKeys([
      zone('1', 'centro', 'luanda'), zone('2', 'centro', 'benguela'), zone('3', 'centro-luanda', 'huila'),
      zone('4', 'sul', null), zone('5', 'sul', 'namibe'),
    ])
    expect(keys.has('1')).toBe(false)
    expect(keys.get('2')).toBe('centro-benguela')
    expect(keys.get('3')).toBe('centro-luanda')
    expect(keys.has('4')).toBe(false)
    expect(keys.get('5')).toBe('sul-namibe')
  })

  it('resolves a URL segment back to its município, case-insensitively', () => {
    const zones = [zone('1', 'centro', 'luanda'), zone('2', 'centro', 'benguela'), zone('3', 'talatona', 'luanda')]
    expect(zoneByKey(zones, 'Talatona')?.id).toBe('3')
    expect(zoneByKey(zones, 'centro-benguela')?.id).toBe('2')
    expect(zoneByKey(zones, 'centro')).toBeUndefined()
    expect(zoneByKey(zones, 'nowhere')).toBeUndefined()
  })
})

describe('categoryAncestry', () => {
  const nodes = [
    { id: 'r', slug: 'eventos', name: 'Eventos', parentId: null },
    { id: 'a', slug: 'espacos', name: 'Espaços', parentId: 'r' },
    { id: 'b', slug: 'saloes-de-festas', name: 'Salões de festas', parentId: 'a' },
    { id: 'x', slug: 'orfa', name: 'Órfã', parentId: 'gone' },
    { id: 'l1', slug: 'l1', name: 'L1', parentId: 'l2' },
    { id: 'l2', slug: 'l2', name: 'L2', parentId: 'l1' },
  ]

  it('walks up to the root, root first', () => {
    expect(categoryAncestry(nodes, 'b').map((n) => n.slug)).toEqual(['eventos', 'espacos', 'saloes-de-festas'])
    expect(categoryAncestry(nodes, 'r').map((n) => n.slug)).toEqual(['eventos'])
  })

  it('stops at a parent it cannot see, and on a loop', () => {
    expect(categoryAncestry(nodes, 'x').map((n) => n.slug)).toEqual(['orfa'])
    expect(categoryAncestry(nodes, 'l1').map((n) => n.slug)).toEqual(['l2', 'l1'])
    expect(categoryAncestry(nodes, 'missing')).toEqual([])
  })
})

describe('copy', () => {
  it('counts parceiros in pt-AO, singular and plural', () => {
    expect(parceirosLabel(1)).toBe('1 parceiro')
    expect(parceirosLabel(12)).toBe('12 parceiros')
    // pt-AO groups thousands with a (narrow) no-break space.
    expect(parceirosLabel(1200).replace(/\s/g, ' ')).toBe('1 200 parceiros')
  })

  it('reads the category «em» the município', () => {
    expect(landingHeading('Salões de festas', 'Talatona')).toBe('Salões de festas em Talatona')
    expect(landingHeading('Salões de festas')).toBe('Salões de festas')
    expect(landingHeading('Salões de festas', null)).toBe('Salões de festas')
  })
})

describe('breadcrumbJsonLd', () => {
  const crumbs = [
    { label: 'NGUEZA', path: '/' },
    { label: 'Eventos', path: '/categorias/eventos' },
    { label: 'Salões de festas', path: '/categorias/saloes-de-festas' },
    { label: 'Talatona', path: '/categorias/saloes-de-festas/talatona' },
  ]

  it('is a BreadcrumbList with absolute URLs, in order', () => {
    const ld = breadcrumbJsonLd('https://ngueza.co.ao/', crumbs)
    expect(ld['@type']).toBe('BreadcrumbList')
    expect(ld.itemListElement).toEqual([
      { '@type': 'ListItem', position: 1, name: 'NGUEZA', item: 'https://ngueza.co.ao/' },
      { '@type': 'ListItem', position: 2, name: 'Eventos', item: 'https://ngueza.co.ao/categorias/eventos' },
      { '@type': 'ListItem', position: 3, name: 'Salões de festas', item: 'https://ngueza.co.ao/categorias/saloes-de-festas' },
      { '@type': 'ListItem', position: 4, name: 'Talatona', item: 'https://ngueza.co.ao/categorias/saloes-de-festas/talatona' },
    ])
  })

  it('stays inert inside a script when a row holds markup', () => {
    const ld = breadcrumbJsonLd('https://ngueza.co.ao', [{ label: '</script><script>alert(1)</script>', path: '/' }])
    const html = jsonForScript(ld)
    expect(html).not.toContain('</script>')
    expect(JSON.parse(html).itemListElement[0].name).toBe('</script><script>alert(1)</script>')
  })
})
