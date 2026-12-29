import type { Price } from '@/lib/money'
import { shortDay } from '@/lib/date-state'
import { formatRating } from '@/lib/booking-labels'

/**
 * What the parceiro profile says (slice 75, plan spec/ux/visitors.md
 * §4.5): the price it leads with, the picked day acknowledged, the fact
 * row and the trust block. Pure and browser-safe. It words facts the
 * database already decided (availability through resource_is_free, the
 * trust numbers through provider_trust_facts); it never decides one.
 */

/**
 * The smallest sample a number is shown from (plan §2.2): below it, show
 * nothing rather than a weak number. provider_trust_facts (0073) applies
 * the same 3 to completed bookings and response time in the database;
 * this applies it to the average of reviews, which visitors may read.
 */
export const TRUST_MIN_SAMPLE = 3

export interface HeadlineService {
  price: Price
  priceUnitLabel: string
  priceCountsPeople: boolean
  /** price_units.sort_order. */
  priceUnitOrder: number
  minCapacity: number | null
}

export interface HeadlinePrice {
  price: Price
  unit: string
  /** «mín. 50»: only for a price per person. */
  minimum: number | null
}

/**
 * The price the booking panel and the sticky bar lead with, with its own
 * unit and minimum, so the number is never read without what it is per.
 *
 * Amounts are compared only within one unit: 15 000 Kz per person is not
 * "cheaper" than 1 800 000 Kz per event, and a venue's visitors compare
 * the hire. The unit is the first, among the priced services, that does
 * not count people, in the price_units order administrators set (evento,
 * dia, hora…); a price per person leads only when nothing else is priced.
 * Within that unit, the lowest, «a partir de» when it is not the whole
 * story: another priced service in the same unit, or a price that is
 * itself a «from» or a range (then its lower end). bigint comparison only
 * (lib/money.ts).
 *
 * 'on_request' when services exist and every one is «sob consulta» (what
 * the parceiro said); null when nothing is listed at all, which is not
 * the same claim (review of slice 75).
 */
export function headlinePrice(services: HeadlineService[]): HeadlinePrice | 'on_request' | null {
  type Priced = HeadlineService & { price: Exclude<Price, { mode: 'on_request' }> }
  const priced = services.filter((s): s is Priced => s.price.mode !== 'on_request')
  if (priced.length === 0) return services.length > 0 ? 'on_request' : null
  // Whole-booking units before per-person ones, then the administrators' order.
  const rank = (s: HeadlineService) => [s.priceCountsPeople ? 1 : 0, s.priceUnitOrder] as const
  const lead = priced.reduce((best, s) => {
    const [p, o] = rank(s)
    const [bp, bo] = rank(best)
    return p < bp || (p === bp && o < bo) ? s : best
  })
  const sameUnit = priced.filter((s) => s.priceUnitLabel === lead.priceUnitLabel && s.priceCountsPeople === lead.priceCountsPeople)
  const low = sameUnit.reduce((best, s) => (s.price.minor < best.price.minor ? s : best))
  const whole = sameUnit.length === 1 && low.price.mode === 'exact'
  return {
    price: whole ? low.price : { mode: 'from', minor: low.price.minor },
    unit: low.priceUnitLabel,
    minimum: low.priceCountsPeople ? low.minCapacity : null,
  }
}

/**
 * The picked day, acknowledged where the visitor acts on it (plan §4.5):
 * «Escolheu ter., 15 dez — Salão Principal está disponível.» or «… não
 * está disponível nesse dia.». «disponível» rather than «livre/ocupado»:
 * a space's name may be feminine («Área Coberta»), and «disponível» needs
 * no agreement. `free` is the database's answer (resource_is_free).
 */
export function pickedAcknowledgement(day: string, today: string, spaceName: string, free: boolean): string | null {
  const when = shortDay(day, today)
  if (!when) return null
  return free
    ? `Escolheu ${when} — ${spaceName} está disponível.`
    : `Escolheu ${when} — ${spaceName} não está disponível nesse dia.`
}

/** The database's answer for one space on the picked day
 *  (resource_is_free through availability()). */
export interface SpaceAnswer {
  resourceId: string
  free: boolean
}

export interface PickedSpace {
  /** The space the panel answers for. */
  id: string
  free: boolean
  /** The other spaces free that same day, in the venue's order. */
  alsoFree: string[]
  /** No space of the venue is free that day. */
  allTaken: boolean
}

/**
 * Which space the booking panel answers for on a picked day (slice 75,
 * review): the one asked for; otherwise the first the database says is
 * free that day; otherwise the first. A venue's other free spaces are
 * returned too, so a taken room never hides a free one, and the page can
 * tell «this room is taken» from «the whole venue is taken». `spaceIds`
 * is the venue's order; `answers` only ever comes from the database.
 */
export function pickSpace(p: { spaceIds: string[]; asked?: string | null; answers: SpaceAnswer[] }): PickedSpace | null {
  if (p.spaceIds.length === 0) return null
  const isFree = (id: string) => p.answers.some((a) => a.resourceId === id && a.free)
  const id = (p.asked && p.spaceIds.includes(p.asked) ? p.asked : undefined)
    ?? p.spaceIds.find(isFree)
    ?? p.spaceIds[0]!
  return {
    id,
    free: isFree(id),
    alsoFree: p.spaceIds.filter((s) => s !== id && isFree(s)),
    allTaken: !p.spaceIds.some(isFree),
  }
}

/** «Responde normalmente em cerca de 3 horas, com base nos pedidos dos
 *  últimos 12 meses.» (the window provider_trust_facts counts). Null
 *  without a number (provider_trust_facts returns none under 3 requests). */
export function responseTimeLabel(hours: number | null | undefined): string | null {
  if (hours == null || !Number.isFinite(hours) || hours <= 0) return null
  const h = Math.ceil(hours)
  const d = Math.round(h / 24)
  const time = h < 24 ? `${h} ${h === 1 ? 'hora' : 'horas'}` : `${d} ${d === 1 ? 'dia' : 'dias'}`
  return `Responde normalmente em cerca de ${time}, com base nos pedidos dos últimos 12 meses.`
}

/** «12 reservas concluídas na NGUEZA». Null without a number, and under
 *  the sample whatever the caller passed. */
export function completedLabel(n: number | null | undefined): string | null {
  if (n == null || !Number.isSafeInteger(n) || n < TRUST_MIN_SAMPLE) return null
  return `${n} reservas concluídas na NGUEZA`
}

export interface RatingSummary {
  /** «4,8», only from TRUST_MIN_SAMPLE reviews. */
  average: string | null
  /** «12 avaliações de reservas concluídas», «Ainda sem avaliações». */
  count: string
  /** «12 avaliações», for the fact row. */
  countShort: string
  /** Whether there are reviews to jump to. */
  any: boolean
}

/**
 * Reviews tied to completed bookings (the only ones getProvider counts).
 * The average shows from 3 of them; under that the count alone, because
 * «5,0» from one review is a weak number (plan §2.2).
 */
export function ratingSummary(average: number | null | undefined, count: number): RatingSummary {
  if (!count || count < 1) return { average: null, count: 'Ainda sem avaliações', countShort: 'Sem avaliações', any: false }
  const noun = `${count} ${count === 1 ? 'avaliação' : 'avaliações'}`
  return {
    average: average != null && count >= TRUST_MIN_SAMPLE ? formatRating(average) : null,
    count: `${noun} de reservas concluídas`,
    countShort: noun,
    any: true,
  }
}

/** The average for structured data: none under the sample either. */
export function publicRatingAverage(average: number | null | undefined, count: number): number | null {
  return average != null && count >= TRUST_MIN_SAMPLE ? average : null
}

/**
 * The fact row under the name (plan §4.5), one line instead of a pill
 * each: «Até 300 pessoas · 8 anos de actividade (declarado) · Talatona».
 * The capacity is the largest space's; only when no space has one, the
 * largest a service declares (a DJ's «até 300 pessoas»). A venue's menu
 * or catering may serve more than the room holds, so it never sets the
 * venue's figure (review of slice 75). Every part is what the parceiro
 * declared, and says so where it is a claim.
 */
export function factRow(p: {
  spaceCapacities: (number | null | undefined)[]
  serviceCapacities: (number | null | undefined)[]
  yearsDeclared: number | null | undefined
  place: string | null | undefined
}): string[] {
  const largest = (xs: (number | null | undefined)[]) => xs.reduce<number>((max, c) => (c && c > max ? c : max), 0)
  const cap = largest(p.spaceCapacities) || largest(p.serviceCapacities)
  return [
    cap > 0 ? `Até ${cap} pessoas` : null,
    p.yearsDeclared && p.yearsDeclared > 0
      ? `${p.yearsDeclared} ${p.yearsDeclared === 1 ? 'ano' : 'anos'} de actividade (declarado)`
      : null,
    p.place || null,
  ].filter((x): x is string => Boolean(x))
}

/**
 * Where the profile's gates lead, keeping what the visitor chose (plan
 * §2.6, slices 41c and 43c): back here after signing in or creating an
 * account, with the day, and the space on a venue; and the quote request
 * for the category and zone, with the day. A service profile has no space
 * and no calendar yet, but the day asked about (?data=) still survives.
 */
export function profileLinks(p: {
  slug: string
  /** ?data=, already checked (a real day, not in the past), any type. */
  askedDate: string | undefined
  /** A venue's picked day and space. */
  picked: { date: string; spaceId: string } | null
  categoryId: string
  locationId: string
}): { bookingReturn: string; quote: string } {
  const day = p.picked?.date ?? p.askedDate
  const back = day
    ? `?${new URLSearchParams({ mes: day.slice(0, 7), data: day, ...(p.picked ? { espaco: p.picked.spaceId } : {}) })}`
    : ''
  return {
    bookingReturn: `/fornecedor/${p.slug}${back}#reservar`,
    quote: `/pedir-orcamento?${new URLSearchParams({ categoria: p.categoryId, zona: p.locationId, ...(day ? { data: day } : {}) })}`,
  }
}
