/**
 * The words /procurar says about a search (slice 78, plan
 * spec/ux/visitors.md §4.3): the H1 that reads the query back, the
 * one-line summary above the results, the result count, the sort chips,
 * and which date answer a card shows.
 *
 * Pure and browser-safe (on CI's `pure=` list): it formats names that
 * come from rows (categories, locations) and answers that come from the
 * database (resource_is_free, through search()). It never names a
 * category or a zone itself, and never decides availability.
 */
import { dayMonth, type DateStateKind } from '@/lib/date-state'

/** The sorts, in chip order (Recomendados · Mais avaliados · Preço). The
 *  keys are lib/search.ts's SearchSort and the `?ordem=` values. */
export const SORT_CHIPS = [
  { key: 'relevancia', label: 'Recomendados' },
  { key: 'avaliacao', label: 'Mais avaliados' },
  { key: 'preco', label: 'Preço' },
] as const

export type SortKey = (typeof SORT_CHIPS)[number]['key']

export function isSortKey(v: unknown): v is SortKey {
  return SORT_CHIPS.some((c) => c.key === v)
}

export interface SearchWords {
  /** The category's own name, from its row; absent for every category. */
  category?: string
  /** The município's own name, from its row; absent for every zone. */
  zone?: string
  /** YYYY-MM-DD, Africa/Luanda; only a date the search actually used. */
  date?: string
  /** Today in Luanda, YYYY-MM-DD: the year is said only when it differs. */
  today: string
}

/**
 * The page's H1 and title: «<categoria> em <município> para 15 dez».
 * Without a category it speaks of parceiros; without a date it ends at
 * the place. `withDate: false` gives the title, which a crawler keeps.
 */
export function searchHeading(w: SearchWords, { withDate = true } = {}): string {
  const what = w.category ?? (w.zone ? 'Parceiros' : 'Todos os parceiros')
  const where = w.zone ? ` em ${w.zone}` : ''
  const day = withDate && w.date ? dayMonth(w.date, w.today) : null
  return `${what}${where}${day ? ` para ${day}` : ''}`
}

/**
 * The summary bar: «<categoria> · <município> · 15 dez · 200 pessoas»,
 * then whatever else narrows the search. What is not chosen reads as such
 * («Todas as categorias»), so the bar always says what is being shown.
 */
export function searchSummary(w: SearchWords & {
  capacity?: number
  /** Already formatted from cêntimos by lib/money (formatMinor). */
  budget?: string
  amenities?: number
  verifiedOnly?: boolean
}): string[] {
  const day = w.date ? dayMonth(w.date, w.today) : null
  return [
    w.category ?? 'Todas as categorias',
    w.zone ?? 'Toda a Luanda',
    day ?? 'Qualquer data',
    ...(w.capacity ? [w.capacity === 1 ? '1 pessoa' : `${w.capacity} pessoas`] : []),
    ...(w.budget ? [`até ${w.budget}`] : []),
    ...(w.amenities ? [w.amenities === 1 ? '1 comodidade' : `${w.amenities} comodidades`] : []),
    ...(w.verifiedOnly ? ['só verificados'] : []),
  ]
}

/**
 * «3 espaços livres», «12+ parceiros», «1 parceiro». A page holds a
 * keyset page of results, never a total, so «+» says there are more.
 * «livre(s)» only when every result is a venue answered for the date.
 */
export function resultCount({ shown, more, venues, dated }: {
  shown: number; more: boolean; venues: boolean; dated: boolean
}): string {
  const one = shown === 1 && !more
  const noun = venues ? (one ? 'espaço' : 'espaços') : (one ? 'parceiro' : 'parceiros')
  const free = venues && dated ? (one ? ' livre' : ' livres') : ''
  return `${shown}${more ? '+' : ''} ${noun}${free}`
}

/** What search() says about one result for a date (slice 78). */
export interface DatedHit {
  supplierType: 'venue' | 'service'
  /** resource_is_free's answer for the whole day; null without one. */
  freeOnDate: boolean | null
  spaces: { id: string; name: string; capacity: number | null; free: boolean | null }[]
}

/**
 * The card's answer for the date: the database's, passed through.
 * A venue reads «Livre» or «Ocupado»; a service, whose availability is
 * confirmed on request, reads «Por confirmar». Null without a date, or
 * for a venue the database gave no answer for.
 */
export function cardDateState(hit: DatedHit, date: string | undefined): { state: DateStateKind; date: string } | null {
  if (!date) return null
  if (hit.supplierType === 'service') return { state: 'ask', date }
  if (hit.freeOnDate === null) return null
  return { state: hit.freeOnDate ? 'free' : 'busy', date }
}

/** How many spaces a card lists before it counts the rest. */
export const CARD_SPACES = 3

export interface CardSpace { id: string; name: string; capacity: number | null; state: 'free' | 'busy' }

/**
 * The spaces a dated venue card lists, each with the database's answer
 * (plan §4.3: a venue with two rooms is two calendars). Listed only when
 * there are two or more: with one, the card's own answer already says it.
 * Free ones first, then the venue's own order; at most CARD_SPACES, and
 * `more` counts the rest.
 */
export function cardSpaces(hit: DatedHit, date: string | undefined): { spaces: CardSpace[]; more: number } {
  if (!date || hit.supplierType !== 'venue') return { spaces: [], more: 0 }
  const answered = hit.spaces.filter((s) => s.free !== null)
  if (answered.length < 2) return { spaces: [], more: 0 }
  const ordered = [...answered.filter((s) => s.free), ...answered.filter((s) => !s.free)]
  return {
    spaces: ordered.slice(0, CARD_SPACES).map((s) => ({
      id: s.id, name: s.name, capacity: s.capacity, state: s.free ? 'free' : 'busy',
    })),
    more: Math.max(0, ordered.length - CARD_SPACES),
  }
}
