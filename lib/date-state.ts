/**
 * What `DateState` says (slice 74, plan spec/ux/visitors.md §3.8): the
 * answer for a date, «Livre a ter., 15 dez» or «Ocupado a ter., 15 dez».
 *
 * Pure and browser-safe: it formats a fact the database already decided
 * (resource_is_free, next_free_days). It never decides availability.
 */

const WEEKDAYS = ['dom.', 'seg.', 'ter.', 'qua.', 'qui.', 'sex.', 'sáb.']
const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez']

/**
 * 'YYYY-MM-DD' → «ter., 15 dez», with the year when it is not `today`'s
 * («ter., 15 dez 2037»). Null for anything that is not a real calendar day.
 */
export function shortDay(ymd: string, today?: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd)
  if (!m) return null
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const date = new Date(Date.UTC(y, mo - 1, d))
  // 2037-02-30 rolls over to March: not a day anyone picked.
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) return null
  const year = today && today.slice(0, 4) !== m[1] ? ` ${y}` : ''
  return `${WEEKDAYS[date.getUTCDay()]}, ${d} ${MONTHS[mo - 1]}${year}`
}

/** 'YYYY-MM-DD' → «15 dez», or «15 dez 2037» in another year than
 *  `today`'s: shortDay without the weekday, for a heading (slice 78). */
export function dayMonth(ymd: string, today?: string): string | null {
  const day = shortDay(ymd, today)
  return day ? day.slice(day.indexOf(', ') + 2) : null
}

/**
 * free / busy: the database's answer for a space (resource_is_free).
 * ask (slice 78): there is no such answer to give, because the parceiro
 * offers a service, whose availability is confirmed on each request; the
 * card says so instead of saying nothing, which beside a dated search
 * would read as «livre».
 */
export type DateStateKind = 'free' | 'busy' | 'ask'

const WORD: Record<DateStateKind, string> = { free: 'Livre', busy: 'Ocupado', ask: 'Por confirmar' }

/** «Livre» / «Ocupado» / «Por confirmar», without the day: for a list of
 *  spaces under a card that already names the day (slice 78). */
export function dateStateWord(state: DateStateKind): string {
  return WORD[state]
}

/** «Livre a ter., 15 dez» / «Ocupado a ter., 15 dez» / «Por confirmar a
 *  ter., 15 dez»; null for a bad date. */
export function dateStateLabel(state: DateStateKind, ymd: string, today?: string): string | null {
  const day = shortDay(ymd, today)
  if (!day) return null
  return `${WORD[state]} a ${day}`
}

/**
 * The Saturday the home page's «Com datas livres neste sábado» rail asks
 * about (slice 76): `today` itself when it is a Saturday, otherwise the
 * next one, 1 to 6 days ahead. Both are 'YYYY-MM-DD' in Africa/Luanda
 * (pass todayInLuanda()). Null for anything that is not a real day.
 *
 * This only picks the day. Whether anything is free on it is the
 * database's answer (resource_is_free), never this file's.
 */
export function comingSaturday(today: string): string | null {
  if (!shortDay(today)) return null
  const [y, mo, d] = today.split('-').map(Number) as [number, number, number]
  const date = new Date(Date.UTC(y, mo - 1, d))
  date.setUTCDate(date.getUTCDate() + ((6 - date.getUTCDay() + 7) % 7))
  return date.toISOString().slice(0, 10)
}
