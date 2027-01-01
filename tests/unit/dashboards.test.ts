import { describe, expect, it } from 'vitest'
import { auditLines, auditValue } from '@/lib/audit-labels'
import { groupProviderBookings, slotSpan } from '@/lib/booking-labels'
import type { BookingStatus } from '@/lib/booking'
import { businessDay, dayState, saturdays } from '@/lib/calendar-days'
import { formatMinorShort } from '@/lib/money'
import { setupSteps } from '@/lib/setup-steps'

/** Slice 92: the words and the order on the signed-in dashboards. */

const e = (...s: BookingStatus[]) => s.map((status) => ({ status }))

describe('a day in the parceiro’s calendar', () => {
  it('a day the database calls taken is never shown as free', () => {
    expect(dayState(false, [])).toBe('reservado')
    expect(dayState(false, e('confirmed', 'requested'))).toBe('reservado')
    expect(dayState(false, e('blocked'))).toBe('bloqueado')
    expect(dayState(false, e('blocked', 'confirmed'))).toBe('reservado')
  })
  it('a free day with a request says so, and an untouched one is livre', () => {
    expect(dayState(true, e('requested'))).toBe('pedido')
    expect(dayState(true, e('accepted'))).toBe('pedido')
    expect(dayState(true, [])).toBe('livre')
  })
  it('without a space, a day is vazio until somebody is on it', () => {
    expect(dayState(null, [])).toBe('vazio')
    expect(dayState(null, e('confirmed'))).toBe('reservado')
  })
  it('two spaces: one taken, one free, and how many are left', () => {
    expect(businessDay([{ resourceId: 'a', state: 'reservado' }, { resourceId: 'b', state: 'livre' }]))
      .toEqual({ state: 'livre', note: '1 de 2 livres' })
    expect(businessDay([{ resourceId: 'a', state: 'reservado' }, { resourceId: 'b', state: 'bloqueado' }]))
      .toEqual({ state: 'reservado', note: null })
  })
  it('the next Saturdays start with today when it is one', () => {
    expect(saturdays('2027-01-02', 2)).toEqual(['2027-01-02', '2027-01-09'])
    expect(saturdays('2027-01-03', 1)).toEqual(['2027-01-09'])
  })
})

describe('amounts that fit a phone', () => {
  it('are exact below a million and cut down, never rounded up, above it', () => {
    expect(formatMinorShort(95_000_000n)).toMatch(/950.000/)
    expect(formatMinorShort(100_000_000n)).toBe('1 milhão Kz')
    expect(formatMinorShort(199_999_999n)).toBe('1,9 milhão Kz')
    expect(formatMinorShort(1_234_500_000n)).toBe('12,3 milhões Kz')
    expect(formatMinorShort(250_000_000_000n)).toBe('2,5 mil milhões Kz')
  })
})

describe('the parceiro’s bookings', () => {
  it('to answer by deadline, then what comes next, then the past', () => {
    const now = new Date('2027-01-10T12:00:00Z')
    const b = (id: string, status: BookingStatus, startsAt: string, expiresAt: string | null = null) =>
      ({ id, status, startsAt, endsAt: startsAt.replace('T10', 'T20'), expiresAt, appointment: false })
    const g = groupProviderBookings([
      b('late', 'requested', '2027-02-01T10:00:00Z', '2027-01-12T00:00:00Z'),
      b('soon', 'requested', '2027-03-01T10:00:00Z', '2027-01-11T00:00:00Z'),
      b('far', 'confirmed', '2027-06-01T10:00:00Z'),
      b('near', 'confirmed', '2027-01-20T10:00:00Z'),
      b('off', 'blocked', '2027-01-15T10:00:00Z'),
      b('old', 'completed', '2026-12-01T10:00:00Z'),
    ] as never[], now) as unknown as Record<string, { id: string }[]>
    expect(g.answer!.map((x) => x.id)).toEqual(['soon', 'late'])
    expect(g.upcoming!.map((x) => x.id)).toEqual(['off', 'near', 'far'])
    expect(g.past!.map((x) => x.id)).toEqual(['old'])
  })
  it('a whole day reads as one', () => {
    expect(slotSpan('2027-01-09T23:00:00Z', '2027-01-10T22:59:00Z')).toBe('o dia todo')
    expect(slotSpan('2027-01-10T09:00:00Z', '2027-01-10T10:30:00Z')).toBe('10:00–11:30')
  })
})

describe('what is left before the page is visible', () => {
  const base = { venue: true, services: 0, photos: 0, spaces: 1, spacesReady: 0, timeSlots: false, hours: false, missing: ['NIF'], status: 'unverified' as const }
  it('asks a venue for its spaces and a service by the hour for its hours', () => {
    expect(setupSteps(base).map((s) => s.key)).toEqual(['servicos', 'fotos', 'espacos', 'documentos', 'submeter'])
    expect(setupSteps({ ...base, venue: false, timeSlots: true }).map((s) => s.key)).toEqual(['servicos', 'fotos', 'horario', 'documentos', 'submeter'])
  })
  it('sent is not verified: the last step is the team’s', () => {
    const last = setupSteps({ ...base, missing: [], status: 'pending' }).at(-1)!
    expect(last).toMatchObject({ done: true, title: 'A equipa NGUEZA está a verificar' })
  })
})

describe('the audit log in words', () => {
  it('names the field and both values, with the word each kind of row uses', () => {
    expect(auditLines('provider', { verification_status: 'pending' }, { verification_status: 'verified' }))
      .toEqual([{ field: 'Verificação', from: 'Em análise', to: 'Verificado' }])
    expect(auditValue('payment', 'status', 'pending')).toBe('Por enviar')
    expect(auditValue('profile', 'role', 'admin')).toBe('Administrador')
  })
  it('money is an amount, a true is Sim, nothing is vazio, a name is quoted as it is', () => {
    expect(auditValue('service', 'price_minor', 1500000)).toMatch(/15.000/)
    expect(auditValue('provider', 'is_published', true)).toBe('Sim')
    expect(auditValue('provider', 'rejection_reason', null)).toBe('vazio')
    expect(auditValue('category', 'name', 'verified')).toBe('«verified»')
  })
  it('drops checksums, and keeps a column it does not know', () => {
    expect(auditLines('legal_draft', {}, { fingerprint: 'abc', brand_new: 'x' })).toEqual([{ field: 'brand_new', from: null, to: 'x' }])
  })
})
