import { describe, expect, it } from 'vitest'
import {
  cursorOf, durationLabel, hhmm, minutesOf, nextDay, overlapNotice, parseCursor, parseWeek,
  serviceTermsInput, timeOffInput, timeOffLabel,
} from '@/lib/schedule-input'

/** Slice 59a: the painel's forms for opening hours, time off and appointment terms. */

const form = (fields: Record<string, string>) => (name: string) => fields[name] ?? null

describe('times of day', () => {
  it('reads HH:MM and 24:00 as minutes, and writes them back', () => {
    expect(minutesOf('00:00')).toBe(0)
    expect(minutesOf('08:30')).toBe(510)
    expect(minutesOf('23:55')).toBe(1435)
    expect(minutesOf('24:00')).toBe(1440)
    for (const bad of ['24:05', '8:30', '08:60', '', 'x']) expect(minutesOf(bad)).toBeNull()
    expect(hhmm(510)).toBe('08:30')
    expect(hhmm(1440)).toBe('24:00')
  })
})

describe('parseWeek', () => {
  it('reads up to three intervals a day, sorted, and skips empty pairs', () => {
    const week = parseWeek(form({
      d1_0_de: '14:00', d1_0_ate: '18:00',
      d1_1_de: '08:00', d1_1_ate: '12:00',
      d6_2_de: '09:00', d6_2_ate: '13:00',
    }))
    expect(week).toEqual({ ok: true, intervals: [
      { weekday: 1, opens: '08:00', closes: '12:00' },
      { weekday: 1, opens: '14:00', closes: '18:00' },
      { weekday: 6, opens: '09:00', closes: '13:00' },
    ] })
  })

  it('closes a day ticked «Fechado», whatever is written in it', () => {
    expect(parseWeek(form({ d2_fechado: 'on', d2_0_de: '08:00', d2_0_ate: '12:00' })))
      .toEqual({ ok: true, intervals: [] })
  })

  it('reads «até 00:00» after a later start as midnight', () => {
    expect(parseWeek(form({ d5_0_de: '18:00', d5_0_ate: '00:00' })))
      .toEqual({ ok: true, intervals: [{ weekday: 5, opens: '18:00', closes: '24:00' }] })
  })

  it('reads «de 00:00 até 00:00» as the whole day, as a 24:00 end is shown back in the form', () => {
    expect(parseWeek(form({ d4_0_de: '00:00', d4_0_ate: '00:00' })))
      .toEqual({ ok: true, intervals: [{ weekday: 4, opens: '00:00', closes: '24:00' }] })
  })

  it('names the day and the fault: a bad time, off the five-minute grid, backwards, overlapping', () => {
    expect(parseWeek(form({ d3_0_de: '08:00' }))).toEqual({ ok: false, error: 'hora', weekday: 3 })
    expect(parseWeek(form({ d3_0_de: '08:07', d3_0_ate: '09:00' }))).toEqual({ ok: false, error: 'minutos', weekday: 3 })
    expect(parseWeek(form({ d4_0_de: '12:00', d4_0_ate: '09:00' }))).toEqual({ ok: false, error: 'ordem', weekday: 4 })
    expect(parseWeek(form({ d4_0_de: '09:00', d4_0_ate: '09:00' }))).toEqual({ ok: false, error: 'ordem', weekday: 4 })
    expect(parseWeek(form({ d7_0_de: '08:00', d7_0_ate: '12:00', d7_1_de: '11:00', d7_1_ate: '14:00' })))
      .toEqual({ ok: false, error: 'sobreposto', weekday: 7 })
  })

  it('lets intervals touch, as the database does ([) ranges)', () => {
    const week = parseWeek(form({ d1_0_de: '08:00', d1_0_ate: '12:00', d1_1_de: '12:00', d1_1_ate: '18:00' }))
    expect(week.ok && week.intervals.length).toBe(2)
  })
})

describe('serviceTermsInput', () => {
  it('reads the form, empty duration and place as none, the defaults otherwise', () => {
    expect(serviceTermsInput.parse({ durationMinutes: '', bufferMinutes: '', noticeMinutes: '60',
                                     slotStepMinutes: '30', servicePlace: '' }))
      .toEqual({ durationMinutes: undefined, bufferMinutes: 0, noticeMinutes: 60, slotStepMinutes: 30, servicePlace: null })
    expect(serviceTermsInput.parse({ durationMinutes: '45', bufferMinutes: '15', noticeMinutes: '1440',
                                     slotStepMinutes: '15', servicePlace: 'at_client' }))
      .toEqual({ durationMinutes: 45, bufferMinutes: 15, noticeMinutes: 1440, slotStepMinutes: 15, servicePlace: 'at_client' })
  })

  it('refuses what the database would: D2\'s ranges and grids', () => {
    for (const bad of [
      { durationMinutes: '7' }, { durationMinutes: '725' }, { durationMinutes: '0' },
      { bufferMinutes: '3' }, { bufferMinutes: '245' },
      { noticeMinutes: '-1' }, { noticeMinutes: '10081' },
      { slotStepMinutes: '25' }, { servicePlace: 'home' },
    ]) {
      expect(serviceTermsInput.safeParse({ slotStepMinutes: '30', noticeMinutes: '60', ...bad }).success).toBe(false)
    }
  })
})

describe('durationLabel', () => {
  it('reads minutes as a person would', () => {
    expect(durationLabel(45)).toBe('45 min')
    expect(durationLabel(60)).toBe('1 h')
    expect(durationLabel(90)).toBe('1 h 30 min')
  })
})

describe('time off', () => {
  it('counts whole days from the first day to the end of the last', () => {
    expect(timeOffInput.parse({ fromDate: '2027-12-20', toDate: '2027-12-27' }))
      .toEqual({ startsLocal: '2027-12-20 00:00', endsLocal: '2027-12-28 00:00', serviceId: null, note: null })
    expect(timeOffInput.parse({ fromDate: '2027-12-31', toDate: '2027-12-31', note: '  Fim de ano ' }))
      .toEqual({ startsLocal: '2027-12-31 00:00', endsLocal: '2028-01-01 00:00', serviceId: null, note: 'Fim de ano' })
  })

  it('takes times when given, and refuses a period that ends before it starts', () => {
    expect(timeOffInput.parse({ fromDate: '2027-03-01', fromTime: '14:00', toDate: '2027-03-01', toTime: '18:30' }))
      .toMatchObject({ startsLocal: '2027-03-01 14:00', endsLocal: '2027-03-01 18:30' })
    expect(timeOffInput.safeParse({ fromDate: '2027-03-01', fromTime: '14:00', toDate: '2027-03-01', toTime: '14:00' }).success).toBe(false)
    expect(timeOffInput.safeParse({ fromDate: '2027-03-02', toDate: '2027-03-01' }).success).toBe(false)
  })

  it('refuses a date that is not one, and a note over 300 characters', () => {
    expect(timeOffInput.safeParse({ fromDate: '2027-02-30', toDate: '2027-03-01' }).success).toBe(false)
    expect(timeOffInput.safeParse({ fromDate: '2027-02-01', toDate: '2027-03-01', note: 'x'.repeat(301) }).success).toBe(false)
  })

  it('moves to the next calendar day across months, years and leap days', () => {
    expect(nextDay('2028-02-28')).toBe('2028-02-29')
    expect(nextDay('2027-02-28')).toBe('2027-03-01')
    expect(nextDay('2027-12-31')).toBe('2028-01-01')
  })

  it('reads a period in Luanda time, whole days without hours', () => {
    // 2027-12-20 00:00 to 2027-12-28 00:00 in Luanda (UTC+1, no daylight saving).
    expect(timeOffLabel('2027-12-19T23:00:00.000Z', '2027-12-27T23:00:00.000Z'))
      .toBe('20 de dezembro de 2027 a 27 de dezembro de 2027')
    expect(timeOffLabel('2027-12-30T23:00:00.000Z', '2027-12-31T23:00:00.000Z'))
      .toBe('31 de dezembro de 2027 (dia inteiro)')
    expect(timeOffLabel('2027-03-01T13:00:00.000Z', '2027-03-01T17:30:00.000Z'))
      .toBe('1 de março de 2027, 14:00 – 18:30')
  })

  it('keeps a keyset cursor round-trip, and refuses a forged one', () => {
    const row = { startsAt: '2027-12-19T23:00:00.000Z', id: '0f8fad5b-d9cb-469f-a165-70867728950e' }
    expect(parseCursor(cursorOf(row))).toEqual(row)
    expect(parseCursor(undefined)).toBeNull()
    expect(parseCursor('nada')).toBeNull()
    expect(parseCursor('2027-12-19T23:00:00.000Z_1; drop table')).toBeNull()
    expect(parseCursor('ontem_0f8fad5b-d9cb-469f-a165-70867728950e')).toBeNull()
  })

  it('says how many requests and bookings fall inside a period', () => {
    expect(overlapNotice(0)).toBeNull()
    expect(overlapNotice(1)).toMatch(/^Tem 1 pedido ou reserva/)
    expect(overlapNotice(2)).toBe('Tem 2 pedidos ou reservas nesse período. Recuse ou cancele os que não puder fazer.')
  })
})
