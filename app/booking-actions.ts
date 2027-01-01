'use server'

import { redirect } from 'next/navigation'
import { z } from 'zod'
import { requireProfile } from '@/lib/auth'
import { blockDate, bookingDetail, requestBooking, transition, type BookingStatus, type ServiceAddressInput } from '@/lib/booking'
import { calendarDate, isUuid, normalizePhone, todayInLuanda } from '@/lib/safe'
import { eventWindow, FIELD_ERRORS } from '@/lib/booking-labels'
import { parseMajor } from '@/lib/money'
import { sessionId } from '@/lib/session'
import { answerRefund, attestRefund, REFUND_METHODS, type RefundMethod } from '@/lib/refunds'

/**
 * Booking actions shared across the public provider page, the client's
 * "as minhas reservas", and the supplier's booking screens. Plain server
 * actions, so requesting, accepting and cancelling all work with
 * JavaScript disabled.
 */

const str = (f: FormData, k: string) => {
  const v = String(f.get(k) ?? '').trim()
  return v === '' ? undefined : v
}

const requestForm = z.object({
  providerId: z.guid(),
  providerSlug: z.string().min(1),
  resourceId: z.guid().optional(),
  /** A legacy service named in the free-window form (slice 59b): which
   *  offering the client asked for. Capacity is unchanged (slice 56). */
  serviceId: z.guid().optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'escolha uma data'),
  startTime: z.string().regex(/^\d{2}:\d{2}$/).default('09:00'),
  endTime: z.string().regex(/^\d{2}:\d{2}$/).default('23:59'),
  /** Multi-day events (slice 44): the last day, optional. */
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  partySize: z.coerce.number().int().positive().max(100000).optional(),
  notes: z.string().max(1000).optional(),
})

const REASON_ERROR: Record<string, string> = {
  slot_taken: 'data_indisponivel',
  capacity_full: 'horario_cheio',
  invalid_service: 'servico',
  invalid_space: 'espaco',
  not_allowed: 'indisponivel',
  paused: 'pausado',
  invalid: 'dados',
  // An appointment's request rules (0078, slice 59b).
  outside_hours: 'fora_do_horario',
  time_off: 'ausente',
  notice: 'antecedencia',
  address_required: 'morada',
}

/** An appointment request (slice 59b): an offering and a start, nothing
 *  else about time. The database derives the end from the duration. */
const appointmentForm = z.object({
  providerId: z.guid(),
  serviceId: z.guid(),
  startsAt: z.iso.datetime({ offset: true }),
  notes: z.string().max(1000).optional(),
})

/** A home service's address (slice 59c, D9): a município the parceiro
 *  serves (the database checks it), the street, and two optional notes.
 *  The limits are booking_addresses' own. */
const addressForm = z.object({
  locationId: z.guid(),
  addressLine: z.string().trim().min(5).max(300),
  referencePoint: z.string().trim().max(200).optional(),
  accessNotes: z.string().trim().max(500).optional(),
})

/** The day of an ISO instant in Luanda, YYYY-MM-DD. */
const luandaDay = (iso: string) => todayInLuanda(new Date(iso))

async function doRequestAppointment(formData: FormData, profileId: string, slug: string): Promise<void> {
  const rawService = str(formData, 'serviceId')
  const rawStart = str(formData, 'startsAt')
  // Back to the same offering and day, with the error next to the field.
  const back: (erro: string) => never = (erro) => {
    const q = new URLSearchParams({ erro })
    if (rawService && isUuid(rawService)) q.set('servico', rawService)
    const day = rawStart && !Number.isNaN(Date.parse(rawStart)) ? luandaDay(rawStart) : null
    const keepDay = Boolean(day) && erro !== 'ausente'
    if (keepDay) { q.set('mes', day!.slice(0, 7)); q.set('data', day!) }
    // Land where the message is: on the times, on the address when it is
    // the address (slice 59c), and for anything else, or without the day,
    // at the top of the section, or on the list when the service is gone
    // (slice 84).
    const anchor = !keepDay || !FIELD_ERRORS.includes(erro) ? '#reservar' : erro === 'morada' ? '#morada' : '#horas'
    redirect(`/fornecedor/${slug}?${q.toString()}${anchor}`)
  }
  if (!rawStart) back('hora')
  const parsed = appointmentForm.safeParse({
    providerId: str(formData, 'providerId') ?? '',
    serviceId: rawService ?? '',
    startsAt: rawStart,
    notes: str(formData, 'notes'),
  })
  if (!parsed.success) back('dados')
  // At the client's home (slice 59c): the form says so and sends the
  // address. A form without it gets no address, and the database refuses
  // a home service without one (bookings_address_required).
  let address: ServiceAddressInput | null = null
  if (formData.get('emCasa') === '1') {
    const a = addressForm.safeParse({
      locationId: str(formData, 'municipio') ?? '',
      addressLine: str(formData, 'morada') ?? '',
      referencePoint: str(formData, 'referencia'),
      accessNotes: str(formData, 'acesso'),
    })
    if (!a.success) back('morada')
    address = a.data
  }
  const clientPhone = normalizePhone(str(formData, 'phone'))
  if (!clientPhone) back('telefone')
  if (formData.get('aceito') !== 'on') back('aceitar')

  const result = await requestBooking(profileId, {
    providerId: parsed.data.providerId,
    serviceId: parsed.data.serviceId,
    startsAt: new Date(parsed.data.startsAt),
    endsAt: null,
    notes: parsed.data.notes,
    sessionId: await sessionId(),
    clientPhone,
    acceptsLegal: true,
    address,
  })
  if (!result.ok) back(REASON_ERROR[result.reason] ?? 'dados')
  redirect(`/reservas/${result.bookingId}?novo=1`)
}

/**
 * The start and end of an event on `date`, in Luanda time. An end time at
 * or before the start time means the event runs past midnight — a party
 * from 20:00 to 02:00 is the normal case here, not an error. Returns null
 * for a date that does not exist or a window longer than a day.
 */

export async function doRequestBooking(formData: FormData): Promise<void> {
  const profile = await requireProfile()
  const slug = String(formData.get('providerSlug') ?? '')
  // The appointment form (slice 59b) posts a start, never a date and times.
  if (formData.get('kind') === 'marcacao') return doRequestAppointment(formData, profile.id, slug)
  // Back to the form with the error, keeping the day and space the client
  // chose (slice 44) — except when that day is the problem.
  const rawDate = str(formData, 'date')
  const rawSpace = str(formData, 'resourceId')
  const back: (erro: string) => never = (erro) => {
    const q = new URLSearchParams({ erro })
    if (rawDate && /^\d{4}-\d{2}-\d{2}$/.test(rawDate) && erro !== 'data_indisponivel' && erro !== 'passado') {
      q.set('mes', rawDate.slice(0, 7)); q.set('data', rawDate)
    }
    if (rawSpace && isUuid(rawSpace)) q.set('espaco', rawSpace)
    redirect(`/fornecedor/${slug}?${q.toString()}#reservar`)
  }
  const parsed = requestForm.safeParse({
    providerId: str(formData, 'providerId') ?? '',
    providerSlug: slug,
    resourceId: str(formData, 'resourceId'),
    serviceId: str(formData, 'serviceId'),
    date: str(formData, 'date') ?? '',
    startTime: str(formData, 'startTime') ?? '09:00',
    endTime: str(formData, 'endTime') ?? '23:59',
    endDate: str(formData, 'endDate'),
    partySize: str(formData, 'partySize'),
    notes: str(formData, 'notes'),
  })
  if (!parsed.success) {
    back('dados')
  }

  // The supplier's only way to reach the client once they accept (0034).
  // Required, and normalised to E.164 so the WhatsApp link works however
  // it was typed.
  const clientPhone = normalizePhone(str(formData, 'phone'))
  if (!clientPhone) back('telefone')
  if (formData.get('aceito') !== 'on') back('aceitar')

  const { date, startTime, endTime, endDate } = parsed.data
  const window = eventWindow(date, startTime, endTime, endDate)
  if (!window) back(endDate ? 'fim' : 'dados')
  if (date < todayInLuanda()) back('passado')
  const { startsAt, endsAt } = window

  const result = await requestBooking(profile.id, {
    providerId: parsed.data.providerId,
    resourceId: parsed.data.resourceId ?? null,
    serviceId: parsed.data.serviceId ?? null,
    startsAt, endsAt,
    partySize: parsed.data.partySize,
    notes: parsed.data.notes,
    sessionId: await sessionId(),
    clientPhone,
    acceptsLegal: true,
  })

  if (!result.ok) {
    back(REASON_ERROR[result.reason] ?? 'dados')
  }
  redirect(`/reservas/${result.bookingId}?novo=1`)
}

async function doTransition(
  bookingId: string, to: BookingStatus, back: string,
): Promise<void> {
  const profile = await requireProfile()
  if (!isUuid(bookingId)) redirect(`${back}?erro=not_found`)
  const result = await transition(profile.id, bookingId, to)
  redirect(result.ok ? `${back}?feito=1` : `${back}?erro=${result.reason}`)
}

export async function doClientCancel(formData: FormData): Promise<void> {
  const bookingId = String(formData.get('bookingId') ?? '')
  if (!isUuid(bookingId)) redirect('/reservas')
  await doTransition(bookingId, 'cancelled_client', `/reservas/${bookingId}`)
}

export async function doSupplierTransition(formData: FormData): Promise<void> {
  const bookingId = String(formData.get('bookingId') ?? '')
  const providerId = String(formData.get('providerId') ?? '')
  if (!isUuid(bookingId) || !isUuid(providerId)) redirect('/painel')
  const to = String(formData.get('to') ?? '') as BookingStatus
  const allowed: BookingStatus[] = [
    'accepted', 'rejected', 'awaiting_payment', 'confirmed',
    'completed', 'no_show', 'cancelled_provider',
  ]
  if (!allowed.includes(to)) redirect(`/painel/${providerId}/reservas/${bookingId}?erro=illegal_transition`)
  const back = `/painel/${providerId}/reservas/${bookingId}`
  // Cancelling says why, in the same update (0045). The database requires
  // it for a real booking and refuses it ever being edited afterwards.
  const reason = to === 'cancelled_provider' ? str(formData, 'reason')?.slice(0, 500) : undefined
  if (reason !== undefined) {
    const profile = await requireProfile()
    const result = await transition(profile.id, bookingId, to, undefined, reason)
    redirect(result.ok ? `${back}?feito=1` : `${back}?erro=${result.reason}`)
  }
  await doTransition(bookingId, to, back)
}

/** The supplier records a refund they made (0045). A statement, not a
 *  payment: NGUEZA moves no money. */
export async function doAttestRefund(formData: FormData): Promise<void> {
  const profile = await requireProfile()
  const bookingId = String(formData.get('bookingId') ?? '')
  const providerId = String(formData.get('providerId') ?? '')
  if (!isUuid(bookingId) || !isUuid(providerId)) redirect('/painel')
  const back = `/painel/${providerId}/reservas/${bookingId}`
  let amountMinor: bigint
  try {
    amountMinor = parseMajor(str(formData, 'amount') ?? '')
  } catch {
    redirect(`${back}?erro=refund_amount#devolucao`)
  }
  if (amountMinor <= 0n) redirect(`${back}?erro=refund_amount#devolucao`)
  const method = String(formData.get('method') ?? '')
  if (!(method in REFUND_METHODS)) redirect(`${back}?erro=dados#devolucao`)
  const result = await attestRefund(profile.id, bookingId, {
    amountMinor, method: method as RefundMethod, reference: str(formData, 'reference')?.slice(0, 120),
  })
  redirect(result === 'ok' ? `${back}?feito=1#devolucao` : `${back}?erro=not_allowed#devolucao`)
}

/** The client answers a refund statement: received, or not (0045). */
export async function doAnswerRefund(formData: FormData): Promise<void> {
  const profile = await requireProfile()
  const bookingId = String(formData.get('bookingId') ?? '')
  const attestationId = String(formData.get('attestationId') ?? '')
  if (!isUuid(bookingId) || !/^\d{1,18}$/.test(attestationId)) redirect('/reservas')
  const response = formData.get('response') === 'received' ? 'received' : 'disputed'
  const result = await answerRefund(profile.id, attestationId, response, str(formData, 'note')?.slice(0, 1000))
  redirect(`/reservas/${bookingId}?${result === 'ok' ? 'feito=1' : 'erro=not_allowed'}#devolucao`)
}

/**
 * The supplier asks for payment (slice 31): the agreed total, the sinal
 * due now (optional — blank means the whole total), and how to pay. All
 * three are written in the same UPDATE as accepted -> awaiting_payment,
 * the only moment the database lets anyone write them (0035).
 */
export async function doRequestPayment(formData: FormData): Promise<void> {
  const bookingId = String(formData.get('bookingId') ?? '')
  const providerId = String(formData.get('providerId') ?? '')
  if (!isUuid(bookingId) || !isUuid(providerId)) redirect('/painel')
  const back = `/painel/${providerId}/reservas/${bookingId}`
  const profile = await requireProfile()

  const amount = (raw: string | undefined): bigint | null | 'bad' => {
    if (!raw) return null
    try {
      const v = parseMajor(raw)
      return v < 0n ? 'bad' : v
    } catch {
      return 'bad'
    }
  }
  const total = amount(str(formData, 'total'))
  const deposit = amount(str(formData, 'deposit'))
  if (total === null || total === 'bad' || total === 0n) redirect(`${back}?erro=terms_required#pagamento`)
  if (deposit === 'bad' || (deposit !== null && deposit > total)) redirect(`${back}?erro=invalid_terms#pagamento`)
  const instructions = str(formData, 'instructions')?.slice(0, 500) ?? null

  const result = await transition(profile.id, bookingId, 'awaiting_payment', {
    totalMinor: total, depositMinor: deposit, instructions,
  })
  redirect(result.ok ? `${back}?feito=1` : `${back}?erro=${result.reason}#pagamento`)
}

const blockForm = z.object({
  providerId: z.guid(),
  /** A space (§27), or an offering for occupied time without one (slice 59b, D8). */
  resourceId: z.guid().optional(),
  serviceId: z.guid().optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  startTime: z.string().regex(/^\d{2}:\d{2}$/).default('00:00'),
  endTime: z.string().regex(/^\d{2}:\d{2}$/).default('23:59'),
}).refine((f) => Boolean(f.resourceId) !== Boolean(f.serviceId))

/** §27 — the supplier blocking a date they filled in person; or, without a
 *  space, marking a time one of an offering's units is taken (slice 59b). */
export async function doBlockDate(formData: FormData): Promise<void> {
  const profile = await requireProfile()
  const providerId = String(formData.get('providerId') ?? '')
  // The form is on the calendar (slice 92): back to the month, the space
  // and the day it was sent from, with the result beside the form.
  const back = (flag: string, day?: string) => {
    const q = new URLSearchParams()
    const space = String(formData.get('resourceId') ?? '')
    if (isUuid(space)) q.set('espaco', space)
    if (day) { q.set('mes', day.slice(0, 7)); q.set('dia', day) }
    return `/painel/${providerId}/calendario?${q.size ? `${q}&` : ''}${flag}#dia`
  }
  const parsed = blockForm.safeParse({
    providerId,
    resourceId: str(formData, 'resourceId'),
    serviceId: str(formData, 'serviceId'),
    date: str(formData, 'date') ?? '',
    startTime: str(formData, 'startTime') ?? '00:00',
    endTime: str(formData, 'endTime') ?? '23:59',
  })
  if (!isUuid(providerId)) redirect('/painel')
  if (!parsed.success) redirect(back('erro=dados'))

  const window = eventWindow(parsed.data.date, parsed.data.startTime, parsed.data.endTime)
  if (!window) redirect(back('erro=dados'))
  const { startsAt, endsAt } = window
  const result = await blockDate(profile.id, parsed.data.serviceId
    ? { providerId, serviceId: parsed.data.serviceId, startsAt, endsAt }
    : { providerId, resourceId: parsed.data.resourceId!, startsAt, endsAt })
  redirect(back(
    result.ok ? (parsed.data.serviceId ? 'ocupado=1' : 'bloqueado=1') : `erro=${result.reason}`,
    parsed.data.date,
  ))
}

/** Free a day the parceiro had blocked, from the calendar (slice 92). Only a
 *  block: cancelling a client's booking asks for a reason on its own page. */
export async function doUnblock(formData: FormData): Promise<void> {
  const profile = await requireProfile()
  const providerId = String(formData.get('providerId') ?? '')
  const bookingId = String(formData.get('bookingId') ?? '')
  const date = String(formData.get('date') ?? '')
  const space = String(formData.get('resourceId') ?? '')
  if (!isUuid(providerId) || !isUuid(bookingId)) redirect('/painel')
  const booking = await bookingDetail(profile.id, bookingId)
  const ok = booking?.status === 'blocked' && booking.providerId === providerId
    && (await transition(profile.id, bookingId, 'cancelled_provider')).ok
  const q = new URLSearchParams()
  if (isUuid(space)) q.set('espaco', space)
  if (calendarDate(date)) { q.set('mes', date.slice(0, 7)); q.set('dia', date) }
  q.set(ok ? 'livre' : 'erro', ok ? '1' : 'illegal_transition')
  redirect(`/painel/${providerId}/calendario?${q}#dia`)
}
