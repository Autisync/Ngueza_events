import { describe, expect, it } from 'vitest'
import { asSystem, asVisitor } from '@/lib/db'
import { landingPage, landingSitemap, landingZones, priceFloor, supplyCounts } from '@/lib/landing'
import { encodeCursor, search } from '@/lib/search'

/**
 * Category and zone landing pages (slice 77), read as the visitor they are
 * for, against the seeded Luanda catalogue: five public venues (Salão
 * Horizonte in Talatona, Espaço Mirante in Viana, Centro Kianda in
 * Ingombota, Casa da Baía and Quinta das Palmeiras in Belas) and one
 * pending (Salão Central, Cazenga), all under Eventos.
 */

const HORIZONTE = '50000000-0000-0000-0000-000000000001'

const ids = () =>
  asSystem(async (c) => {
    const { rows } = await c.query<{ k: string; v: string }>(`
      select slug as k, id::text as v from categories
       where slug in ('eventos', 'saloes-de-festas', 'salas-de-conferencia', 'djs', 'casas-de-praia')
      union all
      select slug, id::text from locations where slug in ('talatona', 'viana', 'cazenga', 'cacuaco', 'luanda', 'ingombota', 'belas')
      union all
      select 'p:' || slug, id::text from providers
    `)
    const map = new Map(rows.map((r) => [r.k, r.v]))
    return (key: string): string => {
      const v = map.get(key)
      if (!v) throw new Error(`not seeded: ${key}`)
      return v
    }
  })

const counts = () => asVisitor((c) => supplyCounts(c))
const supplyOf = (rows: Awaited<ReturnType<typeof counts>>, categoryId: string, zoneId: string | null) => {
  const row = rows.find((r) => r.categoryId === categoryId && r.zoneId === zoneId)
  return { shown: row?.shown ?? 0, real: row?.real ?? 0 }
}

describe('supply counts, as a visitor', () => {
  it('count what search lists, for every category and município with supply', async () => {
    const rows = await counts()
    expect(rows.length).toBeGreaterThan(0)
    for (const row of rows) {
      const { hits, nextCursor } = await search({ categoryId: row.categoryId, locationId: row.zoneId ?? undefined, limit: 48 })
      expect(nextCursor).toBeNull()
      expect(row.shown, `${row.categoryId} / ${row.zoneId}`).toBe(hits.length)
      expect(row.real).toBe(hits.filter((h) => !h.isDemo).length)
    }
  })

  it('roll every sub-category up into its vertical, and never count a pending listing', async () => {
    const id = await ids()
    const rows = await counts()
    expect(supplyOf(rows, id('eventos'), null)).toEqual({ shown: 5, real: 5 })
    expect(supplyOf(rows, id('saloes-de-festas'), null)).toEqual({ shown: 2, real: 2 })
    expect(supplyOf(rows, id('saloes-de-festas'), id('talatona'))).toEqual({ shown: 1, real: 1 })
    // Salão Central (Cazenga) is pending: no Cazenga row at all.
    expect(rows.some((r) => r.zoneId === id('cazenga'))).toBe(false)
    // DJs has nobody; a province is not a landing zone.
    expect(rows.some((r) => r.categoryId === id('djs'))).toBe(false)
    expect(rows.some((r) => r.zoneId === id('luanda'))).toBe(false)
  })

  it('count a parceiro in every município its service area covers', async () => {
    const id = await ids()
    const kianda = id('p:centro-kianda-conferencias')
    await asSystem((c) => c.query(
      `insert into provider_service_areas (provider_id, location_id) values ($1, $2)`, [kianda, id('luanda')]))
    try {
      const rows = await counts()
      expect(supplyOf(rows, id('salas-de-conferencia'), id('ingombota')).shown).toBe(1)
      expect(supplyOf(rows, id('salas-de-conferencia'), id('cacuaco')).shown).toBe(1)
      const { hits } = await search({ categoryId: id('salas-de-conferencia'), locationId: id('cacuaco') })
      expect(hits.map((h) => h.id)).toEqual([kianda])
    } finally {
      await asSystem((c) => c.query(`delete from provider_service_areas where provider_id = $1`, [kianda]))
    }
  })

  it('show an example in the listing count but never in the stated count', async () => {
    const id = await ids()
    await asSystem((c) => c.query(`update providers set is_demo = true where slug = 'casa-da-baia'`))
    try {
      const rows = await counts()
      expect(supplyOf(rows, id('eventos'), null)).toEqual({ shown: 5, real: 4 })
      expect(supplyOf(rows, id('casas-de-praia'), null)).toEqual({ shown: 1, real: 0 })
    } finally {
      await asSystem((c) => c.query(`update providers set is_demo = false where slug = 'casa-da-baia'`))
    }
  })

  it('drop a listing moderation hid, because a visitor cannot read it (RLS)', async () => {
    const id = await ids()
    await asSystem((c) => c.query(
      `insert into content_hides (target_type, target_id, provider_id, reason) values ('provider', $1, $1, 'other')`,
      [HORIZONTE]))
    try {
      const rows = await counts()
      expect(supplyOf(rows, id('saloes-de-festas'), null)).toEqual({ shown: 1, real: 1 })
      expect(rows.some((r) => r.zoneId === id('talatona'))).toBe(false)
    } finally {
      await asSystem(async (c) => {
        await c.query(`delete from content_hides where target_id = $1`, [HORIZONTE])
        await c.query(`delete from notification_outbox where source_table = 'content_hides'`)
      })
    }
  })
})

describe('price floor', () => {
  it('is the lowest stated price in the unit most parceiros use, from three of them', async () => {
    const id = await ids()
    const floor = await asVisitor((c) => priceFloor(c, id('eventos'), null))
    // Horizonte 1 800 000, Quinta 3 500 000 – …, Mirante from 950 000, all
    // per event; Kianda's per-day price is never compared with them, and
    // Casa da Baía's «sob consulta» is not a price.
    expect(floor).toEqual({ minor: 95000000n, unitLabel: 'evento', sample: 3 })
  })

  it('says nothing below three priced parceiros', async () => {
    const id = await ids()
    expect(await asVisitor((c) => priceFloor(c, id('saloes-de-festas'), null))).toBeNull()
    expect(await asVisitor((c) => priceFloor(c, id('eventos'), id('talatona')))).toBeNull()
  })
})

describe('landingPage', () => {
  it('builds the vertical page from rows: ancestry, sub-categories and zones with supply', async () => {
    const out = await landingPage({ slug: 'eventos' })
    expect(out.kind).toBe('page')
    if (out.kind !== 'page') return
    const { page } = out
    expect(page.category.slug).toBe('eventos')
    expect(page.ancestry.map((c) => c.slug)).toEqual(['eventos'])
    expect(page.supply).toEqual({ shown: 5, real: 5 })
    expect(page.indexable).toBe(true)
    expect(page.price?.minor).toBe(95000000n)
    expect(page.children.map((c) => c.href)).toEqual(expect.arrayContaining([
      '/categorias/saloes-de-festas', '/categorias/casas-de-festas', '/categorias/casas-de-praia', '/categorias/salas-de-conferencia',
    ]))
    expect(page.children.some((c) => c.href === '/categorias/djs')).toBe(false)
    expect(page.zones.map((z) => z.label)).toEqual(['Belas', 'Ingombota', 'Talatona', 'Viana'])
    expect(page.zones.every((z) => !z.current)).toBe(true)
    expect(page.results.hits).toHaveLength(5)
  })

  it('builds a zone page, thin and so not indexable, with the zone current', async () => {
    const out = await landingPage({ slug: 'saloes-de-festas', zoneKey: 'talatona' })
    expect(out.kind).toBe('page')
    if (out.kind !== 'page') return
    const { page } = out
    expect(page.zone?.key).toBe('talatona')
    expect(page.ancestry.map((c) => c.slug)).toEqual(['eventos', 'saloes-de-festas'])
    expect(page.supply).toEqual({ shown: 1, real: 1 })
    expect(page.indexable).toBe(false)
    expect(page.price).toBeNull()
    expect(page.results.hits.map((h) => h.slug)).toEqual(['salao-horizonte-talatona'])
    expect(page.zones.find((z) => z.current)?.label).toBe('Talatona')
    expect(page.zones.map((z) => z.label)).toEqual(['Talatona', 'Viana'])
  })

  it('sends an open category or município with nobody to the search empty state', async () => {
    const id = await ids()
    expect(await landingPage({ slug: 'djs' })).toEqual({ kind: 'empty', searchHref: `/procurar?categoria=${id('djs')}` })
    expect(await landingPage({ slug: 'saloes-de-festas', zoneKey: 'cacuaco' }))
      .toEqual({ kind: 'empty', searchHref: `/procurar?categoria=${id('saloes-de-festas')}&zona=${id('cacuaco')}` })
  })

  it('does not find a category or zone that is not open, or not a município', async () => {
    expect(await landingPage({ slug: 'nao-existe' })).toEqual({ kind: 'not-found' })
    // Casa e Reparações is seeded closed: visitors cannot see it.
    expect(await landingPage({ slug: 'casa-e-reparacoes' })).toEqual({ kind: 'not-found' })
    expect(await landingPage({ slug: 'eventos', zoneKey: 'nao-existe' })).toEqual({ kind: 'not-found' })
    expect(await landingPage({ slug: 'eventos', zoneKey: 'luanda' })).toEqual({ kind: 'not-found' })
  })

  it('pages by keyset with search\'s cursor, and never indexes a «Ver mais» page', async () => {
    const id = await ids()
    const first = await search({ categoryId: id('eventos'), limit: 2 })
    const out = await landingPage({ slug: 'eventos', cursor: encodeCursor(first.nextCursor!) })
    if (out.kind !== 'page') throw new Error(out.kind)
    expect(out.page.paged).toBe(true)
    expect(out.page.indexable).toBe(false)
    const seen = [...first.hits, ...out.page.results.hits].map((h) => h.id)
    expect(new Set(seen).size).toBe(5)
  })

  it('treats a mangled cursor as the first page', async () => {
    const out = await landingPage({ slug: 'eventos', cursor: 'not-a-cursor' })
    if (out.kind !== 'page') throw new Error(out.kind)
    expect(out.page.paged).toBe(false)
    expect(out.page.results.hits).toHaveLength(5)
  })
})

describe('landing zones and the sitemap', () => {
  it('keys every seeded município by its slug', async () => {
    const zones = await asVisitor((c) => landingZones(c))
    expect(zones.map((z) => z.key)).toEqual(expect.arrayContaining(['talatona', 'viana', 'belas', 'cazenga']))
    expect(zones.every((z) => z.key === z.slug)).toBe(true)
  })

  it('lists only pages with at least three real parceiros', async () => {
    const paths = await landingSitemap()
    expect(paths).toContain('/categorias/eventos')
    expect(paths).not.toContain('/categorias/saloes-de-festas')
    expect(paths).not.toContain('/categorias/djs')
    expect(paths.some((p) => p.startsWith('/categorias/eventos/'))).toBe(false)
  })
})
