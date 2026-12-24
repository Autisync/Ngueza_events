import { Client } from 'pg'
import { beforeAll, describe, expect, it } from 'vitest'
import { asSystem, asVisitor } from '@/lib/db'
import { search, takenThatDay } from '@/lib/search'
import { quoteRequestDays } from '@/lib/quotes'
import { restoreSeededBookings } from './signup-fixtures'

/**
 * The wedge, asserted: a date, a place, a capacity — and a truthful answer.
 * Runs against the seeded Luanda catalogue.
 */

const ids = () =>
  asSystem(async (c) => {
    const { rows } = await c.query<{ k: string; v: string }>(`
      select 'saloes' as k, id::text as v from categories where slug = 'saloes-de-festas'
      union all select 'talatona', id::text from locations where slug = 'talatona'
      union all select 'luanda',   id::text from locations where slug = 'luanda'
      union all select 'belas',    id::text from locations where slug = 'belas'
    `)
    return Object.fromEntries(rows.map((r) => [r.k, r.v])) as Record<string, string>
  })

describe('search', () => {
  it('returns only published, verified suppliers', async () => {
    const { hits } = await search({})
    expect(hits.length).toBeGreaterThan(0)
    // 'Salão Central' is seeded as pending — it must never surface.
    expect(hits.map((h) => h.slug)).not.toContain('salao-central-cazenga')
  })

  it('filters by município', async () => {
    const id = await ids()
    const { hits } = await search({ locationId: id.talatona })
    expect(hits.map((h) => h.slug)).toEqual(['salao-horizonte-talatona'])
  })

  it('rolls a província up to every município beneath it', async () => {
    const id = await ids()
    const luanda = await search({ locationId: id.luanda })
    const talatona = await search({ locationId: id.talatona })
    expect(luanda.hits.length).toBeGreaterThan(talatona.hits.length)
  })

  it('filters by category, including descendants', async () => {
    const id = await ids()
    const { hits } = await search({ categoryId: id.saloes })
    expect(hits.length).toBeGreaterThan(0)
    for (const hit of hits) expect(hit.categoryName).toBe('Salões de festas')
  })

  it('filters by capacity', async () => {
    const big = await search({ capacity: 300 })
    // Only Quinta das Palmeiras has a 400-capacity resource.
    expect(big.hits.map((h) => h.slug)).toEqual(['quinta-das-palmeiras'])
  })

  it('hides a venue whose date is already confirmed', async () => {
    // The seed confirms Salão Horizonte for 15 December 2026.
    const taken = await search({ date: '2037-12-15' })
    expect(taken.hits.map((h) => h.slug)).not.toContain('salao-horizonte-talatona')

    const free = await search({ date: '2037-12-16' })
    expect(free.hits.map((h) => h.slug)).toContain('salao-horizonte-talatona')
  })

  it('honours a manual block the same way as a booking (§27)', async () => {
    // The seed blocks Quinta das Palmeiras' garden for 20 December.
    const { hits } = await search({ date: '2037-12-20' })
    const palmeiras = hits.find((h) => h.slug === 'quinta-das-palmeiras')
    // The garden is blocked; the covered area is not, so it still appears
    // but only via its remaining resource.
    expect(palmeiras?.capacity ?? 0).toBeLessThan(400)
  })

  it('ranks suppliers with concrete pricing above negotiation', async () => {
    const { hits } = await search({})
    const firstOnRequest = hits.findIndex((h) => !h.hasPrice)
    const lastWithPrice = hits.map((h) => h.hasPrice).lastIndexOf(true)
    if (firstOnRequest !== -1) expect(lastWithPrice).toBeLessThan(firstOnRequest)
  })

  it('paginates by keyset, with no repeats and no gaps', async () => {
    const all = await search({ limit: 48 })
    const first = await search({ limit: 2 })
    expect(first.hits).toHaveLength(2)
    expect(first.nextCursor).not.toBeNull()

    const second = await search({ limit: 2, cursor: first.nextCursor! })
    const seen = [...first.hits, ...second.hits].map((h) => h.id)
    expect(new Set(seen).size).toBe(seen.length)
    expect(seen).toEqual(all.hits.slice(0, seen.length).map((h) => h.id))
  })

  it('computes availability without letting a visitor read bookings', async () => {
    // The bug this pins: an inline `not exists (select from bookings)` is
    // always TRUE for anon, because RLS hides the rows the check depends
    // on — so every venue looks free and the calendar lies, silently.
    const visible = await asVisitor(async (c) => {
      const { rows } = await c.query<{ n: string }>(`select count(*)::text as n from bookings`)
      return Number(rows[0]!.n)
    })
    expect(visible).toBe(0)

    const free = await asVisitor(async (c) => {
      const { rows } = await c.query<{ free: boolean }>(
        `select resource_is_free(
                  '60000000-0000-0000-0000-000000000001',
                  $1::timestamptz, $2::timestamptz) as free`,
        ['2037-12-15T00:00:00+01:00', '2037-12-15T23:59:59+01:00'],
      )
      return rows[0]!.free
    })
    // A visitor sees no bookings at all, and still gets a truthful answer.
    expect(free).toBe(false)
  })

  it('carries a usable price for the profile card', async () => {
    const { hits } = await search({ capacity: 300 })
    const palmeiras = hits[0]!
    expect(palmeiras.price).toEqual({
      mode: 'range',
      minor: 350000000n,
      maxMinor: 620000000n,
    })
  })
})

describe('rating and categoryNames on a hit (modern marketplace UI)', () => {
  it('carries a null rating with zero reviews, and a real average once reviews exist', async () => {
    const HORIZONTE = '50000000-0000-0000-0000-000000000001'
    const ANA = '40000000-0000-0000-0000-000000000090'

    const before = (await search({})).hits.find((h) => h.id === HORIZONTE)
    expect(before?.ratingAverage).toBeNull()
    expect(before?.reviewCount).toBe(0)
    expect(before?.categoryNames).toEqual(['Salões de festas'])

    // An unverified review (no completed booking behind it) is listed on
    // the profile but does not move the public score (0031 review).
    const unverified = await asSystem(async (c) => {
      const { rows } = await c.query<{ id: string }>(
        `insert into reviews (provider_id, author_id, rating_overall, status)
         values ($1, $2, 1, 'published') returning id`,
        [HORIZONTE, ANA],
      )
      return rows[0]!.id
    })
    // A verified one, written as a superuser with triggers off so the
    // fixture does not need a whole completed-booking history.
    const raw = new Client({ connectionString: process.env.DATABASE_URL })
    await raw.connect()
    let verified: string
    try {
      await raw.query(`set session_replication_role = replica`)
      const { rows } = await raw.query<{ id: string }>(
        `insert into reviews (provider_id, author_id, rating_overall, status, is_verified)
         values ($1, $2, 5, 'published', true) returning id`,
        [HORIZONTE, ANA],
      )
      verified = rows[0]!.id
    } finally {
      await raw.end()
    }

    try {
      const after = (await search({})).hits.find((h) => h.id === HORIZONTE)
      expect(after?.ratingAverage).toBe(5)
      expect(after?.reviewCount).toBe(1)
    } finally {
      await asSystem((c) => c.query(`delete from reviews where id = any($1)`, [[unverified, verified]]))
    }
  })
})

describe('multi-category matching (slice 22 / migration 0028)', () => {
  it('a venue registered under saloes-de-festas surfaces in a fotografia search once it lists a photography service', async () => {
    const HORIZONTE = '50000000-0000-0000-0000-000000000001'
    const fotografiaId = await asSystem(async (c) => {
      const { rows } = await c.query<{ id: string }>(`select id from categories where slug = 'fotografia'`)
      return rows[0]!.id
    })

    const before = await search({ categoryId: fotografiaId })
    expect(before.hits.some((h) => h.id === HORIZONTE)).toBe(false)

    const serviceId = await asSystem(async (c) => {
      const { rows } = await c.query<{ id: string }>(
        `insert into services (provider_id, category_id, name, price_mode, price_minor, price_unit, is_active)
         values ($1, $2, 'Fotografia do evento', 'exact', 9500000, 'event', true)
         returning id`,
        [HORIZONTE, fotografiaId],
      )
      return rows[0]!.id
    })

    try {
      const after = await search({ categoryId: fotografiaId })
      expect(after.hits.some((h) => h.id === HORIZONTE)).toBe(true)
    } finally {
      await asSystem((c) => c.query(`delete from services where id = $1`, [serviceId]))
    }
  })
})

describe('budget and sort (slice 42)', () => {
  const all = async (q: Parameters<typeof search>[0]) => {
    const out: Awaited<ReturnType<typeof search>>['hits'] = []
    let cursor
    do {
      const page = await search({ ...q, limit: 2, cursor })
      out.push(...page.hits)
      cursor = page.nextCursor ?? undefined
    } while (cursor)
    return out
  }

  it('keeps suppliers within the budget, and those who price on request', async () => {
    const hits = (await search({ maxPriceMinor: 100000000n, limit: 50 })).hits
    const names = hits.map((h) => h.name)
    expect(names).toContain('Espaço Mirante')      // a partir de 950 000
    expect(names).toContain('Casa da Baía')        // sob consulta: not over budget, just unknown
    expect(names).not.toContain('Salão Horizonte') // 1 800 000
  })

  it('sorts cheapest first, price on request last, and pages without repeats or gaps', async () => {
    const hits = await all({ sort: 'preco' })
    const priced = hits.filter((h) => h.hasPrice).map((h) => (h.price as { minor: bigint }).minor)
    expect(priced).toEqual([...priced].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)))
    expect(hits.at(-1)?.hasPrice).toBe(false)
    expect(new Set(hits.map((h) => h.id)).size).toBe(hits.length)
    expect(hits.length).toBe((await search({ limit: 50 })).hits.length)
  })

  it('sorts best rated first when asked, and pages without repeats or gaps', async () => {
    const hits = await all({ sort: 'avaliacao' })
    const ratings = hits.map((h) => h.ratingAverage ?? 0)
    expect(ratings).toEqual([...ratings].sort((a, b) => b - a))
    expect(new Set(hits.map((h) => h.id)).size).toBe(hits.length)
  })

  it('ignores a cursor made for another sort instead of misapplying it', async () => {
    const first = await search({ sort: 'preco', limit: 2 })
    const wrong = await search({ sort: 'relevancia', limit: 50, cursor: first.nextCursor ?? undefined })
    expect(wrong.hits.length).toBe((await search({ limit: 50 })).hits.length)
  })

  it('says what a price is per', async () => {
    const hit = (await search({ limit: 50 })).hits.find((h) => h.name === 'Centro Kianda')
    expect(hit?.priceUnit).toBe('day')
    // The label comes from price_units (0050), not from a map in the app.
    expect(hit?.priceUnitLabel).toBe('dia')
  })
})

// Slice 43c, V1: an empty dated search says why when the reason is the
// date, and offers the nearest free days, decided by the database
// (next_free_days, 0071) because a visitor sees no bookings at all.
describe('taken that day', () => {
  beforeAll(async () => {
    // The seed's confirmed salão on 15 Dec 2037, put back if a file that
    // empties bookings ran before this one without restoring it.
    await asSystem((c) => restoreSeededBookings(c))
  })

  it('names Salão Horizonte as occupied on its booked day, with the next free days', async () => {
    const id = await ids()
    const query = { categoryId: id.saloes, locationId: id.talatona, date: '2037-12-15' }
    const dated = await search(query)
    expect(dated.hits).toHaveLength(0)

    const taken = await takenThatDay(query)
    expect(taken).not.toBeNull()
    expect(taken!.names).toEqual(['Salão Horizonte'])
    expect(taken!.more).toBe(false)
    expect(taken!.freeDays).toEqual(['2037-12-16', '2037-12-17', '2037-12-18'])
    // And those days really are free in the same search.
    const next = await search({ ...query, date: taken!.freeDays[0] })
    expect(next.hits.map((h) => h.slug)).toEqual(['salao-horizonte-talatona'])
  })

  it('says nothing when no date was asked, or when nobody matches at all', async () => {
    const id = await ids()
    expect(await takenThatDay({ categoryId: id.saloes, locationId: id.talatona })).toBeNull()
    // Belas has no salão: nothing to be taken, so the page says «ainda não temos».
    expect(await takenThatDay({ categoryId: id.saloes, locationId: id.belas, date: '2037-12-15' })).toBeNull()
  })

  it('the quote explainer reads the window the database applies', async () => {
    expect(await quoteRequestDays()).toBe(14)
  })
})
