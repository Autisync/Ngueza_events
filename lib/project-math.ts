/**
 * The event planner's arithmetic (slice 50). Pure: no database, no
 * secrets, so it runs in unit tests and in any component.
 *
 * Money stays bigint cêntimos throughout. A percentage is the only number
 * that becomes a JS number, and only after the division is done in
 * integers.
 */
import type { Minor } from './money'

/** A line's state. A personal checklist, so any step may follow any. */
export type PlanItemStatus = 'todo' | 'doing' | 'done' | 'skipped'

/** 'skipped' is "Não preciso" (0056): the line stays, so reconcile never
 *  suggests it again, but it no longer counts as something to treat. */
export const ITEM_STATUSES: readonly PlanItemStatus[] = ['todo', 'doing', 'done', 'skipped']

export const ITEM_STATUS_LABEL: Record<PlanItemStatus, string> = {
  todo: 'Por tratar',
  doing: 'Em contacto',
  done: 'Tratado',
  skipped: 'Não preciso',
}

export function isItemStatus(v: unknown): v is PlanItemStatus {
  return typeof v === 'string' && (ITEM_STATUSES as readonly string[]).includes(v)
}

/** A need's suggested estimate: the budget × its share, in basis points.
 *  `shareOf(500_000_00n, 3000)` → 150 000,00 Kz. Rounds down to the cêntimo. */
export function shareOf(budget: Minor, shareBp: number): Minor {
  if (!Number.isInteger(shareBp) || shareBp < 0 || shareBp > 10_000) {
    throw new Error(`share must be 0–10000 basis points, got ${shareBp}`)
  }
  return (budget * BigInt(shareBp)) / 10_000n
}

const YMD = /^\d{4}-\d{2}-\d{2}$/

/** A YYYY-MM-DD date moved by whole days. UTC date arithmetic, so no
 *  timezone or daylight change can shift it. */
export function addDays(ymd: string, days: number): string {
  const d = new Date(`${ymd}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

/** Whole days from `from` to `to` (both YYYY-MM-DD); negative when `to` is earlier. */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000)
}

/**
 * "Reservar até", as YYYY-MM-DD: the date minus the need's lead time.
 *
 * With `longestWeeks` and `today`, the rule of project_due_date (0071,
 * slice 43c), which the database applies to every line: when the longest
 * lead does not fit between tomorrow and the date, every lead is
 * compressed in proportion into that window, so a new projecto never
 * starts overdue. The order is kept, the longest falls due tomorrow, a
 * lead of 0 stays on the date, and while the date is ahead nothing falls
 * due before tomorrow. Integer arithmetic only, as in SQL.
 */
export function dueDate(
  eventDate: string | null, weeksBefore: number,
  opts: { longestWeeks?: number | null; today?: string } = {},
): string | null {
  if (!eventDate || !YMD.test(eventDate)) return null
  const { longestWeeks, today } = opts
  if (!today || !YMD.test(today)) return addDays(eventDate, -weeksBefore * 7)
  const tomorrow = addDays(today, 1)
  const floor = tomorrow < eventDate ? tomorrow : eventDate
  if (!longestWeeks || longestWeeks <= 0 || addDays(eventDate, -longestWeeks * 7) >= tomorrow) {
    // The plain lead, never before the floor: only a lead longer than the
    // longest given (an optional idea) can meet it here.
    const plain = addDays(eventDate, -weeksBefore * 7)
    return plain > floor ? plain : floor
  }
  const window = Math.max(0, daysBetween(floor, eventDate))
  const lead = Math.min(weeksBefore, longestWeeks) * 7
  const longest = longestWeeks * 7
  return addDays(eventDate, -Math.floor((lead * window + longest - 1) / longest))
}

/**
 * How a line's date reads (slice 43c): «Atrasado» only once its date has
 * passed and it is still to treat; «Prioritário» while a compressed date
 * (brought forward because time is short) is today or later. Nothing for
 * a line treated or marked "Não preciso".
 */
export function itemTiming(
  item: { dueDate: string | null; status: PlanItemStatus; compressed?: boolean },
  today: string,
): 'late' | 'priority' | null {
  if (!item.dueDate || item.status === 'done' || item.status === 'skipped') return null
  if (item.dueDate < today) return 'late'
  return item.compressed ? 'priority' : null
}

/** Today in Luanda, as YYYY-MM-DD. */
export function luandaToday(now: Date = new Date()): string {
  return now.toLocaleDateString('en-CA', { timeZone: 'Africa/Luanda' })
}

/** Whole days from today (in Luanda) to a YYYY-MM-DD date: 0 is today,
 *  negative is past. */
export function daysUntil(dateYmd: string, now: Date = new Date()): number {
  return Math.round((Date.parse(`${dateYmd}T00:00:00Z`) - Date.parse(`${luandaToday(now)}T00:00:00Z`)) / 86_400_000)
}

/** "Faltam 12 dias", "É amanhã", "Foi há 3 dias": the chip on a card. */
export function daysLeftLabel(dateYmd: string | null, now: Date = new Date()): string | null {
  if (!dateYmd) return null
  const d = daysUntil(dateYmd, now)
  if (d === 0) return 'É hoje'
  if (d === 1) return 'É amanhã'
  if (d > 1) return `Faltam ${d} dias`
  if (d === -1) return 'Foi ontem'
  return `Foi há ${-d} dias`
}

/** Lines treated over lines in total, "Não preciso" left out of both.
 *  An empty plan is 0 %, not "done". */
export function preparation(items: readonly { status: PlanItemStatus }[]): { done: number; total: number; pct: number } {
  const total = items.filter((i) => i.status !== 'skipped').length
  const done = items.filter((i) => i.status === 'done').length
  return { done, total, pct: total === 0 ? 0 : Math.floor((done * 100) / total) }
}

/** `part` as a whole-number percentage of `whole`, computed in integers.
 *  Null when there is no whole to measure against. Not capped: 130 % is
 *  the honest answer when spending passed the budget. */
export function percentOf(part: Minor, whole: Minor | null): number | null {
  if (whole === null || whole <= 0n) return null
  return Number((part * 100n) / whole)
}

export interface BudgetSummary {
  budget: Minor | null
  /** Sum of the lines' estimates. */
  estimated: Minor
  /** Sum of what the client says was actually paid or agreed. */
  spent: Minor
  /** Budget − spent; negative when over. Null without a budget. */
  remaining: Minor | null
  /** spent as a % of the budget. */
  usedPct: number | null
  over: boolean
}

/** "Previsto" leaves out the lines marked "Não preciso"; "Gasto" keeps
 *  every line, since money already spent was spent. */
export function budgetSummary(
  budget: Minor | null,
  items: readonly { estimateMinor: Minor | null; actualMinor: Minor | null; status?: string }[],
): BudgetSummary {
  const estimated = items.reduce((s, i) => (i.status === 'skipped' ? s : s + (i.estimateMinor ?? 0n)), 0n)
  const spent = items.reduce((s, i) => s + (i.actualMinor ?? 0n), 0n)
  const remaining = budget === null ? null : budget - spent
  return {
    budget, estimated, spent, remaining,
    usedPct: percentOf(spent, budget),
    over: remaining !== null && remaining < 0n,
  }
}

/** Where to look for a need on NGUEZA: the search, filtered by its
 *  category and, when the plan has them, its municipality, date and size. */
export function supplierSearchHref(opts: {
  categorySlug: string
  /** The município's id. A bare slug can name two municípios once there
   *  is a second province, and /procurar drops an ambiguous one (slice 55). */
  zona?: string | null
  date?: string | null
  guests?: number | null
}): string {
  const q = new URLSearchParams({ categoria: opts.categorySlug })
  if (opts.zona) q.set('zona', opts.zona)
  if (opts.date && daysUntil(opts.date) >= 0) q.set('data', opts.date)
  if (opts.guests) q.set('pessoas', String(opts.guests))
  return `/procurar?${q.toString()}`
}

const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez']
const MONTHS_LONG = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto',
                     'Setembro', 'Outubro', 'Novembro', 'Dezembro']

/** "15 dez 2031" from YYYY-MM-DD, built by hand: pt-PT's own short date is
 *  "15/12/2031", and no timezone gets a chance to move the day. */
export function formatYmd(ymd: string | null, opts: { year?: boolean } = {}): string | null {
  if (!ymd || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return null
  const [y, m, d] = [ymd.slice(0, 4), Number(ymd.slice(5, 7)), Number(ymd.slice(8, 10))]
  return `${d} ${MONTHS[m - 1]}${opts.year === false ? '' : ` ${y}`}`
}

/** "jun" and "Junho de 2031" for a YYYY-MM month: a chart's axis and its tooltip. */
export function monthLabels(ym: string): { short: string; long: string } {
  const m = Number(ym.slice(5, 7))
  return { short: MONTHS[m - 1]!, long: `${MONTHS_LONG[m - 1]} de ${ym.slice(0, 4)}` }
}

/** A share typed as a percentage ("30", "2,5") in basis points, in
 *  integers: no float touches it. Null when unreadable or over 100 %. */
export function percentToBp(raw: string): number | null {
  const m = /^(\d{1,3})(?:[.,](\d{1,2}))?$/.exec(raw.trim())
  if (!m) return null
  const bp = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'))
  return bp <= 10_000 ? bp : null
}

/** 3000 → "30", 250 → "2,5": a share as it is typed back into a field. */
export function bpToPercent(bp: number): string {
  const whole = Math.floor(bp / 100)
  const frac = bp % 100
  return frac === 0 ? String(whole) : `${whole},${String(frac).padStart(2, '0').replace(/0$/, '')}`
}

/** The next date a fixed-day template points at (Natal: the next 25 Dez). */
export function nextDefaultDate(t: { defaultMonth: number | null; defaultDay: number | null }, todayYmd: string): string | null {
  if (!t.defaultMonth || !t.defaultDay) return null
  const [y] = todayYmd.split('-').map(Number) as [number]
  const pad = (n: number) => String(n).padStart(2, '0')
  // 29 Fev falls on 28 Fev in a year without it.
  const on = (year: number) => {
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
    const day = t.defaultMonth === 2 && t.defaultDay === 29 && !leap ? 28 : t.defaultDay!
    return `${year}-${pad(t.defaultMonth!)}-${pad(day)}`
  }
  const thisYear = on(y)
  return thisYear >= todayYmd ? thisYear : on(y + 1)
}

