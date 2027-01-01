import type { BookingStatus } from '@/lib/booking'
import { calendarDate, todayInLuanda } from '@/lib/safe'

/**
 * Portuguese labels and the pill colour for each booking state. Pure and
 * side-effect free, shared by the client and supplier screens so the
 * same status never reads two different ways depending on which side is
 * looking at it.
 */

export const STATUS_LABEL: Record<BookingStatus, string> = {
  requested: 'Pedido enviado', accepted: 'Aceite — aguarda pagamento',
  awaiting_payment: 'Aguarda pagamento', confirmed: 'Confirmada',
  completed: 'Concluída', expired: 'Expirou', rejected: 'Rejeitada',
  cancelled_client: 'Cancelada pelo cliente', cancelled_provider: 'Cancelada pelo parceiro',
  no_show: 'Não compareceu', blocked: 'Bloqueada',
  unavailable: 'Data indisponível',
}

/** The same states as the parceiro reads them (slice 43c, P1). A request
 *  is the parceiro's to answer, so it reads «Por responder» there, never
 *  the client's «Pedido enviado». */
export const PROVIDER_STATUS_LABEL: Record<BookingStatus, string> = {
  ...STATUS_LABEL,
  requested: 'Por responder',
  accepted: 'Aceite — falta pedir o pagamento',
  cancelled_provider: 'Cancelada por si',
}

export const STATUS_CLASS: Record<BookingStatus, 'wait' | 'ok' | 'bad' | 'off'> = {
  requested: 'wait', accepted: 'wait', awaiting_payment: 'wait', confirmed: 'ok',
  completed: 'ok', expired: 'off', rejected: 'bad', cancelled_client: 'off',
  cancelled_provider: 'off', no_show: 'bad', blocked: 'off', unavailable: 'off',
}

// ---------------------------------------------------------------------
// Two kinds of booking (slice 59b, D11): a «reserva» of a space or a free
// window, and a «marcação», an appointment of an offering with a duration
// (bookings.appointment, 0078). Owner decision 10: «marcação» means an
// appointment, «reserva» a slot or space.
// ---------------------------------------------------------------------
export type BookingKind = 'reserva' | 'marcacao'

export const bookingKind = (appointment: boolean | null | undefined): BookingKind =>
  appointment ? 'marcacao' : 'reserva'

export const KIND_LABEL: Record<BookingKind, {
  noun: string; Noun: string; request: string; confirmed: string; ask: string
}> = {
  reserva: {
    noun: 'reserva', Noun: 'Reserva', request: 'Pedido de reserva',
    confirmed: 'Reserva confirmada', ask: 'Solicitar reserva',
  },
  marcacao: {
    noun: 'marcação', Noun: 'Marcação', request: 'Pedido de marcação',
    confirmed: 'Marcação confirmada', ask: 'Pedir marcação',
  },
}

/** The client's status label for this kind: an appointment's time, not a
 *  date, is what another client took or the parceiro marked as occupied. */
export function statusLabel(status: BookingStatus, appointment: boolean): string {
  if (appointment && status === 'unavailable') return 'Hora indisponível'
  if (appointment && status === 'blocked') return 'Horário ocupado'
  return STATUS_LABEL[status]
}

/** The parceiro's status label for this kind. */
export function providerStatusLabel(status: BookingStatus, appointment: boolean): string {
  if (appointment && status === 'unavailable') return 'Hora indisponível'
  if (appointment && status === 'blocked') return 'Horário ocupado'
  return PROVIDER_STATUS_LABEL[status]
}

/** The appointment form's refusals (0078), by the code in ?erro=, next to
 *  the field that was wrong. */
export const APPOINTMENT_ERROR: Record<string, string> = {
  fora_do_horario: 'Esse horário está fora do horário do parceiro. Escolha outra hora.',
  ausente: 'O parceiro não está disponível nesse período. Escolha outro dia.',
  antecedencia: 'Essa hora está demasiado próxima. Escolha uma hora mais tarde.',
  morada: 'Indique uma morada numa zona onde o parceiro atende.',
  hora: 'Escolha uma das horas livres.',
}

/** The refusals shown beside the free times or the address. Any other is
 *  shown where #reservar lands, and the redirect goes there (slice 84). */
export const FIELD_ERRORS = ['fora_do_horario', 'ausente', 'antecedencia', 'horario_cheio', 'hora', 'morada']

/** Where the work happens (0077), as the client reads it. */
export const PLACE_LABEL: Record<'at_provider' | 'at_client' | 'remote', string> = {
  at_provider: 'No espaço do parceiro',
  at_client: 'Em sua casa',
  remote: 'À distância',
}

/** The same, as the parceiro reads it. */
export const PROVIDER_PLACE_LABEL: Record<'at_provider' | 'at_client' | 'remote', string> = {
  at_provider: 'No seu espaço',
  at_client: 'Em casa do cliente',
  remote: 'À distância',
}

/** The services a client may name in the free-window form (slice 59b):
 *  capacity_slot offerings with no duration. Not a home service: until
 *  0079 gives the request an address, the database refuses every client
 *  request that names one (bookings_address_required), and that form has
 *  no address to give. */
export function windowServiceChoices<T extends {
  fulfilmentModel: string
  appointment: boolean
  servicePlace: 'at_provider' | 'at_client' | 'remote' | null
}>(services: readonly T[]): T[] {
  return services.filter((sv) => sv.fulfilmentModel === 'capacity_slot' && !sv.appointment && sv.servicePlace !== 'at_client')
}

/** «30 min», «1 h», «1 h 30 min». */
export function durationLabel(minutes: number): string {
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  if (h === 0) return `${m} min`
  return m === 0 ? `${h} h` : `${h} h ${m} min`
}

/** «10:30», the time of an instant in Luanda. */
export function luandaClock(iso: string | Date): string {
  return new Date(iso).toLocaleTimeString('pt-PT', {
    timeZone: 'Africa/Luanda', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  })
}

/** «10:30 – 11:00»: a free start and where it ends. */
export function slotLabel(startIso: string | Date, durationMinutes: number): string {
  const end = new Date(new Date(startIso).getTime() + durationMinutes * 60_000)
  return `${luandaClock(startIso)} – ${luandaClock(end)}`
}

/** «18:00–02:00», the hours of a booking in Luanda; a block of the whole day says so. */
export function slotSpan(startsAt: string | Date, endsAt: string | Date): string {
  const span = `${luandaClock(startsAt)}–${luandaClock(endsAt)}`
  return span === '00:00–23:59' ? 'o dia todo' : span
}

const WEEKDAYS_SHORT = ['Dom.', 'Seg.', 'Ter.', 'Qua.', 'Qui.', 'Sex.', 'Sáb.']

/**
 * An appointment as both sides read it: «Ter. 15 dez · 10:30–11:00 · 30
 * min», in Luanda; the year only when it is not this one.
 */
export function appointmentWhen(startsAt: string | Date, endsAt: string | Date, now: Date = new Date()): string {
  const ymd = new Date(startsAt).toLocaleDateString('en-CA', { timeZone: 'Africa/Luanda' })
  const [y, m, d] = ymd.split('-').map(Number) as [number, number, number]
  const weekday = WEEKDAYS_SHORT[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]!
  const thisYear = Number(now.toLocaleDateString('en-CA', { timeZone: 'Africa/Luanda' }).slice(0, 4))
  const minutes = Math.round((new Date(endsAt).getTime() - new Date(startsAt).getTime()) / 60_000)
  return `${weekday} ${d} ${MONTHS_SHORT[m - 1]}${y === thisYear ? '' : ` ${y}`} · `
    + `${luandaClock(startsAt)}–${luandaClock(endsAt)} · ${durationLabel(minutes)}`
}

/** How far off an appointment is: «Hoje às 10:30», «Amanhã às 10:30»,
 *  «Faltam 3 dias»; null once its day has passed. */
export function appointmentDayHint(startsAt: string | Date, now: Date = new Date()): string | null {
  const days = Math.round((Date.parse(new Date(startsAt).toLocaleDateString('en-CA', { timeZone: 'Africa/Luanda' }))
    - Date.parse(now.toLocaleDateString('en-CA', { timeZone: 'Africa/Luanda' }))) / 86_400_000)
  if (days === 0) return `Hoje às ${luandaClock(startsAt)}`
  if (days === 1) return `Amanhã às ${luandaClock(startsAt)}`
  return days > 1 ? `Faltam ${days} dias` : null
}

/** A short reference both sides can quote on WhatsApp: the id's first block. */
export function bookingRef(id: string): string {
  return id.slice(0, 8).toUpperCase()
}

/** "15/12/2026", in Luanda. */
export function eventDay(iso: string): string {
  return new Date(iso).toLocaleDateString('pt-PT', { timeZone: 'Africa/Luanda' })
}

export function formatWhen(iso: string): string {
  return new Date(iso).toLocaleString('pt-PT', {
    timeZone: 'Africa/Luanda', dateStyle: 'long', timeStyle: 'short',
  })
}

// Shared with app/review-actions.ts's error redirects — one small,
// generic "URL error code → Portuguese message" table beats a second
// one for the one extra key reviews need.
export const TRANSITION_ERROR: Record<string, string> = {
  slot_taken: 'Essa data já não está disponível.',
  capacity_full: 'Esse horário já está completo: o serviço já tem todas as marcações que aceita ao mesmo tempo.',
  illegal_transition: 'Esta reserva já não pode mudar para esse estado.',
  not_found: 'Reserva não encontrada.',
  not_allowed: 'Não tem permissão para fazer essa alteração.',
  already_reviewed: 'Esta reserva já tem uma avaliação.',
  terms_required: 'Indique o valor total acordado para pedir o pagamento.',
  invalid_terms: 'O sinal não pode ser maior do que o total. Use valores como 450.000 ou 450.000,50.',
  reason_required: 'Diga ao cliente porque está a cancelar.',
  refund_amount: 'Indique o valor devolvido, por exemplo 450.000.',
  dados: 'Verifique os dados introduzidos.',
}

const RATING = new Intl.NumberFormat('pt-AO', { minimumFractionDigits: 1, maximumFractionDigits: 1 })

/** "4,5" — pt-AO decimals, not the JavaScript "4.5". */
export const formatRating = (n: number) => RATING.format(n)

/** "1 avaliação", "3 avaliações". */
export const reviewCountLabel = (n: number) => `${n} ${n === 1 ? 'avaliação' : 'avaliações'}`

// ---------------------------------------------------------------------
// Cancellation tiers as words (slice 32). Mirrors compute_refund_pct()
// (0026) exactly: the refund is the highest tier whose days_before is
// at most the notice given, measured to the minute from the event's own
// start; with no tier met, nothing.
// ---------------------------------------------------------------------
export interface TierStep {
  label: string
  refundPct: number
  /** Dated steps only: this cut-off has already gone by. */
  past?: boolean
}

type Tier = { daysBefore: number; refundPct: number }
/** Most notice first, without tiers that pay the same as whatever applies
 *  just below them — the platform default ends in an explicit 0% tier,
 *  which otherwise printed "0%" twice. Dropping such a tier never changes
 *  what compute_refund_pct() returns. */
function byNoticeDesc(tiers: Tier[]): Tier[] {
  const sorted = [...tiers].sort((a, b) => b.daysBefore - a.daysBefore)
  const kept: Tier[] = []
  // Bottom up: a tier paying the same as what applies below it (the next
  // kept tier, or nothing at all) adds no step — whoever gives that much
  // notice also satisfies the tier below.
  for (let i = sorted.length - 1; i >= 0; i--) {
    const below = kept[0]?.refundPct ?? 0
    if (sorted[i]!.refundPct !== below) kept.unshift(sorted[i]!)
  }
  return kept
}
const days = (n: number) => (n === 1 ? '1 dia' : `${n} dias`)

/** Before there is a date: "Com pelo menos 30 dias de antecedência — 100%". */
export function relativeTierSteps(tiers: Tier[]): TierStep[] {
  const sorted = byNoticeDesc(tiers)
  const steps: TierStep[] = sorted.map((t) => ({
    label: t.daysBefore === 0
      ? 'Até ao início da reserva'
      : `Com pelo menos ${days(t.daysBefore)} de antecedência`,
    refundPct: t.refundPct,
  }))
  const least = sorted.at(-1)
  if (!least || least.daysBefore > 0) {
    steps.push({
      label: least ? `Com menos de ${days(least.daysBefore)}` : 'Em qualquer altura',
      refundPct: 0,
    })
  }
  return steps
}

/** With a date: "Até 21 de outubro de 2027 às 10:00 — 100%". */
export function datedTierSteps(tiers: Tier[], startsAtIso: string, now: Date = new Date()): TierStep[] {
  const start = new Date(startsAtIso).getTime()
  const sorted = byNoticeDesc(tiers)
  const cutoff = (t: Tier) => new Date(start - t.daysBefore * 86_400_000)
  const steps: TierStep[] = sorted.map((t) => ({
    label: `Até ${formatWhen(cutoff(t).toISOString())}`,
    refundPct: t.refundPct,
    past: cutoff(t) < now,
  }))
  const least = sorted.at(-1)
  if (least && least.daysBefore > 0) {
    steps.push({
      label: `Depois de ${formatWhen(cutoff(least).toISOString())}`,
      refundPct: 0,
      past: false,
    })
  }
  return steps
}

// ---------------------------------------------------------------------
// The one thing to do next (slice 32). The client's booking page used to
// list facts and leave the client to work out the next move; this says
// it, with the deadline the database will actually enforce.
// ---------------------------------------------------------------------
export interface NextStep {
  title: string
  detail: string
  action?: { label: string; href: string }
  tone: 'wait' | 'act' | 'done'
}

export function nextStep(b: {
  status: BookingStatus
  providerName: string
  startsAt: string
  expiresAt: string | null
  /** A proof is in and not rejected. */
  proofSubmitted: boolean
  /** Formatted "540 000,00 Kz", or null when no terms were set. */
  dueNow: string | null
  canReview: boolean
  address: string | null
  /** The supplier published a phone or WhatsApp, so #contacto exists. */
  canContact?: boolean
  /** An appointment (0078): a time, not a date, and it answers before it. */
  appointment?: boolean
}, now: Date = new Date()): NextStep | null {
  const deadline = b.expiresAt ? formatWhen(b.expiresAt) : null
  switch (b.status) {
    case 'requested':
      return {
        tone: 'wait',
        title: 'À espera da resposta do parceiro',
        detail: b.appointment
          ? `${b.providerName} tem ${deadline ? `até ${deadline}` : 'até à hora marcada'} para responder. A hora ainda não está reservada para si.`
          : `${b.providerName} tem ${deadline ? `até ${deadline}` : '48 horas'} para responder. A data ainda não está reservada para si.`,
      }
    case 'accepted':
      return {
        tone: 'wait',
        title: 'Aceite — falta o pedido de pagamento',
        detail: `${b.providerName} aceitou. O pedido de pagamento, com o valor e como pagar, chega por email e aparece aqui${deadline ? `. Se nada acontecer até ${deadline}, o pedido expira` : ''}.`,
        ...(b.canContact ? { action: { label: 'Falar com o parceiro', href: '#contacto' } } : {}),
      }
    case 'awaiting_payment':
      return b.proofSubmitted
        ? {
            tone: 'wait',
            title: 'Comprovativo enviado — aguarda o parceiro',
            detail: `${b.providerName} confirma a reserva quando vir o pagamento na conta.${deadline ? ` A data fica guardada para si até ${deadline}.` : ''}`,
          }
        : {
            tone: 'act',
            title: b.dueNow ? `Pague ${b.dueNow} e envie o comprovativo` : 'Pague e envie o comprovativo',
            detail: `${deadline ? `Até ${deadline}. ` : ''}Se o prazo passar sem comprovativo, a data é libertada para outros clientes.`,
            action: { label: 'Enviar comprovativo', href: '#pagamento' },
          }
    case 'confirmed': {
      const today = new Date(now.toLocaleDateString('en-CA', { timeZone: 'Africa/Luanda' }))
      const eventDay = new Date(new Date(b.startsAt).toLocaleDateString('en-CA', { timeZone: 'Africa/Luanda' }))
      const left = Math.round((eventDay.getTime() - today.getTime()) / 86_400_000)
      const hint = b.appointment ? appointmentDayHint(b.startsAt, now) : null
      const when = hint ? `${hint}.`
        : left > 1 ? `Faltam ${left} dias.` : left === 1 ? 'É amanhã.' : left === 0 ? 'É hoje.' : ''
      return {
        tone: 'done',
        title: b.appointment ? 'Marcação confirmada' : 'Reserva confirmada',
        detail: [when, b.address ? `Local: ${b.address}.` : ''].filter(Boolean).join(' '),
        ...(b.address
          ? { action: { label: 'Ver no mapa', href: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(b.address)}` } }
          : {}),
      }
    }
    case 'completed':
      return b.canReview
        ? {
            tone: 'act',
            title: 'Como correu?',
            detail: 'A sua avaliação, verificada por esta reserva, ajuda outros clientes a escolher.',
            action: { label: 'Avaliar', href: '#avaliar' },
          }
        : null
    default:
      return null
  }
}

// ---------------------------------------------------------------------
// The month calendar (slice 44, review R007). Pure date arithmetic on
// YYYY-MM-DD strings — no time zone can shift a day here, because no
// instant is ever constructed for a calendar day.
// ---------------------------------------------------------------------
export interface MonthGrid {
  month: string          // YYYY-MM
  label: string          // "dezembro de 2026"
  first: string          // YYYY-MM-01
  days: number
  /** Blank cells before the 1st, Monday-first. */
  leading: number
  prev: string
  next: string
}

const MONTHS_PT = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho',
                   'agosto', 'setembro', 'outubro', 'novembro', 'dezembro']

const shift = (month: string, by: number): string => {
  const [y, m] = month.split('-').map(Number) as [number, number]
  const t = y * 12 + (m - 1) + by
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`
}

/** A valid YYYY-MM within [from, from + 18 months], or `from` itself. */
export function clampMonth(raw: string | undefined, from: string): string {
  if (!raw || !/^\d{4}-(0[1-9]|1[0-2])$/.test(raw)) return from
  if (raw < from) return from
  return raw > shift(from, 18) ? shift(from, 18) : raw
}

export function monthGrid(month: string): MonthGrid {
  const [y, m] = month.split('-').map(Number) as [number, number]
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate()
  const weekday = new Date(Date.UTC(y, m - 1, 1)).getUTCDay()   // 0 = Sunday
  return {
    month, label: `${MONTHS_PT[m - 1]} de ${y}`, first: `${month}-01`, days,
    leading: (weekday + 6) % 7, prev: shift(month, -1), next: shift(month, 1),
  }
}

/**
 * The start and end of an event, in Luanda time (slice 44 adds endDate).
 * An end time at or before the start time means the event runs past
 * midnight — a party from 20:00 to 02:00 is the normal case here. Returns
 * null for a day that does not exist, an end before the start, or more
 * than a week in all.
 */
export function eventWindow(
  date: string, startTime: string, endTime: string, endDate?: string,
): { startsAt: Date; endsAt: Date } | null {
  if (!calendarDate(date)) return null
  // Multi-day (slice 44): the last day must exist, not precede the first,
  // and the whole event stays within a week — longer is a lease, not an event.
  if (endDate !== undefined && (!calendarDate(endDate) || endDate < date)) return null
  const lastDay = endDate && endDate > date ? endDate : date
  const startsAt = new Date(`${date}T${startTime}:00+01:00`) // Africa/Luanda, UTC+1
  let endsAt = new Date(`${lastDay}T${endTime}:00+01:00`)
  if (!Number.isFinite(startsAt.getTime()) || !Number.isFinite(endsAt.getTime())) return null
  if (!(endsAt > startsAt)) endsAt = new Date(endsAt.getTime() + 24 * 3600_000)
  if (endsAt.getTime() - startsAt.getTime() > 7 * 24 * 3600_000) return null
  return { startsAt, endsAt }
}

// ---------------------------------------------------------------------
// The client's list of bookings (slice 48): what needs them, what is
// coming, what is past — rather than one undifferentiated column.
// ---------------------------------------------------------------------
// startsAt is typed as a string, but pg hands back a Date at runtime; every
// comparison below goes through new Date() so either works.
type Listable = { id: string; status: string; startsAt: string | Date; endsAt: string | Date; appointment?: boolean }
const LIVE = new Set(['requested', 'accepted', 'awaiting_payment', 'confirmed'])
const MONTHS_SHORT = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez']

export function groupClientBookings<T extends Listable>(bookings: T[], now: Date = new Date()) {
  const live = bookings.filter((b) => LIVE.has(b.status) && new Date(b.endsAt) >= now)
  const byStart = (a: T, b: T) => new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime()
  return {
    /** Something only the client can do: pay and send proof. */
    action: live.filter((b) => b.status === 'awaiting_payment').sort(byStart),
    upcoming: live.filter((b) => b.status !== 'awaiting_payment').sort(byStart),
    past: bookings.filter((b) => !live.includes(b)).sort((a, b) => byStart(b, a)),
  }
}

/**
 * The parceiro's list (slice 92), in the client's order: what waits for
 * their answer, the nearest deadline first; what is coming, soonest first;
 * what has passed or ended, latest first. A request whose day has passed
 * can no longer be answered, so it is in the past too.
 */
export function groupProviderBookings<T extends Listable & { expiresAt: string | Date | null }>(bookings: T[], now: Date = new Date()) {
  const { action, upcoming, past } = groupClientBookings(bookings, now)
  const byStart = (a: T, b: T) => new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime()
  const blocks = past.filter((b) => b.status === 'blocked' && new Date(b.endsAt) >= now)
  return {
    answer: upcoming.filter((b) => b.status === 'requested').sort(byResponseDeadline),
    upcoming: [...action, ...upcoming.filter((b) => b.status !== 'requested'), ...blocks].sort(byStart),
    past: past.filter((b) => !blocks.includes(b)),
  }
}

/** "15" and "dez", in Luanda — the tile on each row. */
export function dateTile(iso: string | Date): { day: string; month: string } {
  const ymd = new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Africa/Luanda' })
  return { day: String(Number(ymd.slice(8, 10))), month: MONTHS_SHORT[Number(ymd.slice(5, 7)) - 1]! }
}

/** One short line under the supplier's name: what is happening next. */
export function listHint(b: Listable, now: Date = new Date()): string | null {
  const days = Math.round((Date.parse(new Date(b.startsAt).toLocaleDateString('en-CA', { timeZone: 'Africa/Luanda' }))
    - Date.parse(now.toLocaleDateString('en-CA', { timeZone: 'Africa/Luanda' }))) / 86_400_000)
  const when = days === 0 ? 'É hoje' : days === 1 ? 'Amanhã' : days > 1 ? `Daqui a ${days} dias` : null
  switch (b.status) {
    case 'requested': return 'À espera da resposta do parceiro'
    case 'accepted': return 'Aceite — o parceiro vai pedir o pagamento'
    case 'awaiting_payment': return 'Pague ao parceiro e envie o comprovativo'
    case 'confirmed': return b.appointment ? appointmentDayHint(b.startsAt, now) : when
    default: return null
  }
}

/**
 * Requests in the order a parceiro should answer them: the nearest
 * expires_at first, those without one last. node-postgres hands
 * timestamptz back as a Date whatever the declared type says, so compare
 * instants, never strings.
 */
export function byResponseDeadline(a: { expiresAt: string | Date | null }, b: { expiresAt: string | Date | null }): number {
  const t = (x: string | Date | null) => (x ? new Date(x).getTime() : Number.POSITIVE_INFINITY)
  const ta = t(a.expiresAt)
  const tb = t(b.expiresAt)
  return ta === tb ? 0 : ta < tb ? -1 : 1
}

/**
 * The parceiro's deadline to answer a request (slice 43c, P1), from the
 * database's own expires_at (expire_stale_bookings() acts on it), in
 * Luanda: «Responda até 24 de dezembro de 2026, 14:30 · faltam 2 dias».
 * Null when there is no deadline.
 */
export function responseDeadline(expiresAt: string | null, now: Date = new Date()):
  { at: string; left: string; overdue: boolean; urgent: boolean } | null {
  if (!expiresAt) return null
  const end = new Date(expiresAt)
  if (Number.isNaN(end.getTime())) return null
  const at = end.toLocaleString('pt-PT', { timeZone: 'Africa/Luanda', dateStyle: 'long', timeStyle: 'short' })
  const ms = end.getTime() - now.getTime()
  if (ms <= 0) return { at, left: 'o prazo terminou', overdue: true, urgent: true }
  const hours = Math.floor(ms / 3_600_000)
  const left = hours < 1 ? 'falta menos de 1 hora'
    : hours < 48 ? (hours === 1 ? 'falta 1 hora' : `faltam ${hours} horas`)
    : `faltam ${Math.floor(hours / 24)} dias`
  return { at, left, overdue: false, urgent: hours < 24 }
}

// ---------------------------------------------------------------------
// A parceiro's cancellations (slice 47b, 0069).
// ---------------------------------------------------------------------
const WHOLE = new Intl.NumberFormat('pt-PT')

/**
 * "1 cancelamento em 40 reservas confirmadas": the two numbers
 * provider_cancellation_rate() returns, as one neutral phrase. Never a
 * percentage: "2,5 %" reads as a grade, the counts read as a record.
 */
export function cancellationTally(cancellations: number, bookings: number): string {
  const c = `${WHOLE.format(cancellations)} ${cancellations === 1 ? 'cancelamento' : 'cancelamentos'}`
  const b = `${WHOLE.format(bookings)} ${bookings === 1 ? 'reserva confirmada' : 'reservas confirmadas'}`
  return `${c} em ${b}`
}

/**
 * Whether the replacement search keeps the booking's day: only while
 * that day has not passed in Luanda. The button and the email say
 * «nesse dia» / «o mesmo dia» only then.
 */
export function replacementKeepsDay(startsAt: string, now: Date = new Date()): boolean {
  return todayInLuanda(new Date(startsAt)) >= todayInLuanda(now)
}

/**
 * The search a client needs when the date they had is gone: the same
 * category and zone, on the same day (0033's lost date, 0069's parceiro
 * cancellation). A day already past is left out, so the search shows
 * what is offered rather than "essa data já passou". Site-relative.
 */
export function replacementSearchHref(
  b: { startsAt: string; categoryId?: string | null; locationId?: string | null; partySize?: number | null },
  now: Date = new Date(),
): string {
  const params = new URLSearchParams()
  if (replacementKeepsDay(b.startsAt, now)) params.set('data', todayInLuanda(new Date(b.startsAt)))
  if (b.locationId) params.set('zona', b.locationId)
  if (b.categoryId) params.set('categoria', b.categoryId)
  if (b.partySize) params.set('pessoas', String(b.partySize))
  const query = params.toString()
  return query ? `/procurar?${query}` : '/procurar'
}
