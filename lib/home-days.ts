/**
 * The days the home page offers in its strip (slice 89): today and the
 * thirteen after it, in Africa/Luanda.
 *
 * Pure and browser-safe. It only names days; whether anything is free on
 * one is the database's answer (resource_is_free), never this file's.
 */

// «quarta», as people say it: beside the numeral «quarta-feira» is a line too long.
const WEEKDAYS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado']
const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro']

/** The stylesheet pairs each day with its numeral by position, so it holds
 *  one rule per day: change this and app/page.module.css together. */
export const HOME_DAYS = 14

export interface HomeDay {
  /** 'YYYY-MM-DD', what the form sends. */
  ymd: string
  /** The day of the month: 2, 15. */
  day: number
  /** «sáb», for the strip. */
  short: string
  /** «sábado» and «janeiro», beside the numeral. */
  weekday: string
  month: string
}

/** `today` is 'YYYY-MM-DD' (todayInLuanda()); empty for anything else. */
export function homeDays(today: string, count = HOME_DAYS): HomeDay[] {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(today)
  if (!m) return []
  const [y, mo, d] = [Number(m[1]), Number(m[2]) - 1, Number(m[3])]
  return Array.from({ length: count }, (_, i) => {
    const date = new Date(Date.UTC(y, mo, d + i))
    const weekday = WEEKDAYS[date.getUTCDay()]!
    return {
      ymd: date.toISOString().slice(0, 10),
      day: date.getUTCDate(),
      short: weekday.slice(0, 3),
      weekday,
      month: MONTHS[date.getUTCMonth()]!,
    }
  })
}
