import { describe, expect, it } from 'vitest'
import {
  appointmentDayHint, appointmentWhen, bookingKind, clampMonth, datedTierSteps, durationLabel, eventWindow, KIND_LABEL,
  monthGrid, nextStep, relativeTierSteps, slotLabel, statusLabel, windowServiceChoices,
} from '@/lib/booking-labels'

/**
 * Slice 32. The words must say exactly what compute_refund_pct() (0026)
 * will decide; tests/integration/cancellation-policy.test.ts checks the
 * dated cut-offs against the database itself.
 */

const TIERS = [{ daysBefore: 7, refundPct: 50 }, { daysBefore: 30, refundPct: 100 }]

describe('cancellation steps', () => {
  it('lists tiers from most notice to least, ending at nothing', () => {
    expect(relativeTierSteps(TIERS)).toEqual([
      { label: 'Com pelo menos 30 dias de antecedência', refundPct: 100 },
      { label: 'Com pelo menos 7 dias de antecedência', refundPct: 50 },
      { label: 'Com menos de 7 dias', refundPct: 0 },
    ])
  })

  it('does not add a "nothing" step when a tier already runs to the start', () => {
    expect(relativeTierSteps([{ daysBefore: 0, refundPct: 20 }, { daysBefore: 1, refundPct: 100 }]))
      .toEqual([
        { label: 'Com pelo menos 1 dia de antecedência', refundPct: 100 },
        { label: 'Até ao início da reserva', refundPct: 20 },
      ])
  })

  it('drops a tier that pays the same as the one below it, without moving any boundary', () => {
    // The platform default: an explicit 0% tier at 7 days used to print "0%" twice.
    expect(relativeTierSteps([
      { daysBefore: 30, refundPct: 100 }, { daysBefore: 14, refundPct: 50 }, { daysBefore: 7, refundPct: 0 },
    ]).map((s) => [s.label, s.refundPct])).toEqual([
      ['Com pelo menos 30 dias de antecedência', 100],
      ['Com pelo menos 14 dias de antecedência', 50],
      ['Com menos de 14 dias', 0],
    ])
    // Two tiers paying 50%: the lower one already covers 20 days' notice.
    expect(relativeTierSteps([{ daysBefore: 30, refundPct: 50 }, { daysBefore: 14, refundPct: 50 }])
      .map((s) => [s.label, s.refundPct])).toEqual([
      ['Com pelo menos 14 dias de antecedência', 50],
      ['Com menos de 14 dias', 0],
    ])
  })

  it('dates each cut-off from the event start, in Luanda time, marking the ones gone by', () => {
    const steps = datedTierSteps(TIERS, '2027-12-15T09:00:00Z', new Date('2027-11-20T00:00:00Z'))
    expect(steps.map((s) => s.refundPct)).toEqual([100, 50, 0])
    // 30 days before 15 Dec 10:00 Luanda = 15 Nov 10:00 — already past on 20 Nov.
    expect(steps[0]!.label).toMatch(/^Até 15 de novembro de 2027,? às 10:00$/)
    expect(steps[0]!.past).toBe(true)
    expect(steps[1]!.label).toMatch(/^Até 8 de dezembro de 2027,? às 10:00$/)
    expect(steps[1]!.past).toBe(false)
    expect(steps[2]!.label).toMatch(/^Depois de 8 de dezembro de 2027/)
  })
})

describe('the next step on a booking', () => {
  const base = {
    providerName: 'Salão Horizonte', startsAt: '2027-12-15T09:00:00Z', expiresAt: '2027-11-22T11:00:00Z',
    proofSubmitted: false, dueNow: null, canReview: false, address: null,
  }

  it('asks a client with a payment request to pay a stated amount, by the real deadline', () => {
    const step = nextStep({ ...base, status: 'awaiting_payment', dueNow: '540 000,00 Kz' })
    expect(step?.tone).toBe('act')
    expect(step?.title).toBe('Pague 540 000,00 Kz e envie o comprovativo')
    expect(step?.detail).toMatch(/^Até 22 de novembro de 2027/)
    expect(step?.action?.href).toBe('#pagamento')
  })

  it('stops asking once a proof is in', () => {
    const step = nextStep({ ...base, status: 'awaiting_payment', proofSubmitted: true })
    expect(step?.tone).toBe('wait')
    expect(step?.action).toBeUndefined()
  })

  it('counts the days to a confirmed event, in Luanda', () => {
    const step = nextStep({ ...base, status: 'confirmed', address: 'Rua 1, Talatona' }, new Date('2027-12-12T23:30:00Z'))
    // 23:30 UTC on the 12th is already the 13th in Luanda: two days left.
    expect(step?.detail).toBe('Faltam 2 dias. Local: Rua 1, Talatona.')
    expect(step?.action?.href).toContain('maps/search/?api=1&query=Rua%201%2C%20Talatona')
  })

  it('offers the contact link only when the supplier published a number', () => {
    expect(nextStep({ ...base, status: 'accepted' })?.action).toBeUndefined()
    expect(nextStep({ ...base, status: 'accepted', canContact: true })?.action?.href).toBe('#contacto')
  })

  it('asks for a review only when one can be left, and says nothing on a closed booking', () => {
    expect(nextStep({ ...base, status: 'completed', canReview: true })?.action?.href).toBe('#avaliar')
    expect(nextStep({ ...base, status: 'completed' })).toBeNull()
    expect(nextStep({ ...base, status: 'rejected' })).toBeNull()
  })
})

/**
 * Slice 44. The month calendar is a plain grid computed on the server, so
 * the arithmetic has to be right on its own: Monday first, real month
 * lengths, and never a month in the past.
 */
describe('monthGrid', () => {
  it('starts on Monday: a month beginning on Sunday has six blanks', () => {
    // 1 November 2026 is a Sunday.
    expect(monthGrid('2026-11')).toMatchObject({ first: '2026-11-01', days: 30, leading: 6 })
  })
  it('a month beginning on Monday has none', () => {
    // 1 June 2026 is a Monday.
    expect(monthGrid('2026-06').leading).toBe(0)
  })
  it('knows February in a leap year', () => {
    expect(monthGrid('2028-02').days).toBe(29)
    expect(monthGrid('2027-02').days).toBe(28)
  })
  it('crosses the year both ways, and names the month in Portuguese', () => {
    expect(monthGrid('2026-12')).toMatchObject({ next: '2027-01', label: 'dezembro de 2026' })
    expect(monthGrid('2027-01').prev).toBe('2026-12')
  })
})

describe('clampMonth', () => {
  it('defaults to the current month for missing or malformed input', () => {
    expect(clampMonth(undefined, '2026-11')).toBe('2026-11')
    expect(clampMonth('2026-13', '2026-11')).toBe('2026-11')
    expect(clampMonth('nov', '2026-11')).toBe('2026-11')
  })
  it('never shows the past, and stops 18 months ahead', () => {
    expect(clampMonth('2026-01', '2026-11')).toBe('2026-11')
    expect(clampMonth('2027-03', '2026-11')).toBe('2027-03')
    expect(clampMonth('2030-01', '2026-11')).toBe('2028-05')
  })
})

describe('eventWindow', () => {
  const hours = (w: { startsAt: Date; endsAt: Date } | null) =>
    w ? (w.endsAt.getTime() - w.startsAt.getTime()) / 3600_000 : null

  it('a party past midnight ends the next day', () => {
    expect(hours(eventWindow('2026-12-15', '20:00', '02:00'))).toBe(6)
  })
  it('is Luanda time', () => {
    expect(eventWindow('2026-12-15', '09:00', '12:00')?.startsAt.toISOString()).toBe('2026-12-15T08:00:00.000Z')
  })
  it('spans two days with an end date', () => {
    expect(hours(eventWindow('2026-12-15', '09:00', '18:00', '2026-12-16'))).toBe(33)
  })
  it('an end date equal to the start is a single day', () => {
    expect(hours(eventWindow('2026-12-15', '09:00', '18:00', '2026-12-15'))).toBe(9)
  })
  it('refuses an end date before the start, a missing day, or more than a week', () => {
    expect(eventWindow('2026-12-15', '09:00', '18:00', '2026-12-14')).toBeNull()
    expect(eventWindow('2026-12-15', '09:00', '18:00', '2026-02-30')).toBeNull()
    expect(eventWindow('2026-02-30', '09:00', '18:00')).toBeNull()
    expect(eventWindow('2026-12-15', '09:00', '18:00', '2026-12-23')).toBeNull()
    expect(eventWindow('2026-12-15', '09:00', '09:00', '2026-12-22')).not.toBeNull()
  })
})

describe('the client list (slice 48)', () => {
  const now = new Date('2026-11-11T12:00:00Z')
  const B = (id: string, status: string, start: string) =>
    ({ id, status, startsAt: `${start}T09:00:00+01:00`, endsAt: `${start}T22:00:00+01:00` })

  it('puts payment due first, then upcoming soonest first, then the past newest first', async () => {
    const { groupClientBookings } = await import('@/lib/booking-labels')
    const g = groupClientBookings([
      B('a', 'confirmed', '2026-12-20'), B('b', 'awaiting_payment', '2026-12-01'),
      B('c', 'requested', '2026-11-20'), B('d', 'completed', '2026-10-01'),
      B('e', 'cancelled_provider', '2026-12-05'), B('f', 'confirmed', '2026-09-01'),
    ], now)
    expect(g.action.map((b) => b.id)).toEqual(['b'])
    expect(g.upcoming.map((b) => b.id)).toEqual(['c', 'a'])
    // A cancelled future date and a confirmed past date are both "past".
    expect(g.past.map((b) => b.id)).toEqual(['e', 'd', 'f'])
  })

  it('counts days in Luanda, and says today and tomorrow in words', async () => {
    const { listHint, dateTile } = await import('@/lib/booking-labels')
    expect(listHint(B('x', 'confirmed', '2026-11-11'), now)).toBe('É hoje')
    expect(listHint(B('x', 'confirmed', '2026-11-12'), now)).toBe('Amanhã')
    expect(listHint(B('x', 'confirmed', '2026-11-21'), now)).toBe('Daqui a 10 dias')
    expect(listHint(B('x', 'requested', '2026-11-21'), now)).toBe('À espera da resposta do parceiro')
    expect(dateTile('2026-12-15T00:30:00+01:00')).toEqual({ day: '15', month: 'dez' })
  })
})

// Slice 43c, P1: a request reads «Por responder» on every parceiro page and
// the client's own words on every client page; the deadline is the
// database's expires_at, said in Luanda.
describe('parceiro labels and the response deadline', () => {
  it('a request is «Por responder» for the parceiro and «Pedido enviado» for the client', async () => {
    const { PROVIDER_STATUS_LABEL, STATUS_LABEL } = await import('@/lib/booking-labels')
    expect(PROVIDER_STATUS_LABEL.requested).toBe('Por responder')
    expect(STATUS_LABEL.requested).toBe('Pedido enviado')
    // Every state has a parceiro label, and none says «fornecedor».
    for (const label of [...Object.values(PROVIDER_STATUS_LABEL), ...Object.values(STATUS_LABEL)]) {
      expect(label).not.toMatch(/fornecedor/i)
    }
    expect(Object.keys(PROVIDER_STATUS_LABEL).sort()).toEqual(Object.keys(STATUS_LABEL).sort())
  })

  it('orders requests by deadline from Dates as node-postgres returns them, none last', async () => {
    const { byResponseDeadline } = await import('@/lib/booking-labels')
    const rows = [
      { id: 'none', expiresAt: null },
      { id: 'late', expiresAt: new Date('2037-12-23T10:00:00Z') },
      { id: 'soon', expiresAt: new Date('2037-12-21T10:00:00Z') },
      { id: 'mid', expiresAt: '2037-12-22T10:00:00Z' },
    ]
    expect([...rows].sort(byResponseDeadline).map((r) => r.id)).toEqual(['soon', 'mid', 'late', 'none'])
  })

  it('the deadline is shown in Luanda time, with what is left', async () => {
    const { responseDeadline } = await import('@/lib/booking-labels')
    const now = new Date('2037-12-20T10:00:00Z')
    // 13:30 UTC is 14:30 in Luanda (UTC+1).
    const d = responseDeadline('2037-12-22T13:30:00Z', now)!
    expect(d.at).toContain('22 de dezembro de 2037')
    expect(d.at).toContain('14:30')
    expect(d.left).toBe('faltam 2 dias')
    expect(d.urgent).toBe(false)
    expect(d.overdue).toBe(false)
  })

  it('under a day is urgent and counted in hours; past is overdue; none is null', async () => {
    const { responseDeadline } = await import('@/lib/booking-labels')
    const now = new Date('2037-12-31T22:30:00Z')
    expect(responseDeadline('2038-01-01T03:30:00Z', now)).toMatchObject({ left: 'faltam 5 horas', urgent: true })
    expect(responseDeadline('2037-12-31T23:00:00Z', now)).toMatchObject({ left: 'falta menos de 1 hora', urgent: true })
    expect(responseDeadline('2037-12-31T22:00:00Z', now)).toMatchObject({ overdue: true })
    // Crossing the year in Luanda: 23:30 UTC on 31 Dec is 00:30 on 1 Jan there.
    expect(responseDeadline('2037-12-31T23:30:00Z', now)!.at).toContain('1 de janeiro de 2038')
    expect(responseDeadline(null, now)).toBeNull()
    expect(responseDeadline('not a date', now)).toBeNull()
  })
})

describe('appointments (slice 59b, D11)', () => {
  const now = new Date('2027-04-01T06:00:00Z')    // 07:00 in Luanda

  it('reads an appointment as day, time and duration, in Luanda', () => {
    expect(appointmentWhen('2027-12-14T09:30:00Z', '2027-12-14T10:00:00Z', now)).toBe('Ter. 14 dez · 10:30–11:00 · 30 min')
    expect(appointmentWhen('2028-01-03T08:00:00Z', '2028-01-03T09:30:00Z', now)).toBe('Seg. 3 jan 2028 · 09:00–10:30 · 1 h 30 min')
    // 23:30 UTC is already the next day in Luanda.
    expect(appointmentWhen('2027-04-01T23:30:00Z', '2027-04-02T00:30:00Z', now)).toBe('Sex. 2 abr · 00:30–01:30 · 1 h')
  })

  it('labels a duration and a slot', () => {
    expect(durationLabel(30)).toBe('30 min')
    expect(durationLabel(60)).toBe('1 h')
    expect(durationLabel(195)).toBe('3 h 15 min')
    expect(slotLabel('2027-04-01T09:30:00Z', 30)).toBe('10:30 – 11:00')
  })

  it('says «Hoje às» on the day, «Amanhã às» the day before', () => {
    expect(appointmentDayHint('2027-04-01T09:30:00Z', now)).toBe('Hoje às 10:30')
    expect(appointmentDayHint('2027-04-02T09:30:00Z', now)).toBe('Amanhã às 10:30')
    expect(appointmentDayHint('2027-04-04T09:30:00Z', now)).toBe('Faltam 3 dias')
    expect(appointmentDayHint('2027-03-30T09:30:00Z', now)).toBeNull()
  })

  it('names the kind', () => {
    expect(KIND_LABEL[bookingKind(true)].request).toBe('Pedido de marcação')
    expect(KIND_LABEL[bookingKind(false)].confirmed).toBe('Reserva confirmada')
    expect(statusLabel('unavailable', true)).toBe('Hora indisponível')
    expect(statusLabel('unavailable', false)).toBe('Data indisponível')
    expect(statusLabel('confirmed', true)).toBe('Confirmada')
  })

  it('tells the client the hour, not the date, waits for an answer, and «Hoje às» once confirmed', () => {
    const base = {
      providerName: 'Barbearia', startsAt: '2027-04-01T09:30:00Z', expiresAt: '2027-04-01T09:30:00Z',
      proofSubmitted: false, dueNow: null, canReview: false, address: null, appointment: true,
    }
    expect(nextStep({ ...base, status: 'requested' }, now)!.detail)
      .toBe('Barbearia tem até 1 de abril de 2027 às 10:30 para responder. A hora ainda não está reservada para si.')
    const confirmed = nextStep({ ...base, status: 'confirmed' }, now)!
    expect(confirmed.title).toBe('Marcação confirmada')
    expect(confirmed.detail).toBe('Hoje às 10:30.')
  })
})

describe('the free-window form\'s «Serviço» choices (slice 59b review)', () => {
  const sv = (id: string, over: Partial<{ fulfilmentModel: string; appointment: boolean; servicePlace: 'at_provider' | 'at_client' | 'remote' | null }> = {}) =>
    ({ id, fulfilmentModel: 'capacity_slot', appointment: false, servicePlace: null, ...over })

  it('lists the window services a client may name', () => {
    const list = [sv('a'), sv('b', { servicePlace: 'at_provider' }), sv('c', { servicePlace: 'remote' })]
    expect(windowServiceChoices(list).map((s) => s.id)).toEqual(['a', 'b', 'c'])
  })

  it('leaves out appointment offerings, other models and home services, which the database refuses', () => {
    const list = [sv('a'), sv('appt', { appointment: true }), sv('ex', { fulfilmentModel: 'exclusive_slot' }),
                  sv('home', { servicePlace: 'at_client' })]
    expect(windowServiceChoices(list).map((s) => s.id)).toEqual(['a'])
  })
})
