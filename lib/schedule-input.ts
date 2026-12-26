// Pure: no database, no server-only. The shapes of slice 59a's painel forms
// (opening hours, time off, an offering's appointment terms) and the labels
// they show, so they can be unit-tested and the database stays the judge.
import { z } from 'zod'

/** ISO weekdays, as provider_working_hours.weekday stores them (1 = Monday). */
export const WEEKDAYS: readonly { day: number; label: string }[] = [
  { day: 1, label: 'Segunda-feira' },
  { day: 2, label: 'Terça-feira' },
  { day: 3, label: 'Quarta-feira' },
  { day: 4, label: 'Quinta-feira' },
  { day: 5, label: 'Sexta-feira' },
  { day: 6, label: 'Sábado' },
  { day: 7, label: 'Domingo' },
]

/** At most this many intervals a day per scope (provider_working_hours_per_day). */
export const INTERVALS_PER_DAY = 3

export interface Interval {
  weekday: number
  /** 'HH:MM', Luanda time. */
  opens: string
  /** 'HH:MM', or '24:00' for the end of the day. */
  closes: string
}

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/

/** Minutes after midnight of 'HH:MM' (or '24:00'), or null if it is not one. */
export function minutesOf(value: string): number | null {
  if (value === '24:00') return 1440
  const m = HHMM.exec(value)
  return m ? Number(m[1]) * 60 + Number(m[2]) : null
}

/** 'HH:MM' for minutes after midnight; 1440 is '24:00'. */
export function hhmm(minutes: number): string {
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}

/** How an interval reads: «08:00 – 12:00»; the end of the day is «24:00». */
export function intervalLabel(i: Pick<Interval, 'opens' | 'closes'>): string {
  return `${i.opens} – ${i.closes}`
}

export type WeekError = 'hora' | 'minutos' | 'ordem' | 'sobreposto'

export type WeekParse =
  | { ok: true; intervals: Interval[] }
  | { ok: false; error: WeekError; weekday: number }

/**
 * Reads the weekly form: for each day `d{N}_fechado` ("on" closes the day)
 * and up to three pairs `d{N}_{i}_de` / `d{N}_{i}_ate`. A pair left empty
 * is ignored; a day with no pair, or ticked «Fechado», is closed. «Até»
 * 00:00 means midnight, the end of the day, so «De 00:00 Até 00:00» is
 * the whole day (and a stored 24:00 shown back as 00:00 saves unchanged).
 *
 * Checks what the database checks (opens < closes, five-minute marks, no
 * overlap within the day), so the parceiro is told which day is wrong; the
 * database stays the judge.
 */
export function parseWeek(get: (name: string) => string | null): WeekParse {
  const intervals: Interval[] = []
  for (const { day } of WEEKDAYS) {
    if (get(`d${day}_fechado`) === 'on') continue
    const today: { opens: number; closes: number }[] = []
    for (let i = 0; i < INTERVALS_PER_DAY; i++) {
      const de = (get(`d${day}_${i}_de`) ?? '').trim()
      const ate = (get(`d${day}_${i}_ate`) ?? '').trim()
      if (de === '' && ate === '') continue
      const opens = minutesOf(de)
      let closes = minutesOf(ate)
      if (opens === null || closes === null) return { ok: false, error: 'hora', weekday: day }
      // No interval ends at 00:00 of its own day: «Até 00:00» is midnight,
      // and «De 00:00 Até 00:00» the whole day (00:00–24:00).
      if (closes === 0) closes = 1440
      if (opens % 5 !== 0 || closes % 5 !== 0) return { ok: false, error: 'minutos', weekday: day }
      if (opens >= closes) return { ok: false, error: 'ordem', weekday: day }
      today.push({ opens, closes })
    }
    today.sort((a, b) => a.opens - b.opens)
    for (let i = 1; i < today.length; i++) {
      if (today[i]!.opens < today[i - 1]!.closes) return { ok: false, error: 'sobreposto', weekday: day }
    }
    for (const t of today) intervals.push({ weekday: day, opens: hhmm(t.opens), closes: hhmm(t.closes) })
  }
  return { ok: true, intervals }
}

// ---------------------------------------------------------------------
// An offering's appointment terms (services, 0077)
// ---------------------------------------------------------------------

/** «Antecedência mínima», in minutes: the choices the form offers. */
export const NOTICE_OPTIONS: readonly { minutes: number; label: string }[] = [
  { minutes: 0, label: 'Sem antecedência' },
  { minutes: 30, label: '30 minutos' },
  { minutes: 60, label: '1 hora' },
  { minutes: 120, label: '2 horas' },
  { minutes: 180, label: '3 horas' },
  { minutes: 360, label: '6 horas' },
  { minutes: 720, label: '12 horas' },
  { minutes: 1440, label: '1 dia' },
  { minutes: 2880, label: '2 dias' },
  { minutes: 4320, label: '3 dias' },
  { minutes: 10080, label: '7 dias' },
]

/** «Horas de início»: slot_step_minutes's allowed values. */
export const STEP_OPTIONS: readonly number[] = [10, 15, 20, 30, 60]

export type ServicePlace = 'at_provider' | 'at_client' | 'remote'

export const PLACE_LABEL: Record<ServicePlace, string> = {
  at_provider: 'No espaço do parceiro',
  at_client: 'Em casa do cliente',
  remote: 'À distância',
}

const optionalInt = z.preprocess(
  (v) => (v === undefined || v === null || String(v).trim() === '' ? undefined : String(v).trim()),
  z.coerce.number().int().optional(),
)

export const serviceTermsInput = z.object({
  /** Empty: no duration, booked as a free window (as before 0077). */
  durationMinutes: optionalInt.pipe(z.number().int().min(5).max(720).multipleOf(5).optional()),
  bufferMinutes: optionalInt.pipe(z.number().int().min(0).max(240).multipleOf(5).optional())
    .transform((v) => v ?? 0),
  noticeMinutes: z.coerce.number().int().min(0).max(10080).default(60),
  slotStepMinutes: z.coerce.number().int().refine((v) => STEP_OPTIONS.includes(v)).default(30),
  servicePlace: z.preprocess(
    (v) => (v === undefined || v === null || v === '' ? null : v),
    z.enum(['at_provider', 'at_client', 'remote']).nullable(),
  ),
})
export type ServiceTerms = z.infer<typeof serviceTermsInput>

/** «45 min», «1 h», «1 h 30 min». */
export function durationLabel(minutes: number): string {
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  if (h === 0) return `${m} min`
  return m === 0 ? `${h} h` : `${h} h ${m} min`
}

// ---------------------------------------------------------------------
// Time off (provider_time_off, 0077)
// ---------------------------------------------------------------------

const DATE = /^\d{4}-\d{2}-\d{2}$/

/** The calendar day after 'YYYY-MM-DD' (no time zone involved). */
export function nextDay(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number) as [number, number, number]
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10)
}

const isRealDate = (ymd: string) => {
  if (!DATE.test(ymd)) return false
  const [y, m, d] = ymd.split('-').map(Number) as [number, number, number]
  const t = new Date(Date.UTC(y, m - 1, d))
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d
}

const blankToUndefined = (v: unknown) => (v === undefined || v === null || String(v).trim() === '' ? undefined : String(v).trim())

export const timeOffInput = z
  .object({
    fromDate: z.string().refine(isRealDate),
    fromTime: z.preprocess(blankToUndefined, z.string().regex(HHMM).optional()),
    toDate: z.string().refine(isRealDate),
    toTime: z.preprocess(blankToUndefined, z.string().regex(HHMM).optional()),
    serviceId: z.preprocess(blankToUndefined, z.guid().optional()),
    note: z.preprocess(blankToUndefined, z.string().max(300).optional()),
  })
  .transform((v, ctx) => {
    // Without times the days are whole: from the first day's 00:00 to the
    // end of the last (the next day's 00:00). Local Luanda wall-clock
    // times; the database turns them into instants ("at time zone").
    const startsLocal = `${v.fromDate} ${v.fromTime ?? '00:00'}`
    const endsLocal = v.toTime ? `${v.toDate} ${v.toTime}` : `${nextDay(v.toDate)} 00:00`
    if (endsLocal <= startsLocal) {
      ctx.addIssue({ code: 'custom', path: ['toDate'], message: 'termina antes de começar' })
      return z.NEVER
    }
    return { startsLocal, endsLocal, serviceId: v.serviceId ?? null, note: v.note ?? null }
  })
export type TimeOffInput = z.infer<typeof timeOffInput>

/** A keyset cursor for the time-off list: `<iso>_<uuid>`. */
export function parseCursor(raw: string | undefined): { startsAt: string; id: string } | null {
  if (!raw) return null
  const at = raw.lastIndexOf('_')
  if (at < 0) return null
  const startsAt = raw.slice(0, at)
  const id = raw.slice(at + 1)
  if (Number.isNaN(Date.parse(startsAt))) return null
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return null
  return { startsAt: new Date(startsAt).toISOString(), id }
}

export const cursorOf = (row: { startsAt: string; id: string }) => `${row.startsAt}_${row.id}`

/** «Tem 2 marcações nesse período. Recuse ou cancele as que não puder fazer.» */
export function overlapNotice(n: number): string | null {
  if (n <= 0) return null
  return n === 1
    ? 'Tem 1 pedido ou reserva nesse período. Recuse ou cancele se não o puder fazer.'
    : `Tem ${n} pedidos ou reservas nesse período. Recuse ou cancele os que não puder fazer.`
}

const LUANDA = 'Africa/Luanda'
const dayFmt = new Intl.DateTimeFormat('pt-PT', { timeZone: LUANDA, day: 'numeric', month: 'long', year: 'numeric' })
const timeFmt = new Intl.DateTimeFormat('pt-PT', { timeZone: LUANDA, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const isMidnight = (d: Date) => timeFmt.format(d) === '00:00'

/**
 * How a period of time off reads, in Luanda: «20 de dezembro de 2026 a 27
 * de dezembro de 2026» for whole days (midnight to midnight, the last day
 * shown is the one before the end), otherwise with the times.
 */
export function timeOffLabel(startsIso: string, endsIso: string): string {
  const start = new Date(startsIso)
  const end = new Date(endsIso)
  if (isMidnight(start) && isMidnight(end)) {
    const last = new Date(end.getTime() - 1)
    const first = dayFmt.format(start)
    const final = dayFmt.format(last)
    return first === final ? `${first} (dia inteiro)` : `${first} a ${final}`
  }
  const a = `${dayFmt.format(start)}, ${timeFmt.format(start)}`
  const b = dayFmt.format(start) === dayFmt.format(end)
    ? timeFmt.format(end)
    : `${dayFmt.format(end)}, ${timeFmt.format(end)}`
  return `${a} – ${b}`
}
