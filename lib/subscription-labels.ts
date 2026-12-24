// Pure: no database, no secret. Words and parsing for parceiro
// subscriptions (slice 72), shared by the admin screens, the parceiro's
// dashboard and the unit tests.
import { parseMajor, type Minor } from '@/lib/money'

/**
 * The database computes the free period and the status (0070,
 * subscription_free_period, subscription_status). This file only says
 * them in Portuguese and checks what an administrator typed before it
 * reaches the database, which checks again.
 */

/** As subscription_status() returns it. 'lapsed' is a word only: it
 *  hides no listing and refuses no booking (slice 72). */
export type SubscriptionStatus = 'free_period' | 'active' | 'lapsed'

export const STATUS_LABEL: Record<SubscriptionStatus, string> = {
  free_period: 'Período gratuito',
  active: 'Subscrição activa',
  lapsed: 'Período gratuito terminado',
}

/** The periods subscription_plans.period_months accepts (its CHECK). */
export const PERIOD_MONTHS = [1, 3, 6, 12] as const
export type PeriodMonths = (typeof PERIOD_MONTHS)[number]

const PERIOD_WORD: Record<PeriodMonths, string> = {
  1: 'mês', 3: 'trimestre', 6: 'semestre', 12: 'ano',
}

/** «por mês», «por trimestre»… */
export const perPeriod = (months: number): string =>
  `por ${PERIOD_WORD[months as PeriodMonths] ?? `${months} meses`}`

const MONTHS = [
  'janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho',
  'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro',
]

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/

/** True for a real calendar day written YYYY-MM-DD. */
export function isCalendarDay(day: string): boolean {
  const m = DAY.exec(day)
  if (!m) return false
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const date = new Date(Date.UTC(y, mo - 1, d))
  return date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d
}

/** '2027-03-15' → '15 de março de 2027'. A day as the database gives
 *  it (already a Luanda day), so no time zone is involved. */
export function formatDay(day: string): string {
  const m = DAY.exec(day)
  if (!m || !isCalendarDay(day)) return day
  return `${Number(m[3])} de ${MONTHS[Number(m[2]) - 1]} de ${m[1]}`
}

/** What subscription_state() returns, as lib/subscriptions reads it. */
export interface SubscriptionState {
  status: SubscriptionStatus
  /** Launch day, YYYY-MM-DD, or null while the owner has not set it. */
  launchOn: string | null
  /** The Luanda day the owner's account registered its first business:
   *  the same for every business it owns, as is the free period. */
  parceiroSince: string | null
  /** The last free day (a Luanda day, YYYY-MM-DD); null before launch day is set. */
  freeLastDay: string | null
  /** The last paid day, when a paid period was ever recorded. */
  activeLastDay: string | null
  planName: string | null
}

/**
 * The parceiro's one calm line. Never a promise beyond what the database
 * holds: no «para sempre», no price, nothing about charging.
 */
export function subscriptionLine(s: SubscriptionState): string {
  if (!s.launchOn || !s.freeLastDay) return 'Período gratuito começa no lançamento'
  if (s.status === 'free_period') return `Gratuito até ${formatDay(s.freeLastDay)}`
  if (s.status === 'active' && s.activeLastDay) return `Subscrição activa até ${formatDay(s.activeLastDay)}`
  return `Período gratuito terminou a ${formatDay(s.freeLastDay)}`
}

/** The Luanda day (YYYY-MM-DD) of an instant, as the admin list reads a
 *  business's registration. */
export function luandaDay(instant: string): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Luanda', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date(instant))
  const part = (type: string) => parts.find((x) => x.type === type)?.value ?? ''
  return `${part('year')}-${part('month')}-${part('day')}`
}

/**
 * For one row of the team's list of businesses: the day the owner account
 * joined, when it is not this business's own registration day. The free
 * period is the account's, so a later business's last free day counts
 * from that earlier day; without it the row reads like wrong arithmetic.
 * Null for an account's first business (the two days are one).
 */
export function accountSinceNote(registeredAt: string, parceiroSince: string | null): string | null {
  if (!parceiroSince || parceiroSince === luandaDay(registeredAt)) return null
  return `conta de parceiro desde ${formatDay(parceiroSince)}`
}

// ---- what an administrator types -----------------------------------------

/** The bounds of platform_settings.launch_on (its CHECK). */
export const LAUNCH_MIN = '2026-01-01'
export const LAUNCH_MAX = '2040-12-31'

/** A launch day from a date field, or null. */
export function parseLaunchDay(raw: unknown): string | null {
  const day = String(raw ?? '').trim()
  if (!isCalendarDay(day)) return null
  return day >= LAUNCH_MIN && day <= LAUNCH_MAX ? day : null
}

/** The bounds of platform_settings.launch_change_reason (its CHECK). */
export const REASON_MIN = 10
export const REASON_MAX = 500

/** A reason for moving launch day, trimmed, or null when too short or long. */
export function parseLaunchReason(raw: unknown): string | null {
  const text = String(raw ?? '').trim()
  return text.length >= REASON_MIN && text.length <= REASON_MAX ? text : null
}

/** The bounds of subscription_plans (its CHECKs). */
export const PLAN_NAME_MIN = 2
export const PLAN_NAME_MAX = 60
export const PLAN_PRICE_MAX: Minor = 100_000_000_000n

export interface PlanInput {
  name: string
  priceMinor: Minor
  periodMonths: PeriodMonths
  isActive: boolean
}

export type PlanField = 'name' | 'price' | 'period'

/** A plan from a form, or the first field that is wrong. */
export function parsePlanInput(raw: {
  name: unknown; price: unknown; period: unknown; active: unknown
}): { ok: true; plan: PlanInput } | { ok: false; field: PlanField } {
  const name = String(raw.name ?? '').trim()
  if (name.length < PLAN_NAME_MIN || name.length > PLAN_NAME_MAX) return { ok: false, field: 'name' }
  let priceMinor: Minor
  try {
    priceMinor = parseMajor(String(raw.price ?? ''))
  } catch {
    return { ok: false, field: 'price' }
  }
  if (priceMinor < 0n || priceMinor > PLAN_PRICE_MAX) return { ok: false, field: 'price' }
  const period = Number.parseInt(String(raw.period ?? ''), 10)
  if (!(PERIOD_MONTHS as readonly number[]).includes(period)) return { ok: false, field: 'period' }
  return {
    ok: true,
    plan: { name, priceMinor, periodMonths: period as PeriodMonths, isActive: raw.active !== false },
  }
}
