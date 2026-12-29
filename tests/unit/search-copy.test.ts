import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  CARD_SPACES, SORT_CHIPS, cardDateState, cardSpaces, isSortKey, resultCount, takenNames, searchHeading, searchSummary,
  type DatedHit,
} from '@/lib/search-copy'

// Slice 78 (plan spec/ux/visitors.md §4.3): what /procurar says about a
// search. Names come from rows, answers from the database; these only
// put them into words.
const TODAY = '2026-12-24'

describe('searchHeading: the query read back', () => {
  it('reads category, place and day as one sentence', () => {
    expect(searchHeading({ category: 'Salões de festas', zone: 'Talatona', date: '2026-12-31', today: TODAY }))
      .toBe('Salões de festas em Talatona para 31 dez')
  })

  it('says the year only when the day is in another one', () => {
    expect(searchHeading({ category: 'Salões de festas', zone: 'Talatona', date: '2037-12-15', today: TODAY }))
      .toBe('Salões de festas em Talatona para 15 dez 2037')
  })

  it('speaks of parceiros without a category, and of all of them without a place', () => {
    expect(searchHeading({ zone: 'Talatona', today: TODAY })).toBe('Parceiros em Talatona')
    expect(searchHeading({ today: TODAY })).toBe('Todos os parceiros')
    expect(searchHeading({ category: 'Fotografia', today: TODAY })).toBe('Fotografia')
    expect(searchHeading({ date: '2026-12-31', today: TODAY })).toBe('Todos os parceiros para 31 dez')
  })

  it('leaves the day out of the title, and a day that does not exist out of both', () => {
    expect(searchHeading({ category: 'DJs', zone: 'Belas', date: '2026-12-31', today: TODAY }, { withDate: false }))
      .toBe('DJs em Belas')
    expect(searchHeading({ category: 'DJs', date: '2026-02-30', today: TODAY })).toBe('DJs')
  })
})

describe('searchSummary: the one line that replaces the filter panel on a phone', () => {
  it('lists what was chosen, in the order of the form', () => {
    expect(searchSummary({ category: 'Salões de festas', zone: 'Talatona', date: '2026-12-31', today: TODAY, capacity: 200 }))
      .toEqual(['Salões de festas', 'Talatona', '31 dez', '200 pessoas'])
  })

  it('says what is not chosen, so the line always says what is shown', () => {
    expect(searchSummary({ today: TODAY })).toEqual(['Todas as categorias', 'Toda a Luanda', 'Qualquer data'])
  })

  it('adds the narrower filters only when in use', () => {
    expect(searchSummary({ today: TODAY, capacity: 1, budget: '500 000 Kz', amenities: 2, verifiedOnly: true }))
      .toEqual(['Todas as categorias', 'Toda a Luanda', 'Qualquer data', '1 pessoa', 'até 500 000 Kz', '2 comodidades', 'só verificados'])
    expect(searchSummary({ today: TODAY, amenities: 1 })).toContain('1 comodidade')
  })
})

describe('resultCount', () => {
  const venue = 'venue' as const
  const service = 'service' as const
  const many = (n: number, kind: 'venue' | 'service') => Array.from({ length: n }, () => kind)

  it('counts a page, never a total: «+» when there are more', () => {
    expect(resultCount({ kinds: many(12, service), more: true, venueCategory: false, dated: false })).toBe('12+ parceiros')
    expect(resultCount({ kinds: [service], more: false, venueCategory: false, dated: true })).toBe('1 parceiro')
    // One shown and more to come is still plural.
    expect(resultCount({ kinds: [venue], more: true, venueCategory: false, dated: false })).toBe('1+ parceiros')
  })

  it('says «livres» only for venues answered for the date', () => {
    expect(resultCount({ kinds: many(3, venue), more: false, venueCategory: true, dated: true })).toBe('3 espaços livres')
    expect(resultCount({ kinds: [venue], more: false, venueCategory: true, dated: true })).toBe('1 espaço livre')
    expect(resultCount({ kinds: many(3, venue), more: false, venueCategory: true, dated: false })).toBe('3 espaços')
  })

  // Review finding 1: a venue category can list a service through a
  // cross-listed service (category_scope, 0049). Its card says «Por
  // confirmar», so the count must not call it a free space.
  it('never counts a service as a free space, even in a venue category', () => {
    expect(resultCount({ kinds: [venue, service], more: false, venueCategory: true, dated: true })).toBe('2 parceiros')
    expect(resultCount({ kinds: [venue, service], more: false, venueCategory: true, dated: false })).toBe('2 parceiros')
  })
})

describe('the sort chips', () => {
  it('are Recomendados · Mais avaliados · Preço, keyed by the search sorts', () => {
    expect(SORT_CHIPS.map((c) => c.label)).toEqual(['Recomendados', 'Mais avaliados', 'Preço'])
    expect(SORT_CHIPS.map((c) => c.key)).toEqual(['relevancia', 'avaliacao', 'preco'])
  })

  it('accept only a known sort from a URL', () => {
    expect(isSortKey('preco')).toBe(true)
    expect(isSortKey('PRECO')).toBe(false)
    expect(isSortKey('toString')).toBe(false)
    expect(isSortKey(undefined)).toBe(false)
  })
})

const space = (n: number, free: boolean | null, capacity: number | null = 100 * n) =>
  ({ id: `00000000-0000-4000-8000-00000000000${n}`, name: `Sala ${n}`, capacity, free })
const venue = (freeOnDate: boolean | null, spaces = [space(1, freeOnDate)]): DatedHit =>
  ({ supplierType: 'venue', freeOnDate, spaces })

describe('cardDateState: the database answer, passed through', () => {
  it('says nothing without a date', () => {
    expect(cardDateState(venue(null), undefined)).toBeNull()
  })

  it('reads «Livre» or «Ocupado» for a venue, as the database answered', () => {
    expect(cardDateState(venue(true), '2026-12-31')).toEqual({ state: 'free', date: '2026-12-31' })
    expect(cardDateState(venue(false), '2026-12-31')).toEqual({ state: 'busy', date: '2026-12-31' })
  })

  it('never turns a missing answer into «Livre»', () => {
    expect(cardDateState(venue(null), '2026-12-31')).toBeNull()
  })

  it('reads «Por confirmar» for a service, whose availability is confirmed by request', () => {
    expect(cardDateState({ supplierType: 'service', freeOnDate: null, spaces: [] }, '2026-12-31'))
      .toEqual({ state: 'ask', date: '2026-12-31' })
  })
})

describe('cardSpaces: two salões are two calendars', () => {
  it('lists each space with its answer once there are two or more, free ones first', () => {
    const hit = venue(true, [space(1, false), space(2, true)])
    expect(cardSpaces(hit, '2026-12-31')).toEqual({
      spaces: [
        { id: space(2, true).id, name: 'Sala 2', capacity: 200, state: 'free' },
        { id: space(1, false).id, name: 'Sala 1', capacity: 100, state: 'busy' },
      ],
      more: 0,
    })
  })

  it('lists nothing for one space (the card already says it), without a date, or for a service', () => {
    expect(cardSpaces(venue(true), '2026-12-31')).toEqual({ spaces: [], more: 0 })
    expect(cardSpaces(venue(null, [space(1, null), space(2, null)]), undefined)).toEqual({ spaces: [], more: 0 })
    expect(cardSpaces({ supplierType: 'service', freeOnDate: null, spaces: [space(1, true), space(2, true)] }, '2026-12-31'))
      .toEqual({ spaces: [], more: 0 })
  })

  it('never shows a space without an answer as free or busy', () => {
    expect(cardSpaces(venue(true, [space(1, true), space(2, null)]), '2026-12-31')).toEqual({ spaces: [], more: 0 })
  })

  it(`shows at most ${CARD_SPACES} and counts the rest`, () => {
    const hit = venue(true, [space(1, false), space(2, false), space(3, true), space(4, false), space(5, true)])
    const { spaces, more } = cardSpaces(hit, '2026-12-31')
    expect(spaces.map((s) => s.name)).toEqual(['Sala 3', 'Sala 5', 'Sala 1'])
    expect(more).toBe(2)
  })
})

describe('the file stays pure and names no row', () => {
  const src = readFileSync(new URL('../../lib/search-copy.ts', import.meta.url), 'utf8')
  it('imports no server module and touches no database', () => {
    expect(src).not.toMatch(/server-only|@\/lib\/db|asVisitor|asSystem/)
  })
  it('names no category and no município (rows, never code)', () => {
    expect(src).not.toMatch(/sal[õo]es|talatona|kilamba|belas|casamento|fotografia/i)
  })
})

describe('takenNames: who the empty state says is taken', () => {
  const real = (name: string) => ({ name, supplierType: 'venue' as const, isDemo: false, resourceIds: ['r'] })
  const demo = (name: string) => ({ name, supplierType: 'venue' as const, isDemo: true, resourceIds: ['r'] })
  const bare = (name: string) => ({ name, supplierType: 'venue' as const, isDemo: false, resourceIds: [] })

  it('names up to three real venues with a space, and says «e outros» past three', () => {
    expect(takenNames([real('A'), demo('X'), bare('Y'), real('B')], 12)).toEqual({ names: ['A', 'B'], more: false })
    expect(takenNames([real('A'), real('B'), real('C'), real('D')], 12)).toEqual({ names: ['A', 'B', 'C'], more: true })
    expect(takenNames([demo('X'), bare('Y')], 12)).toBeNull()
  })

  // Review finding 3: the row read past the lookup only says there is one
  // more hit, not one more taken venue. An example or a venue with no
  // space past the lookup must not add «e outros».
  it('says «e outros» for the extra row only when it is a taken venue too', () => {
    const lookup = 3
    expect(takenNames([real('A'), demo('X'), demo('Z'), demo('W')], lookup)).toEqual({ names: ['A'], more: false })
    expect(takenNames([real('A'), demo('X'), demo('Z'), bare('W')], lookup)).toEqual({ names: ['A'], more: false })
    expect(takenNames([real('A'), demo('X'), demo('Z'), real('B')], lookup)).toEqual({ names: ['A'], more: true })
  })
})
